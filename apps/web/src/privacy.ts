import { restrictRows, scopedRead } from './row-security.ts';
import { createHash, randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { requireActiveFactor } from './privileged.ts';

// Central de privacidade (LGPD). Preferências com histórico imutável, sessões identificáveis, solicitações do titular (art. 18)
// e documentos legais versionados. Ordem de travas: sessão -> taxa (advisory, por conta) -> associação -> conta/solicitação.
// Nada aqui lê conteúdo de mensagens: só contagens e metadados da própria conta.

export class PrivacyError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isId = (value: string) => idPattern.test(value);

// Responsáveis pela privacidade: ids de conta em TALKBYTE_PRIVACY_OFFICERS (mesmo padrão de TALKBYTE_FEED_MODERATORS).
export function officers() {
  return new Set((process.env.TALKBYTE_PRIVACY_OFFICERS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(item => idPattern.test(item)));
}
export const isOfficer = (account: string) => officers().has(account.toLowerCase());

// ---- Preferências e histórico imutável ----------------------------------------------------------------------------------

export const consentPurposes = {
  discoverable: { version: 'v1', label: 'Ser encontrado na busca de perfis', detail: 'Outras contas autenticadas encontram seu perfil pelo nome de usuário ou código exato. Desligado por padrão.' },
  feed_people: { version: 'v1', label: 'Aparecer na busca por nome, nas listas de seguidores e receber menções no Feed', detail: 'Outras contas encontram você no Feed por parte do usuário ou do nome, veem você nas listas de seguidores e podem avisar você com @usuario. Vale junto com “Ser encontrado na busca de perfis”: ativar liga as duas, e desligar aquela desliga esta. Desligado por padrão.' },
  presence: { version: 'v1', label: 'Aparecer online e digitando', detail: 'Membros da mesma sala veem que você está online ou digitando. Nada fica gravado.' }
} as const;
export type Purpose = keyof typeof consentPurposes;
export const isPurpose = (value: unknown): value is Purpose => typeof value === 'string' && Object.hasOwn(consentPurposes, value);
type Source = 'signup' | 'settings' | 'profile' | 'system' | 'login';

export async function recordConsent(tx: Queryable, account: string, purpose: Purpose, granted: boolean, source: Source) {
  await tx.query('INSERT INTO consent_record (account_id, purpose, version, granted, source) VALUES ($1,$2,$3,$4,$5)',
    [account, purpose, consentPurposes[purpose].version, granted, source]);
}

export type Preference = { purpose: Purpose; label: string; detail: string; granted: boolean; since: Date | null };
export async function preferences(db: Queryable, account: string): Promise<Preference[]> {
  const { rows: [now] } = await db.query<{ discoverable: boolean; feed_people: boolean; hidden: boolean }>(
    'SELECT discoverable, feed_people, presence_hidden AS hidden FROM account WHERE id = $1', [account]);
  const { rows: last } = await db.query<{ purpose: Purpose; at: Date }>(
    'SELECT DISTINCT ON (purpose) purpose, recorded_at AS at FROM consent_record WHERE account_id = $1 ORDER BY purpose, id DESC', [account]);
  const since = new Map(last.map(row => [row.purpose, row.at]));
  const state: Record<Purpose, boolean> = { discoverable: now?.discoverable ?? false, feed_people: now?.feed_people ?? false, presence: !(now?.hidden ?? false) };
  return (Object.keys(consentPurposes) as Purpose[]).map(purpose => ({ purpose, ...consentPurposes[purpose], granted: state[purpose], since: since.get(purpose) ?? null }));
}

export type ConsentRow = { id: string; purpose: Purpose | 'age_declaration'; version: string; granted: boolean; source: Source; at: Date };
export async function consentHistory(db: Queryable, account: string, limit = 100) {
  const { rows } = await db.query<ConsentRow>(`SELECT id::text, purpose, version, granted, source, recorded_at AS at
    FROM consent_record WHERE account_id = $1 ORDER BY id DESC LIMIT $2`, [account, limit]);
  return rows;
}

// Muda a preferência (coluna em account, que continua sendo a fonte do comportamento) e acrescenta ao histórico, na mesma transação.
// `feed_people` só existe junto de `discoverable`: ligar a primeira liga as duas; desligar a segunda desliga as duas.
export function setPreference(db: Database, account: string, token: string, purpose: Purpose, granted: boolean) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    const { rows: [current] } = await tx.query<{ discoverable: boolean; feed_people: boolean; hidden: boolean }>(
      'SELECT discoverable, feed_people, presence_hidden AS hidden FROM account WHERE id = $1 AND removed_at IS NULL FOR UPDATE', [account]);
    if (!current) return false;
    if (purpose === 'presence') {
      if (!current.hidden === granted) return true;
      await tx.query('UPDATE account SET presence_hidden = $2 WHERE id = $1', [account, !granted]);
      await recordConsent(tx, account, purpose, granted, 'settings');
      return true;
    }
    const discoverable = purpose === 'discoverable' ? granted : current.discoverable || granted;
    const people = purpose === 'feed_people' ? granted : current.feed_people && granted;
    await saveDiscovery(tx, account, current, discoverable, people, 'settings');
    return true;
  }).catch(denyConflict(false));
}

