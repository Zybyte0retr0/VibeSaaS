import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { denyConflict, lockSession } from './access-lock.ts';
import { hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';

// A2 · Vínculo celular × computador. Ordem de travas: sessão → trava de vínculo da conta → workspace → vínculo → computador.
// Quem encerra um aparelho trava antes TODAS as sessões envolvidas, em ordem de token_hash. O código nunca vai para log nem trilha.
export const codeMinutes = 5;
export const maxCodeMisses = 5;
export const maxPhones = 10;
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const newCode = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
export const normalizeCode = (raw: string) => raw.replace(/[\s-]/g, '').toUpperCase();
export const newPhoneToken = () => randomBytes(32).toString('base64url');
// Número curto mostrado nas duas telas para o dono conferir que o pedido é do aparelho que está na mão dele.
export const matchCode = (link: string) => link.slice(0, 4).toUpperCase();

// Cookie do aparelho, um por conta. Não autentica ninguém: só faz um login novo no mesmo celular voltar a ficar restrito.
export const phoneCookieMaxAge = 90 * 86_400;
export const phoneCookieName = (account: string, secure: boolean) =>
  `${secure ? '__Host-' : ''}tb_phone_${createHash('sha256').update(`talkbyte.phone:${account}`).digest('hex').slice(0, 16)}`;

export type Who = { account: string; token: string };
export type PhoneScope = { id: string; devices: string[]; pending: boolean };

const accountLock = (tx: Queryable, account: string) =>
  tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.device_link'), hashtext($1))", [account]);

// Sessão travada e a família dela. Sem sessão viva: nada.
async function lockFamily(tx: Queryable, who: Who) {
  if (!await lockSession(tx, who.account, hashToken(who.token))) return;
  const { rows: [row] } = await tx.query<{ family: string }>('SELECT family::text AS family FROM session WHERE token_hash = $1', [hashToken(who.token)]);
  return row?.family;
}

const isPhone = async (tx: Queryable, family: string) =>
  (await tx.query('SELECT 1 FROM device_phone_session WHERE family = $1::uuid', [family])).rows.length > 0;

// Pedido vencido sem Permitir: a sessão não volta a ser comum, ela termina.
function endExpired(db: Database, account: string, family: string) {
  return db.transaction(async tx => {
    // Trava antes de apagar: uma rotação em curso termina primeiro e o token novo também sai.
    await tx.query('SELECT token_hash FROM session WHERE account_id = $1 AND family = $2::uuid ORDER BY token_hash FOR UPDATE', [account, family]);
    await tx.query('DELETE FROM push_subscription WHERE account_id = $1 AND session_family = $2::uuid', [account, family]);
    await tx.query("DELETE FROM session WHERE account_id = $1 AND family = $2::uuid RETURNING pg_notify('talkbyte_access', scope_version::text)", [account, family]);
  });
}

// Escopo desta sessão, conferido a cada requisição. Com o cookie do aparelho, um login novo volta a ficar restrito (só restringe,
// nunca libera). `ended`: o pedido venceu sem resposta e a sessão acabou de ser encerrada. Atualiza o último uso no máximo uma vez por minuto.
export async function phoneScope(db: Database, account: string, token: string, phoneToken?: string): Promise<PhoneScope | 'ended' | undefined> {
  const { rows: [session] } = await db.query<{ family: string; phone: string | null }>(`
    SELECT s.family::text AS family, p.phone_id::text AS phone FROM session s
    LEFT JOIN device_phone_session p ON p.family = s.family WHERE s.token_hash = $1 AND s.account_id = $2`, [hashToken(token), account]);
  if (!session) return;
  let phone = session.phone;
  if (!phone && phoneToken) {
    const { rows: [bound] } = await db.query<{ phone_id: string }>(`
      INSERT INTO device_phone_session (family, phone_id)
      SELECT $1::uuid, d.id FROM device_phone d WHERE d.owner_id = $2 AND d.phone_hash = $3
        AND EXISTS (SELECT 1 FROM device_link l WHERE l.phone_id = d.id AND l.approved_at IS NOT NULL)
      ON CONFLICT (family) DO UPDATE SET family = EXCLUDED.family RETURNING phone_id::text`, [session.family, account, hashToken(phoneToken)]);
    phone = bound?.phone_id ?? null;
  }
  if (!phone) return;
  const { rows } = await db.query<{ device: string; approved: boolean }>(`
    SELECT device_id::text AS device, approved_at IS NOT NULL AS approved FROM device_link
    WHERE phone_id = $1 AND (approved_at IS NOT NULL OR expires_at > clock_timestamp())`, [phone]);
  if (!rows.length) {
    await endExpired(db, account, session.family);
    return 'ended';
  }
  await db.query("UPDATE device_phone SET last_used_at = clock_timestamp() WHERE id = $1 AND last_used_at < clock_timestamp() - interval '1 minute'", [phone]);
  return { id: phone, devices: rows.filter(row => row.approved).map(row => row.device), pending: !rows.some(row => row.approved) };
}

export type Computer = { id: string; name: string; workspace_id: string; workspace_name: string };
export async function ownComputers(db: Queryable, account: string) {
  return (await db.query<Computer>(`
    SELECT d.id, d.name, w.id AS workspace_id, w.name AS workspace_name FROM device d
    JOIN workspace w ON w.id = d.workspace_id AND w.owner_id = $1
    WHERE d.revoked_at IS NULL ORDER BY lower(w.name), lower(d.name), d.id LIMIT 100`, [account])).rows;
}

// Um código por computador; gerar outro invalida o anterior. Só o hash é gravado.
export async function issueCode(db: Database, who: Who, device: string) {
  const code = newCode();
  return db.transaction(async tx => {
    const family = await lockFamily(tx, who);
    if (!family) return;
    await accountLock(tx, who.account);
    if (await isPhone(tx, family)) return;
    const { rows: [computer] } = await tx.query<{ workspace: string; name: string }>(`
      SELECT w.id::text AS workspace, d.name FROM device d JOIN workspace w ON w.id = d.workspace_id
      WHERE d.id::text = $1 AND w.owner_id = $2 AND d.revoked_at IS NULL FOR SHARE OF w, d`, [device, who.account]);
    if (!computer) return;
    const { rows: [row] } = await tx.query<{ expires_at: Date }>(`
      INSERT INTO device_link_code (owner_id, workspace_id, device_id, issuer_family, code_hash, expires_at)
      VALUES ($1, $2, $3, $4, $5, clock_timestamp() + make_interval(mins => $6::int))
      ON CONFLICT (owner_id, device_id) DO UPDATE SET issuer_family = EXCLUDED.issuer_family, code_hash = EXCLUDED.code_hash,
        expires_at = EXCLUDED.expires_at, misses = 0
      RETURNING expires_at`, [who.account, computer.workspace, device, family, hashToken(code), codeMinutes]);
    return { code, expires: row.expires_at, computer: computer.name, device };
  }).catch(denyConflict(undefined));
}

export type Redeemed = { ok: true; phoneToken: string; link: string } | { ok: false; reason: 'session' | 'invalid' | 'self' | 'limit' };

// Só a própria conta resgata. Erro conta contra todos os códigos vivos da conta; no quinto, o código morre.
export function redeemCode(db: Database, who: Who, raw: string, label: string, phoneToken?: string): Promise<Redeemed> {
  const code = normalizeCode(raw);
  const name = label.replace(/[\p{C}]/gu, '').trim().slice(0, 40);
  return db.transaction(async (tx): Promise<Redeemed> => {
    const family = await lockFamily(tx, who);
    if (!family) return { ok: false, reason: 'session' };
    await accountLock(tx, who.account);
    const { rows: live } = await tx.query<{ id: string; workspace: string; device: string; issuer: string; code_hash: string }>(`
      SELECT id::text, workspace_id::text AS workspace, device_id::text AS device, issuer_family::text AS issuer, code_hash
      FROM device_link_code WHERE owner_id = $1 AND expires_at > clock_timestamp() ORDER BY id FOR UPDATE`, [who.account]);
    const given = Buffer.from(hashToken(code));
    // Compara com todos, em tempo constante, sem parar no primeiro que bate.
    let found: typeof live[number] | undefined;
    for (const row of live) if (timingSafeEqual(given, Buffer.from(row.code_hash))) found = row;
    if (!found) {
      await tx.query('UPDATE device_link_code SET misses = misses + 1 WHERE owner_id = $1', [who.account]);
      await tx.query('DELETE FROM device_link_code WHERE owner_id = $1 AND misses >= $2::int', [who.account, maxCodeMisses]);
      return { ok: false, reason: 'invalid' };
    }
    if (found.issuer === family) return { ok: false, reason: 'self' };
    const { rows: [owned] } = await tx.query('SELECT id FROM workspace WHERE id = $1 AND owner_id = $2 FOR SHARE', [found.workspace, who.account]);
    if (!owned) return { ok: false, reason: 'invalid' };
    // O aparelho já conhecido por esta família ou por este cookie é reaproveitado.
    const { rows: [known] } = await tx.query<{ id: string; phone_hash: string }>(`
      SELECT d.id::text, d.phone_hash FROM device_phone d WHERE d.owner_id = $1 AND (d.phone_hash = $2
        OR d.id = (SELECT phone_id FROM device_phone_session WHERE family = $3::uuid))
      ORDER BY (d.id = (SELECT phone_id FROM device_phone_session WHERE family = $3::uuid)) DESC NULLS LAST, (d.phone_hash = $2) DESC LIMIT 1`, [who.account, phoneToken ? hashToken(phoneToken) : '', family]);
    const token = phoneToken && known?.phone_hash === hashToken(phoneToken) ? phoneToken : newPhoneToken();
    let phone = known?.id;
    if (phone) await tx.query('UPDATE device_phone SET phone_hash = $2, label = $3, last_used_at = clock_timestamp() WHERE id = $1', [phone, hashToken(token), name || 'Celular']);
    else {
      const { rows: [{ total }] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM device_phone WHERE owner_id = $1', [who.account]);
      if (total >= maxPhones) return { ok: false, reason: 'limit' };
      phone = (await tx.query<{ id: string }>('INSERT INTO device_phone (owner_id, phone_hash, label) VALUES ($1, $2, $3) RETURNING id::text',
        [who.account, hashToken(token), name || 'Celular'])).rows[0].id;
    }
    await tx.query(`INSERT INTO device_phone_session (family, phone_id) VALUES ($1, $2)
      ON CONFLICT (family) DO UPDATE SET phone_id = EXCLUDED.phone_id`, [family, phone]);
    const { rows: [link] } = await tx.query<{ id: string }>(`
      INSERT INTO device_link (phone_id, workspace_id, device_id, issuer_family, expires_at)
      SELECT $1, $2, d.id, $4, clock_timestamp() + make_interval(mins => $5::int) FROM device d
      WHERE d.id = $3 AND d.workspace_id = $2 AND d.revoked_at IS NULL FOR SHARE OF d
      ON CONFLICT (phone_id, device_id) DO UPDATE SET issuer_family = EXCLUDED.issuer_family, expires_at = EXCLUDED.expires_at
      RETURNING id::text`, [phone, found.workspace, found.device, found.issuer, codeMinutes]);
    if (!link) return { ok: false, reason: 'invalid' };
    await tx.query('DELETE FROM device_link_code WHERE id = $1', [found.id]);
    return { ok: true, phoneToken: token, link: link.id };
  }).catch(denyConflict<Redeemed>({ ok: false, reason: 'session' }));
}

export type PendingLink = { id: string; label: string; computer: string; expires_at: Date };
// Pedidos que ESTE navegador (quem gerou o código) precisa responder.
export async function pendingFor(db: Database, who: Who) {
  return (await db.query<PendingLink>(`
    SELECT l.id::text, p.label, d.name AS computer, l.expires_at FROM device_link l
    JOIN device_phone p ON p.id = l.phone_id AND p.owner_id = $1
    JOIN device d ON d.id = l.device_id AND d.revoked_at IS NULL
    JOIN session s ON s.family = l.issuer_family AND s.token_hash = $2 AND s.account_id = $1 AND s.expires_at > clock_timestamp()
    WHERE l.approved_at IS NULL AND l.expires_at > clock_timestamp() ORDER BY l.created_at, l.id LIMIT 10`,
  [who.account, hashToken(who.token)])).rows;
}

// Sessões do aparelho (e a de quem pede), travadas em ordem antes de qualquer outra linha.
async function lockSessions(tx: Queryable, account: string, phone: string | null, actorHash: string) {
  await tx.query(`SELECT token_hash FROM session WHERE account_id = $1 AND (token_hash = $2
      OR family IN (SELECT family FROM device_phone_session WHERE phone_id = $3::uuid))
    ORDER BY token_hash FOR UPDATE`, [account, actorHash, phone]);
}

// Encerra as sessões do aparelho e as tarefas que ele pediu e que ainda não terminaram. Devolve os ids dessas tarefas.
async function cutPhone(tx: Queryable, account: string, phone: string) {
  const { rows } = await tx.query<{ session_id: string }>(`
    WITH changed AS (
      UPDATE agent_job SET state = 'revoked', sequence = sequence + 1, dispatch_hash = NULL, finished_at = now(), end_reason = 'link_revoked'
      WHERE phone_id = $1 AND state IN ('pending', 'running', 'cancelling') RETURNING id, sequence, state, end_reason
    )
    INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
    SELECT id, sequence, state, 'state', end_reason FROM changed RETURNING session_id::text`, [phone]);
  await tx.query(`DELETE FROM push_subscription WHERE account_id = $1
    AND session_family IN (SELECT family FROM device_phone_session WHERE phone_id = $2)`, [account, phone]);
  await tx.query(`DELETE FROM session WHERE account_id = $1 AND family IN (SELECT family FROM device_phone_session WHERE phone_id = $2)
    RETURNING pg_notify('talkbyte_access', scope_version::text)`, [account, phone]);
  return rows.map(row => row.session_id);
}

// Permitir ou Recusar: só o navegador que gerou o código, uma vez. Recusar remove o vínculo e derruba o aparelho.
export function decideLink(db: Database, who: Who, link: string, allow: boolean): Promise<{ phone: string; jobs: string[] } | undefined> {
  return db.transaction(async tx => {
    const hash = hashToken(who.token);
    const { rows: [target] } = await tx.query<{ phone: string }>(`SELECT l.phone_id::text AS phone FROM device_link l
      JOIN device_phone p ON p.id = l.phone_id AND p.owner_id = $2 WHERE l.id::text = $1`, [link, who.account]);
    if (!target) return;
    if (!allow) await lockSessions(tx, who.account, target.phone, hash);
    const family = await lockFamily(tx, who);
    if (!family) return;
    await accountLock(tx, who.account);
    if (await isPhone(tx, family)) return;
    const { rows: [row] } = await tx.query<{ device: string }>(`
      SELECT l.device_id::text AS device FROM device_link l JOIN workspace w ON w.id = l.workspace_id AND w.owner_id = $3
      WHERE l.id::text = $1 AND l.issuer_family = $2::uuid AND l.approved_at IS NULL AND l.expires_at > clock_timestamp()
      FOR UPDATE OF l FOR SHARE OF w`, [link, family, who.account]);
    if (!row) return;
    if (allow) {
      const { rows: live } = await tx.query('SELECT id FROM device WHERE id = $1 AND revoked_at IS NULL FOR SHARE', [row.device]);
      if (!live.length) return;
      await tx.query('UPDATE device_link SET approved_at = clock_timestamp() WHERE id::text = $1', [link]);
      return { phone: target.phone, jobs: [] as string[] };
    }
    await tx.query('DELETE FROM device_link WHERE id::text = $1', [link]);
    const jobs = await cutPhone(tx, who.account, target.phone);
    await tx.query('DELETE FROM device_phone p WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM device_link l WHERE l.phone_id = p.id)', [target.phone]);
    return { phone: target.phone, jobs };
  }).catch(denyConflict(undefined));
}

// Revogar um aparelho: de qualquer navegador da conta que não seja aparelho ligado, ou do próprio aparelho.
export function revokePhone(db: Database, who: Who, phone: string): Promise<{ jobs: string[] } | undefined> {
  return db.transaction(async tx => {
    const hash = hashToken(who.token);
    const { rows: [target] } = await tx.query<{ id: string }>('SELECT id::text FROM device_phone WHERE id::text = $1 AND owner_id = $2', [phone, who.account]);
    if (!target) return;
    await lockSessions(tx, who.account, target.id, hash);
    const family = await lockFamily(tx, who);
    if (!family) return;
    await accountLock(tx, who.account);
    if (await isPhone(tx, family)) {
      const { rows: own } = await tx.query('SELECT 1 FROM device_phone_session WHERE family = $1::uuid AND phone_id = $2', [family, target.id]);
      if (!own.length) return;
    }
    const jobs = await cutPhone(tx, who.account, target.id);
    await tx.query('DELETE FROM device_phone WHERE id = $1', [target.id]);
    return { jobs };
  }).catch(denyConflict(undefined));
}

// Computador revogado: os aparelhos ligados a ele perdem o vínculo E as sessões (senão voltariam a ver tudo). Chamado antes de travar o computador.
export async function retireDeviceLinks(tx: Queryable, owner: string, workspace: string, device: string | null) {
  // Primeiro os códigos: um resgate em curso termina antes da leitura dos vínculos abaixo.
  await tx.query('DELETE FROM device_link_code WHERE owner_id = $1 AND workspace_id = $2 AND ($3::uuid IS NULL OR device_id = $3::uuid)', [owner, workspace, device]);
  const { rows } = await tx.query<{ phone: string }>(`SELECT DISTINCT l.phone_id::text AS phone FROM device_link l
    JOIN device_phone p ON p.id = l.phone_id AND p.owner_id = $1
    WHERE l.workspace_id = $2 AND ($3::uuid IS NULL OR l.device_id = $3::uuid)`, [owner, workspace, device]);
  if (rows.length) {
    await tx.query(`SELECT token_hash FROM session WHERE account_id = $1 AND family IN
      (SELECT family FROM device_phone_session WHERE phone_id = ANY($2::uuid[])) ORDER BY token_hash FOR UPDATE`, [owner, rows.map(row => row.phone)]);
  }
  const jobs: string[] = [];
  for (const { phone } of rows) {
    jobs.push(...await cutPhone(tx, owner, phone));
    await tx.query('DELETE FROM device_link WHERE phone_id = $1 AND workspace_id = $2 AND ($3::uuid IS NULL OR device_id = $3::uuid)', [phone, workspace, device]);
    await tx.query('DELETE FROM device_phone p WHERE p.id = $1 AND NOT EXISTS (SELECT 1 FROM device_link l WHERE l.phone_id = p.id)', [phone]);
  }
  return jobs;
}

export type LinkedPhone = { id: string; label: string; created_at: Date; last_used_at: Date; computers: string; open: boolean };
// `only`: o aparelho ligado só enxerga a si mesmo.
export async function listPhones(db: Database, account: string, only?: string) {
  return (await db.query<LinkedPhone>(`
    SELECT p.id::text, p.label, p.created_at, p.last_used_at,
      string_agg(d.name, ', ' ORDER BY lower(d.name)) AS computers,
      EXISTS (SELECT 1 FROM device_phone_session ps JOIN session s ON s.family = ps.family AND s.account_id = p.owner_id
        WHERE ps.phone_id = p.id AND s.expires_at > clock_timestamp()) AS open
    FROM device_phone p JOIN device_link l ON l.phone_id = p.id AND l.approved_at IS NOT NULL
    JOIN device d ON d.id = l.device_id AND d.revoked_at IS NULL
    WHERE p.owner_id = $1 AND ($2::text IS NULL OR p.id::text = $2)
    GROUP BY p.id ORDER BY p.last_used_at DESC, p.id`, [account, only ?? null])).rows;
}

// Situação do aparelho na tela do celular.
export type OwnLink = { id: string; computer: string; workspace_id: string; approved: boolean };
export async function ownLinks(db: Database, phone: string) {
  return (await db.query<OwnLink>(`SELECT l.id::text, d.name AS computer, l.workspace_id::text, l.approved_at IS NOT NULL AS approved
    FROM device_link l JOIN device d ON d.id = l.device_id AND d.revoked_at IS NULL
    WHERE l.phone_id = $1 AND (l.approved_at IS NOT NULL OR l.expires_at > clock_timestamp()) ORDER BY l.created_at, l.id`, [phone])).rows;
}
