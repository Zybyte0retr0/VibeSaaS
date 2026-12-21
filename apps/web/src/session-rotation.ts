import { randomBytes } from 'node:crypto';
import { recordAuditStrict } from './audit.ts';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import { raiseAlert } from './security-alerts.ts';

// Rotação do token de sessão (LGPD seção 3). O token do cookie é trocado por um novo a cada `rotateSeconds` de uso (padrão 6 h, dentro
// das 24 h da sessão) e logo depois de ações sensíveis (troca de senha, 2FA ligada ou desligada). O prazo absoluto da sessão NÃO é
// ampliado: o sucessor herda expires_at.
//
// Como funciona sem tocar nas consultas que conferem token_hash: a rotação cria uma linha NOVA (mesma família, mesma conta, mesmo
// escopo e mesmo public_id, para a lista de sessões não mudar) e encurta o expires_at da linha antiga para a janela de tolerância
// (padrão 30 s). Nesse intervalo o token antigo continua valendo em tudo (requisições em voo, SSE), porque para o resto do sistema ele
// é só uma sessão ainda não vencida. Depois, a linha antiga vence e fica como marca (rotated_to preenchido).
//
// O sucessor herda também auth_method (como a sessão foi aberta, privileged.ts): a rotação nunca enfraquece nem fortalece o acesso.
//
// Reutilização: um token antigo apresentado DEPOIS da janela, enquanto a família ainda tem uma sessão viva, indica cópia do cookie. A
// família inteira é encerrada, a trilha recebe session.reuse_detected e a conta recebe um alerta persistente.
//
// Ordem de travas: uma linha de sessão por vez (FOR UPDATE) na rotação; a reutilização toma antes a trava consultiva da família e depois
// as linhas em ordem de token_hash. A rotação nunca espera por outra trava e a limpeza (session-cleanup.ts) usa SKIP LOCKED.

export const graceSecondsDefault = 30;
export const graceSeconds = (env: NodeJS.ProcessEnv = process.env) => {
  const raw = env.TALKBYTE_SESSION_GRACE_SECONDS?.trim() ?? '';
  return /^\d{1,4}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : graceSecondsDefault;
};

type Row = { account_id: string; expires_at: Date; active_workspace: string | null; scope_version: string; public_id: string; created_at: Date | null;
  last_seen_at: Date | null; device_label: string | null; family: string; auth_method: string | null };

/** Troca o token. Devolve o novo token (para o cookie) ou nada se ninguém precisava trocar (já trocado por outra requisição, vencido, fora do prazo). */
export function rotateSession(db: Database, account: string, token: string, options: { force?: boolean; rotateAfter?: number; grace?: number } = {}): Promise<string | undefined> {
  const oldHash = hashToken(token);
  const next = randomBytes(32).toString('base64url');
  return db.transaction(async tx => {
    const { rows: [row] } = await tx.query<Row>(`SELECT account_id::text, expires_at, active_workspace::text, scope_version::text, public_id::text, created_at, last_seen_at,
        device_label, family::text, auth_method FROM session
      WHERE token_hash = $1 AND account_id = $2 AND rotated_to IS NULL AND expires_at > clock_timestamp()
        AND ($3::boolean OR COALESCE(issued_at, created_at, '-infinity'::timestamptz) <= clock_timestamp() - make_interval(secs => $4::int))
      FOR UPDATE`, [oldHash, account, Boolean(options.force), options.rotateAfter ?? 0]);
    if (!row) return undefined;
    await tx.query(`UPDATE session SET rotated_to = $2, rotated_at = clock_timestamp(), public_id = gen_random_uuid(),
      expires_at = LEAST(expires_at, clock_timestamp() + make_interval(secs => $3::int)) WHERE token_hash = $1`, [oldHash, hashToken(next), options.grace ?? graceSecondsDefault]);
    await tx.query(`INSERT INTO session (token_hash, account_id, expires_at, active_workspace, scope_version, public_id, created_at, last_seen_at, device_label, family, issued_at, auth_method)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp(), $11)`,
    [hashToken(next), row.account_id, row.expires_at, row.active_workspace, row.scope_version, row.public_id, row.created_at, row.last_seen_at, row.device_label, row.family, row.auth_method]);
    return next;
  });
}

/** Token que não vale mais: era de uma linha já trocada e a família continua viva? Então encerra a família. Devolve a conta atingida. */
export function handleReuse(db: Database, token: string): Promise<{ account: string; ended: number } | undefined> {
  const hash = hashToken(token);
  return db.transaction(async tx => {
    const { rows: [seen] } = await tx.query<{ family: string; account_id: string }>(`SELECT s.family::text, s.account_id::text FROM session s
      WHERE s.token_hash = $1 AND s.rotated_to IS NOT NULL AND s.expires_at <= clock_timestamp()
        AND EXISTS (SELECT 1 FROM session n WHERE n.family = s.family AND n.rotated_to IS NULL AND n.expires_at > clock_timestamp())`, [hash]);
    if (!seen) return undefined;
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.session.family'), hashtext($1))", [seen.family]);
    await tx.query('SELECT token_hash FROM session WHERE family = $1::uuid ORDER BY token_hash FOR UPDATE', [seen.family]);
    // Reconfere sob trava: outra detecção pode ter encerrado a família enquanto esta esperava.
    const { rows: [alive] } = await tx.query(`SELECT 1 FROM session WHERE family = $1::uuid AND rotated_to IS NULL AND expires_at > clock_timestamp()`, [seen.family]);
    if (!alive) return undefined;
    const gone = await tx.query("DELETE FROM session WHERE family = $1::uuid RETURNING pg_notify('talkbyte_access', scope_version::text)", [seen.family]);
    await raiseAlert(tx, seen.account_id, 'token_reuse', null);
    await recordAuditStrict(tx, { action: 'session.reuse_detected', actor: seen.account_id, targetKind: 'account', targetRef: seen.account_id, result: 'denied' });
    return { account: seen.account_id, ended: gone.affectedRows ?? gone.rows.length };
  });
}