/** Grava as duas opções de descoberta e registra cada uma que mudou. Chamar com a linha da conta travada (FOR UPDATE). */
export async function saveDiscovery(tx: Queryable, account: string, before: { discoverable: boolean; feed_people: boolean },
  discoverable: boolean, people: boolean, source: Source) {
  if (before.discoverable === discoverable && before.feed_people === people) return;
  await tx.query('UPDATE account SET discoverable = $2, feed_people = $3 WHERE id = $1', [account, discoverable, people]);
  if (before.discoverable !== discoverable) await recordConsent(tx, account, 'discoverable', discoverable, source);
  if (before.feed_people !== people) await recordConsent(tx, account, 'feed_people', people, source);
}

// Convite do Feed para contas anteriores: aparece enquanto não houver escolha registrada sobre `feed_people`.
export async function feedPeopleUndecided(db: Queryable, account: string) {
  const { rows } = await db.query("SELECT 1 FROM consent_record WHERE account_id = $1 AND purpose = 'feed_people' LIMIT 1", [account]);
  return !rows.length;
}

/** "Agora não": registra a recusa, sem mudar nenhuma opção. */
export function declineFeedPeople(db: Database, account: string, token: string) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await tx.query('SELECT 1 FROM account WHERE id = $1 FOR UPDATE', [account]);
    if (await feedPeopleUndecided(tx, account)) await recordConsent(tx, account, 'feed_people', false, 'settings');
    return true;
  }).catch(denyConflict(false));
}

// ---- Sessões --------------------------------------------------------------------------------------------------------------

// Resumo do aparelho a partir do User-Agent: só navegador e sistema, nunca o texto bruto.
export function deviceLabel(agent: string | undefined) {
  const text = (agent ?? '').slice(0, 400);
  const browser = /TalkByte/i.test(text) ? 'TalkByte Desktop' : /Edg(?:e|A|iOS)?\//.test(text) ? 'Edge' : /OPR\/|Opera/.test(text) ? 'Opera'
    : /Firefox\/|FxiOS/.test(text) ? 'Firefox' : /Electron\//.test(text) ? 'Electron' : /Chrome\/|CriOS/.test(text) ? 'Chrome'
      : /Safari\//.test(text) ? 'Safari' : undefined;
  const system = /Windows/.test(text) ? 'Windows' : /Android/.test(text) ? 'Android' : /iPhone|iPad|iOS/.test(text) ? 'iOS'
    : /Mac OS X|Macintosh/.test(text) ? 'macOS' : /Linux|X11/.test(text) ? 'Linux' : undefined;
  if (!browser && !system) return 'Aparelho desconhecido';
  return browser && system ? `${browser} em ${system}` : (browser ?? system) as string;
}

const touched = new Map<string, number>();
// Marca atividade e aparelho da sessão no máximo a cada 5 minutos por processo (uma escrita rara, nunca por requisição).
export async function touchSession(db: Queryable, tokenHash: string, label: string, now = Date.now()) {
  const previous = touched.get(tokenHash);
  if (previous && now - previous < 300_000) return;
  if (touched.size > 5000) for (const [key, at] of touched) if (now - at >= 300_000) touched.delete(key);
  touched.set(tokenHash, now);
  await db.query('UPDATE session SET last_seen_at = clock_timestamp(), device_label = $2 WHERE token_hash = $1', [tokenHash, label]);
}

export type SessionRow = { id: string; created: Date | null; seen: Date | null; label: string | null; current: boolean };
export async function listSessions(db: Queryable, account: string, token: string) {
  const { rows } = await db.query<SessionRow>(`SELECT public_id::text AS id, created_at AS created, last_seen_at AS seen, device_label AS label,
    token_hash = $2 AS current FROM session WHERE account_id = $1 AND expires_at > clock_timestamp() AND rotated_to IS NULL
    ORDER BY (token_hash = $2) DESC, COALESCE(last_seen_at, created_at) DESC NULLS LAST LIMIT 50`, [account, hashToken(token)]);
  return rows;
}

// Encerra uma outra sessão da mesma conta. A sessão atual não se encerra por aqui (use Sair).
export function revokeSession(db: Database, account: string, token: string, publicId: string) {
  if (!isId(publicId)) return Promise.resolve(false);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    // Encerra a família inteira da sessão escolhida (o token atual e o antigo, se ainda estiver na janela de tolerância da rotação).
    const { rows } = await tx.query(`DELETE FROM session WHERE account_id = $1 AND token_hash <> $3
      AND family = (SELECT family FROM session WHERE account_id = $1 AND public_id = $2 AND rotated_to IS NULL)
      AND family <> (SELECT family FROM session WHERE account_id = $1 AND token_hash = $3)
      RETURNING pg_notify('talkbyte_access', scope_version::text)`, [account, publicId, hashToken(token)]);
    return rows.length >= 1;
  }).catch(denyConflict(false));
}

// ---- Meus dados ------------------------------------------------------------------------------------------------------------

export type Overview = {
  account: { email: string; name: string; username: string; public_code: string; discoverable: boolean; registered_at: Date | null; blocked_at: Date | null };
  counts: { label: string; value: number }[];
};
export async function overview(db: Queryable, account: string): Promise<Overview | undefined> {
  const { rows: [me] } = await db.query<Overview['account']>(
    'SELECT email, name, username, public_code, discoverable, registered_at, processing_blocked_at AS blocked_at FROM account WHERE id = $1 AND removed_at IS NULL', [account]);
  if (!me) return undefined;
  const { rows: [n] } = await db.query<Record<string, number>>(`SELECT
    (SELECT count(*)::int FROM message WHERE author_id = $1 AND deleted_at IS NULL) AS channel,
    (SELECT count(*)::int FROM channel_reply WHERE author_id = $1 AND deleted_at IS NULL) AS replies,
    (SELECT count(*)::int FROM direct_message WHERE author_id = $1 AND deleted_at IS NULL) AS direct,
    (SELECT count(*)::int FROM community_message WHERE author_id = $1) AS community,
    (SELECT count(*)::int FROM post WHERE author_id = $1 AND removed_at IS NULL) AS posts,
    (SELECT count(*)::int FROM post_comment WHERE author_id = $1 AND removed_at IS NULL) AS comments,
    (SELECT count(*)::int FROM account_follow WHERE follower_id = $1) AS following,
    (SELECT count(*)::int FROM account_follow WHERE followed_id = $1) AS followers,
    (SELECT count(*)::int FROM skill WHERE owner_id = $1 AND removed_at IS NULL) AS skills,
    (SELECT count(*)::int FROM feed_source WHERE account_id = $1) AS feeds,
    (SELECT count(*)::int FROM workspace_access WHERE account_id = $1) AS workspaces,
    (SELECT count(*)::int FROM session WHERE account_id = $1 AND expires_at > clock_timestamp()) AS sessions,
    (SELECT count(*)::int FROM device d JOIN workspace w ON w.id = d.workspace_id WHERE w.owner_id = $1 AND d.revoked_at IS NULL) AS devices`, [account]);
  const list: [string, string][] = [['channel', 'Mensagens em canais'], ['replies', 'Respostas em threads'], ['direct', 'Mensagens diretas enviadas'],
    ['community', 'Mensagens em comunidades'], ['posts', 'Publicações'], ['comments', 'Comentários'], ['following', 'Contas que você segue'],
    ['followers', 'Seguidores'], ['skills', 'Skills'], ['feeds', 'Fontes do Feed pessoal'], ['workspaces', 'Workspaces de que você participa'],
    ['sessions', 'Sessões abertas'], ['devices', 'Dispositivos do Bridge']];
  return { account: me, counts: list.map(([key, label]) => ({ label, value: n?.[key] ?? 0 })) };
}

// ---- Solicitações do titular ------------------------------------------------------------------------------------------------

export const requestKinds = {
  confirmation: 'Confirmação da existência de tratamento',
  access: 'Acesso aos dados',
  correction: 'Correção de dados incompletos, inexatos ou desatualizados',
  elimination: 'Anonimização, bloqueio ou eliminação de dados',
  portability: 'Portabilidade dos dados',
  sharing_info: 'Informação sobre compartilhamento de dados',
  consent_revocation: 'Revogação de consentimento',
  objection: 'Oposição a tratamento',
  automated_review: 'Revisão de decisão automatizada'
} as const;
export type RequestKind = keyof typeof requestKinds;
export const isKind = (value: unknown): value is RequestKind => typeof value === 'string' && Object.hasOwn(requestKinds, value);

export const requestStatuses = {
  received: 'Recebida', in_review: 'Em análise', answered: 'Respondida', rejected: 'Recusada com justificativa',
  forwarded: 'Encaminhada ao controlador', withdrawn: 'Cancelada pelo titular'
} as const;
export type RequestStatus = keyof typeof requestStatuses;
const closing = new Set<RequestStatus>(['answered', 'rejected', 'forwarded', 'withdrawn']);

export const requestDays = 15;
const maxOpenPerAccount = 10;
const maxPerDay = 5;

function clean(raw: string, max: number) {
  const value = raw.replace(/\r\n?/g, '\n').replace(/[\0\p{Cc}\p{Cf}]/gu, character => character === '\n' ? '\n' : ' ').trim();
  return value.length <= max ? value : undefined;
}

function newProtocol() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  return `LGPD-${new Date().getUTCFullYear()}-${Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('')}`;
}
const hashCode = (code: string) => createHash('sha256').update(code).digest('hex');

async function addEvent(tx: Queryable, request: string, actor: string | null, role: 'holder' | 'public' | 'officer' | 'controller' | 'system',
  action: 'opened' | 'status' | 'assigned' | 'answered' | 'escalated' | 'withdrawn' | 'blocked' | 'released', status?: RequestStatus) {
  await tx.query('INSERT INTO privacy_request_event (request_id, actor_id, actor_role, action, status) VALUES ($1,$2,$3,$4,$5)',
    [request, actor, role, action, status ?? null]);
}

export type NewRequest = { kind: string; detail: string; scope?: string; workspace?: string };
// Solicitação autenticada. Dados de workspace empresarial: a CEZBYTE pode ser operadora; o pedido fica ligado ao workspace para encaminhamento.
export function openRequest(db: Database, account: string, token: string, input: NewRequest) {
  return db.transaction(async tx => {
    if (!isKind(input.kind)) throw new PrivacyError(400, 'Tipo de solicitação inválido.');
    const detail = clean(input.detail, 1500);
    if (detail === undefined) throw new PrivacyError(400, 'O detalhe pode ter até 1500 caracteres.');
    const scope = input.scope === 'workspace' ? 'workspace' : 'account';
    if (!await lockSession(tx, account, hashToken(token))) throw new PrivacyError(403, 'Sessão inválida.');
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.privacy.request'), hashtext($1))", [account]);
    let workspace: string | null = null;
    if (scope === 'workspace') {
      if (!input.workspace || !isId(input.workspace)) throw new PrivacyError(400, 'Escolha o workspace.');
      const { rows: [mine] } = await tx.query(`SELECT 1 FROM workspace w WHERE w.id = $1 AND (w.owner_id = $2 OR EXISTS
        (SELECT 1 FROM membership m WHERE m.workspace_id = w.id AND m.account_id = $2 AND (m.role <> 'guest' OR m.expires_at IS NULL OR m.expires_at > clock_timestamp())))`, [input.workspace, account]);
      if (!mine) throw new PrivacyError(404, 'Workspace indisponível.');
      workspace = input.workspace;
    }
    await restrictRows(db, tx, 'request', account, workspace);
    const { rows: [load] } = await tx.query<{ open: number; today: number }>(`SELECT
      count(*) FILTER (WHERE closed_at IS NULL)::int AS open, count(*) FILTER (WHERE received_at > clock_timestamp() - interval '1 day')::int AS today
      FROM privacy_request WHERE account_id = $1`, [account]);
    if (load.open >= maxOpenPerAccount || load.today >= maxPerDay) throw new PrivacyError(429, 'Limite de solicitações atingido. Aguarde a resposta das abertas.');
    const protocol = newProtocol();
    const { rows: [row] } = await tx.query<{ id: string }>(`INSERT INTO privacy_request (protocol, account_id, channel, kind, scope, workspace_id, detail)
      VALUES ($1,$2,'account',$3,$4,$5,$6) RETURNING id`, [protocol, account, input.kind, scope, workspace, detail || null]);
    await addEvent(tx, row.id, account, 'holder', 'opened', 'received');
    return protocol;
  }).catch(denyConflict<string>('' as string)).then(value => {
    if (!value) throw new PrivacyError(403, 'Sessão inválida.');
    return value;
  });
}

// Solicitação sem login. Sem documentos: só tipo, texto curto e um contato opcional. O código de acompanhamento aparece uma vez.
export async function openPublicRequest(db: Database, input: { kind: string; detail: string; contact: string }) {
  if (!isKind(input.kind)) throw new PrivacyError(400, 'Tipo de solicitação inválido.');
  const detail = clean(input.detail, 1500);
  const contact = clean(input.contact, 254);
  if (detail === undefined) throw new PrivacyError(400, 'O detalhe pode ter até 1500 caracteres.');
  if (contact === undefined || (contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))) throw new PrivacyError(400, 'Informe um e-mail válido ou deixe em branco.');
  if (!detail && !contact) throw new PrivacyError(400, 'Descreva o pedido.');
  const code = randomBytes(15).toString('base64url');
  return db.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.privacy.public'), 1)");
    const { rows: [load] } = await tx.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM privacy_request WHERE channel = 'public' AND received_at > clock_timestamp() - interval '1 day'");
    if (load.n >= 200) throw new PrivacyError(429, 'O canal está com muitos pedidos hoje. Tente novamente mais tarde.');
    const protocol = newProtocol();
    const { rows: [row] } = await tx.query<{ id: string }>(`INSERT INTO privacy_request (protocol, channel, kind, detail, contact, tracking_hash)
      VALUES ($1,'public',$2,$3,$4,$5) RETURNING id`, [protocol, input.kind, detail || null, contact || null, hashCode(code)]);
    await addEvent(tx, row.id, null, 'public', 'opened', 'received');
    return { protocol, code };
  });
}

export type RequestView = {
  id: string; protocol: string; kind: RequestKind; scope: 'account' | 'workspace'; workspace: string | null; status: RequestStatus; detail: string | null;
  response: string | null; received: Date; due: Date; responded: Date | null; closed: Date | null; escalated: Date | null;
};
const viewColumns = `r.id::text, r.protocol, r.kind, r.scope, (SELECT w.name FROM workspace w WHERE w.id = r.workspace_id) AS workspace, r.status,
  r.detail, r.response, r.received_at AS received, r.due_at AS due, r.responded_at AS responded, r.closed_at AS closed, r.escalated_at AS escalated`;

// Somente o servidor fornece a identidade autenticada. Nunca reutilizar esta role em fluxos administrativos.
export function holderRead<T>(db: Database, account: string, read: (tx: Queryable) => Promise<T>): Promise<T> {
  return scopedRead(db, 'holder', account, undefined, read);
}

export function listMine(db: Database, account: string) {
  return holderRead(db, account, async tx => {
    const { rows } = await tx.query<RequestView>(`SELECT ${viewColumns} FROM privacy_request r WHERE r.account_id = $1 ORDER BY r.received_at DESC LIMIT 50`, [account]);
    return rows;
  });
}
export function getMine(db: Database, account: string, protocol: string) {
  return holderRead(db, account, async tx => {
    const { rows: [row] } = await tx.query<RequestView>(`SELECT ${viewColumns} FROM privacy_request r WHERE r.account_id = $1 AND r.protocol = $2`, [account, protocol]);
    if (!row) return undefined;
    const { rows: events } = await tx.query<EventView>(eventSql, [row.id]);
    return { request: row, events };
  });
}
export async function trackPublic(db: Queryable, protocol: string, code: string) {
  if (!/^LGPD-[0-9]{4}-[A-Z0-9]{8}$/.test(protocol) || !/^[\w-]{20}$/.test(code)) return undefined;
  const { rows: [row] } = await db.query<RequestView>(
    `SELECT ${viewColumns} FROM privacy_request r WHERE r.channel = 'public' AND r.protocol = $1 AND r.tracking_hash = $2`, [protocol, hashCode(code)]);
  if (!row) return undefined;
  const { rows: events } = await db.query<EventView>(eventSql, [row.id]);
  return { request: row, events };
}
export type EventView = { role: string; action: string; status: RequestStatus | null; at: Date };
const eventSql = 'SELECT actor_role AS role, action, status, at FROM privacy_request_event WHERE request_id = $1 ORDER BY id';

export function withdrawRequest(db: Database, account: string, token: string, protocol: string) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await restrictRows(db, tx, 'request', account);
    const { rows: [row] } = await tx.query<{ id: string }>(`UPDATE privacy_request SET status = 'withdrawn', closed_at = clock_timestamp(), contact = NULL
      WHERE account_id = $1 AND protocol = $2 AND closed_at IS NULL RETURNING id::text`, [account, protocol]);
    if (!row) return false;
    await addEvent(tx, row.id, account, 'holder', 'withdrawn', 'withdrawn');
    return true;
  }).catch(denyConflict(false));
}

// ---- Fila administrativa -----------------------------------------------------------------------------------------------------

export type Attention = 'ok' | 'soon' | 'overdue' | 'done';
export const attentionOf = (view: Pick<RequestView, 'due' | 'closed'>, now = Date.now()): Attention =>
  view.closed ? 'done' : view.due.getTime() < now ? 'overdue' : view.due.getTime() - now <= 3 * 86_400_000 ? 'soon' : 'ok';
export const daysLeft = (due: Date, now = Date.now()) => Math.ceil((due.getTime() - now) / 86_400_000);

export type QueueRow = RequestView & { channel: 'account' | 'public'; requester: string | null; username: string | null; assigned: string | null; contact: string | null; blocked: Date | null };
const queueColumns = `${viewColumns}, r.channel, a.name AS requester, a.username, r.contact, a.processing_blocked_at AS blocked,
  (SELECT s.name FROM account s WHERE s.id = r.assigned_to) AS assigned`;

function needOfficer(actor: string) { if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.'); }

export async function queue(db: Queryable, actor: string, token: string, filter: 'open' | 'all' = 'open') {
  needOfficer(actor);
  await requireActiveFactor(db, actor, 'officer', token);
  const { rows } = await db.query<QueueRow>(`SELECT ${queueColumns} FROM privacy_request r LEFT JOIN account a ON a.id = r.account_id
    WHERE ($1 = 'all' OR r.closed_at IS NULL) ORDER BY (r.closed_at IS NOT NULL), r.due_at LIMIT 200`, [filter]);
  const now = Date.now();
  return { rows, overdue: rows.filter(row => attentionOf(row, now) === 'overdue').length, soon: rows.filter(row => attentionOf(row, now) === 'soon').length };
}
export async function officerCounts(db: Queryable, actor: string) {
  if (!isOfficer(actor)) return undefined;
  const { rows: [row] } = await db.query<{ overdue: number; soon: number; open: number }>(`SELECT
    count(*) FILTER (WHERE due_at < clock_timestamp())::int AS overdue,
    count(*) FILTER (WHERE due_at >= clock_timestamp() AND due_at < clock_timestamp() + interval '3 days')::int AS soon, count(*)::int AS open
    FROM privacy_request WHERE closed_at IS NULL`);
  return row;
}
export async function queueItem(db: Queryable, actor: string, token: string, protocol: string) {
  needOfficer(actor);
  await requireActiveFactor(db, actor, 'officer', token);
  const { rows: [row] } = await db.query<QueueRow>(`SELECT ${queueColumns} FROM privacy_request r LEFT JOIN account a ON a.id = r.account_id WHERE r.protocol = $1`, [protocol]);
  if (!row) return undefined;
  const { rows: events } = await db.query<EventView>(eventSql, [row.id]);
  return { request: row, events };
}

type Handler = { account: string; role: 'officer' | 'controller' };
// Autoriza quem cuida do pedido: responsável de privacidade (qualquer pedido) ou dono do workspace (só pedidos de dados desse workspace).
async function handlerFor(tx: Queryable, actor: string, token: string, protocol: string): Promise<{ id: string; handler: Handler; status: RequestStatus; channel: string } | undefined> {
  const { rows: [row] } = await tx.query<{ id: string; status: RequestStatus; channel: string; scope: string; owner: string | null }>(`
    SELECT r.id::text, r.status, r.channel, r.scope, (SELECT w.owner_id::text FROM workspace w WHERE w.id = r.workspace_id) AS owner
    FROM privacy_request r WHERE r.protocol = $1 FOR UPDATE`, [protocol]);
  if (!row) return undefined;
  if (isOfficer(actor)) {
    await requireActiveFactor(tx, actor, 'officer', token);
    return { id: row.id, handler: { account: actor, role: 'officer' }, status: row.status, channel: row.channel };
  }
  if (row.scope === 'workspace' && row.owner === actor) return { id: row.id, handler: { account: actor, role: 'controller' }, status: row.status, channel: row.channel };
  return undefined;
}

export type Decision = 'in_review' | 'answered' | 'rejected' | 'forwarded';
export function decideRequest(db: Database, actor: string, token: string, protocol: string, decision: string, response: string) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, actor, hashToken(token))) throw new PrivacyError(403, 'Sessão inválida.');
    const found = await handlerFor(tx, actor, token, protocol);
    if (!found) throw new PrivacyError(404, 'Solicitação indisponível.');
    if (closing.has(found.status)) throw new PrivacyError(409, 'A solicitação já foi encerrada.');
    if (!['in_review', 'answered', 'rejected', 'forwarded'].includes(decision)) throw new PrivacyError(400, 'Decisão inválida.');
    const status = decision as Decision;
    if (status === 'in_review') {
      await tx.query("UPDATE privacy_request SET status = 'in_review', assigned_to = COALESCE(assigned_to, $2) WHERE id = $1", [found.id, actor]);
      await addEvent(tx, found.id, actor, found.handler.role, 'status', 'in_review');
      return;
    }
    const text = clean(response, 4000);
    if (!text || text.length < 10) throw new PrivacyError(400, 'A resposta fundamentada precisa ter de 10 a 4000 caracteres.');
    if (status === 'forwarded' && found.handler.role === 'controller') throw new PrivacyError(400, 'O dono do workspace responde ou recusa; não encaminha.');
    await tx.query(`UPDATE privacy_request SET status = $2, response = $3, responded_at = clock_timestamp(), responded_by = $4,
      closed_at = clock_timestamp(), contact = NULL WHERE id = $1`, [found.id, status, text, actor]);
    await addEvent(tx, found.id, actor, found.handler.role, 'answered', status);
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); });
}

export function escalateRequest(db: Database, actor: string, token: string, protocol: string) {
  return db.transaction(async tx => {
    if (!await lockSession(tx, actor, hashToken(token))) throw new PrivacyError(403, 'Sessão inválida.');
    const found = await handlerFor(tx, actor, token, protocol);
    if (!found || found.handler.role !== 'officer') throw new PrivacyError(404, 'Solicitação indisponível.');
    if (closing.has(found.status)) throw new PrivacyError(409, 'A solicitação já foi encerrada.');
    await tx.query('UPDATE privacy_request SET escalated_at = COALESCE(escalated_at, clock_timestamp()) WHERE id = $1', [found.id]);
    await addEvent(tx, found.id, actor, 'officer', 'escalated');
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); });
}

// Pedidos de dados de um workspace, para o dono (controlador). Mostra o nome público de quem pediu, sem e-mail.
// Com `workspace`, só os pedidos desse workspace (painel do controlador); sem ele, os de todos os workspaces do dono.
export async function workspaceRequests(db: Queryable, owner: string, workspace: string | null = null) {
  const { rows } = await db.query<QueueRow>(`SELECT ${queueColumns} FROM privacy_request r JOIN workspace w ON w.id = r.workspace_id AND w.owner_id = $1
    LEFT JOIN account a ON a.id = r.account_id WHERE r.scope = 'workspace' AND ($2::uuid IS NULL OR r.workspace_id = $2::uuid)
    ORDER BY (r.closed_at IS NOT NULL), r.due_at LIMIT 100`, [owner, workspace]);
  return rows.map(row => ({ ...row, contact: null }));
}
export async function workspaceItem(db: Queryable, owner: string, protocol: string) {
  const { rows: [row] } = await db.query<QueueRow>(`SELECT ${queueColumns} FROM privacy_request r JOIN workspace w ON w.id = r.workspace_id AND w.owner_id = $1
    LEFT JOIN account a ON a.id = r.account_id WHERE r.scope = 'workspace' AND r.protocol = $2`, [owner, protocol]);
  if (!row) return undefined;
  const { rows: events } = await db.query<EventView>(eventSql, [row.id]);
  return { request: { ...row, contact: null }, events };
}

// ---- Bloqueio de dados (art. 18, IV) ----------------------------------------------------------------------------------------
// Estado reversível aplicado por responsável de privacidade a partir de uma solicitação de conta (eliminação, oposição ou revogação).
// Suspende o tratamento NÃO essencial sem apagar nada: a conta some da busca de perfis e do perfil público de dev, o Feed deixa de mostrar
// seus posts e comentários a outras pessoas e novas publicações ficam suspensas. Login, mensagens privadas, workspaces e a exportação
// continuam (são essenciais ao serviço e ao próprio direito). Ordem de travas: sessão -> suspensão do Feed (a mesma de quem escreve)
// -> solicitação -> conta. Exige 2FA ativa do responsável e deixa trilha (privacy_request_event e data_block) sem conteúdo.
const blockKinds = new Set<RequestKind>(['elimination', 'objection', 'consent_revocation']);
export type BlockResult = 'blocked' | 'released' | 'unchanged';

export function setProcessingBlock(db: Database, actor: string, token: string, protocol: string, on: boolean): Promise<BlockResult> {
  return db.transaction(async (tx): Promise<BlockResult> => {
    if (!await lockSession(tx, actor, hashToken(token))) throw new PrivacyError(403, 'Sessão inválida.');
    needOfficer(actor);
    await requireActiveFactor(tx, actor, 'officer', token);
    const { rows: [peek] } = await tx.query<{ account_id: string | null }>('SELECT account_id::text FROM privacy_request WHERE protocol = $1', [protocol]);
    if (!peek?.account_id) throw new PrivacyError(404, 'Solicitação indisponível.');
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.suspension'), hashtext($1))", [peek.account_id]);
    const { rows: [request] } = await tx.query<{ id: string; kind: RequestKind; closed: boolean; account_id: string | null; channel: string }>(
      'SELECT id::text, kind, closed_at IS NOT NULL AS closed, account_id::text, channel FROM privacy_request WHERE protocol = $1 FOR UPDATE', [protocol]);
    if (!request || request.account_id !== peek.account_id || request.channel !== 'account') throw new PrivacyError(404, 'Solicitação indisponível.');
    const { rows: [target] } = await tx.query<{ blocked: boolean }>(
      'SELECT processing_blocked_at IS NOT NULL AS blocked FROM account WHERE id = $1 AND removed_at IS NULL FOR UPDATE', [request.account_id]);
    if (!target) throw new PrivacyError(404, 'Solicitação indisponível.');
    if (on) {
      if (!blockKinds.has(request.kind)) throw new PrivacyError(400, 'O bloqueio parte de pedido de eliminação, oposição ou revogação de consentimento.');
      if (request.closed) throw new PrivacyError(409, 'A solicitação já foi encerrada. Bloqueie antes de responder.');
      if (target.blocked) return 'unchanged';
      await tx.query('INSERT INTO data_block (account_id, request_id, blocked_by) VALUES ($1,$2,$3)', [request.account_id, request.id, actor]);
      await tx.query('UPDATE account SET processing_blocked_at = clock_timestamp() WHERE id = $1', [request.account_id]);
      await addEvent(tx, request.id, actor, 'officer', 'blocked');
      return 'blocked';
    }
    if (!target.blocked) return 'unchanged';
    await tx.query('UPDATE data_block SET released_at = clock_timestamp(), released_by = $2 WHERE account_id = $1 AND released_at IS NULL', [request.account_id, actor]);
    await tx.query('UPDATE account SET processing_blocked_at = NULL WHERE id = $1', [request.account_id]);
    await addEvent(tx, request.id, actor, 'officer', 'released');
    return 'released';
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); return result; });
}

// ---- Documentos legais ------------------------------------------------------------------------------------------------------

export const legalKinds = {
  privacy_policy: 'Política de Privacidade', terms_of_service: 'Termos de Uso', acceptable_use: 'Política de uso aceitável',
  cookies: 'Política de cookies', remote_control_terms: 'Termos do Remote Control e agentes de SI', retention_policy: 'Política de retenção e exclusão'
} as const;
export type LegalKind = keyof typeof legalKinds;
export type LegalRow = { id: string; kind: LegalKind; version: string; title: string; state: 'approved' | 'superseded'; effective: Date; accepted: Date | null };

// Só versões aprovadas aparecem. Rascunhos e versões em revisão nunca saem daqui.
export async function legalDocuments(db: Queryable, account?: string) {
  const { rows } = await db.query<LegalRow>(`SELECT d.id::text, d.kind, d.version, d.title, d.state, d.effective_from AS effective,
    (SELECT a.accepted_at FROM legal_acceptance a WHERE a.document_id = d.id AND a.account_id = $1) AS accepted
    FROM legal_document d WHERE d.state IN ('approved','superseded') AND d.effective_from <= clock_timestamp()
    ORDER BY d.kind, d.effective_from DESC LIMIT 100`, [account ?? null]);
  const seen = new Set<string>();
  const current = rows.filter(row => row.state === 'approved' && !seen.has(row.kind) && seen.add(row.kind));
  return { current, history: rows.filter(row => !current.includes(row)) };
}
export async function legalBody(db: Queryable, id: string) {
  if (!isId(id)) return undefined;
  const { rows: [row] } = await db.query<{ title: string; version: string; body: string }>(`SELECT title, version, body FROM legal_document
    WHERE id = $1 AND state IN ('approved','superseded') AND effective_from <= clock_timestamp()`, [id]);
  return row;
}
export function acceptLegal(db: Database, account: string, token: string, id: string) {
  if (!isId(id)) return Promise.resolve(false);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    const { rows: [doc] } = await tx.query(`SELECT 1 FROM legal_document WHERE id = $1 AND state = 'approved' AND effective_from <= clock_timestamp()`, [id]);
    if (!doc) return false;
    await tx.query("INSERT INTO legal_acceptance (account_id, document_id, source) VALUES ($1,$2,'settings') ON CONFLICT DO NOTHING", [account, id]);
    return true;
  }).catch(denyConflict(false));
}
// Ferramenta de operação (não há rota): registra uma versão. Aprovar exige referência da revisão jurídica e data de vigência.
export async function registerLegalDocument(db: Queryable, input: { kind: LegalKind; version: string; title: string; body: string;
  state?: 'draft' | 'in_review' | 'approved'; approvalRef?: string; effectiveFrom?: Date }) {
  const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO legal_document (kind, version, title, body, state, approval_ref, effective_from)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`, [input.kind, input.version, input.title, input.body, input.state ?? 'draft', input.approvalRef ?? null, input.effectiveFrom ?? null]);
  if (input.state === 'approved') await db.query("UPDATE legal_document SET state = 'superseded' WHERE kind = $1 AND id <> $2 AND state = 'approved'", [input.kind, row.id]);
  return row.id;
}
