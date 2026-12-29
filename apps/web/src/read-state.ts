import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { normalizeUsername } from './identity.ts';

// Estado de leitura e menções do painel. Escritas seguem sessão → associação → recurso, em READ COMMITTED.
// O cursor só avança (GREATEST) e nunca passa da última mensagem existente: um valor forjado não esconde mensagens futuras.

export const homePages = ['workspace', 'dashboard', 'github'] as const;
export type HomePage = typeof homePages[number];
export const isHomePage = (value: unknown): value is HomePage => typeof value === 'string' && (homePages as readonly string[]).includes(value);

const maxMentions = 10;

// "@usuario" com o nome único da conta. Não casa e-mails (antes do @ há letra ou número) nem repetições.
export function extractMentions(body: string) {
  const found = new Set<string>();
  for (const match of body.matchAll(/(?<![\p{L}\p{N}_@.-])@([A-Za-z][A-Za-z0-9_-]{2,29})(?![A-Za-z0-9_-])/gu)) {
    const name = normalizeUsername(match[1]);
    if (name) found.add(name);
    if (found.size >= maxMentions) break;
  }
  return [...found];
}

// Mesma transação da mensagem. Só quem tem acesso atual ao workspace recebe a menção; a leitura confere de novo.
export async function recordMentions(tx: Queryable, workspace: string, channel: string, message: string, author: string, body: string) {
  const names = extractMentions(body);
  if (!names.length) return 0;
  const result = await tx.query(`
    INSERT INTO mention (account_id, workspace_id, channel_id, message_id, author_id)
    SELECT a.id, $1, $2, $3::bigint, $4 FROM account a
    JOIN workspace_access access ON access.account_id = a.id AND access.workspace_id = $1
    WHERE a.id <> $4 AND a.username = ANY(string_to_array($5, ',')) ON CONFLICT DO NOTHING
  `, [workspace, channel, message, author, names.join(',')]);
  return result.affectedRows ?? 0;
}

async function lockOwn(tx: Queryable, workspace: string, account: string) {
  await tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE',
    [workspace, account]).catch(accessLockError);
}


export async function markRead(
  db: Database, workspace: string, account: string, token: string, kind: 'channel' | 'direct', target: string, upTo: string, delivered = false
) {
  if (!/^\d{1,18}$/.test(upTo)) return false;
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return false;
    if (kind === 'channel') {
      await lockOwn(tx, workspace, account);
      const result = await tx.query(`
        INSERT INTO channel_read (account_id, channel_id, last_id)
        SELECT $2, c.id, LEAST($5::bigint, last.id)
        FROM channel c JOIN workspace_access access ON access.workspace_id = c.workspace_id AND access.account_id = $2
        CROSS JOIN LATERAL (SELECT max(id) AS id FROM message WHERE channel_id = c.id) last
        WHERE c.id = $3 AND c.workspace_id = $1 AND last.id IS NOT NULL AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$4 AND expires_at > clock_timestamp())
        ON CONFLICT (account_id, channel_id) DO UPDATE
          SET last_id = GREATEST(channel_read.last_id, EXCLUDED.last_id), held = false, updated_at = now() WHERE NOT (channel_read.held AND $6::boolean)
      `, [workspace, account, target, tokenHash, upTo, delivered]);
      return Boolean(result.affectedRows);
    }
    const { rows: [conversation] } = await tx.query<{ peer_id: string }>(
      'SELECT peer_id FROM direct_read_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3', [workspace, account, target]);
    if (!conversation) return false;
    await tx.query(`SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id IN ($2, $3)
      ORDER BY account_id FOR SHARE`, [workspace, account, conversation.peer_id]).catch(accessLockError);
    const result = await tx.query(`
      INSERT INTO direct_read (account_id, conversation_id, last_id)
      SELECT $2, access.id, LEAST($5::bigint, last.id)
      FROM direct_read_access access
      CROSS JOIN LATERAL (SELECT max(id) AS id FROM direct_message WHERE conversation_id = access.id) last
      WHERE access.id = $3 AND access.workspace_id = $1 AND access.account_id = $2 AND last.id IS NOT NULL AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$4 AND expires_at > clock_timestamp())
      ON CONFLICT (account_id, conversation_id) DO UPDATE
        SET last_id = GREATEST(direct_read.last_id, EXCLUDED.last_id), held = false, updated_at = now() WHERE NOT (direct_read.held AND $6::boolean)
    `, [workspace, account, target, tokenHash, upTo, delivered]);
    return Boolean(result.affectedRows);
  }).catch(denyConflict(false));
}

// "Marcar como não lida": o ponto de leitura volta para antes da mensagem (nunca avança) e fica preso (`held`), para a entrega ao
// vivo não marcar de novo. Abrir a conversa outra vez solta e marca normalmente. Devolve a sala da mensagem, ou undefined sem acesso.
export async function markUnread(db: Database, workspace: string, account: string, token: string, kind: 'channel' | 'direct', id: string) {
  if (!/^\d{1,18}$/.test(id)) return undefined;
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return undefined;
    await lockOwn(tx, workspace, account);
    const live = 'EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$4 AND expires_at > clock_timestamp())';
    const { rows: [row] } = await tx.query<{ target: string }>(kind === 'channel' ? `
      INSERT INTO channel_read (account_id, channel_id, last_id, held)
      SELECT $2, c.id, m.id - 1, true FROM message m JOIN channel c ON c.id = m.channel_id
      JOIN workspace_access access ON access.workspace_id = c.workspace_id AND access.account_id = $2
      WHERE m.id = $3::bigint AND c.workspace_id = $1 AND m.deleted_at IS NULL AND ${live}
      ON CONFLICT (account_id, channel_id) DO UPDATE SET last_id = LEAST(channel_read.last_id, EXCLUDED.last_id), held = true, updated_at = now()
      RETURNING channel_id::text AS target` : `
      INSERT INTO direct_read (account_id, conversation_id, last_id, held)
      SELECT $2, access.id, m.id - 1, true FROM direct_message m JOIN direct_read_access access ON access.id = m.conversation_id
      WHERE m.id = $3::bigint AND access.workspace_id = $1 AND access.account_id = $2 AND m.deleted_at IS NULL AND ${live}
      ON CONFLICT (account_id, conversation_id) DO UPDATE SET last_id = LEAST(direct_read.last_id, EXCLUDED.last_id), held = true, updated_at = now()
      RETURNING conversation_id::text AS target`, [workspace, account, id, tokenHash]);
    return row?.target;
  }).catch(denyConflict(undefined));
}

export async function heldRead(db: Queryable, account: string, kind: 'channel' | 'direct', target: string) {
  const { rows } = await db.query(kind === 'channel' ? 'SELECT 1 FROM channel_read WHERE account_id = $1 AND channel_id = $2::uuid AND held'
    : 'SELECT 1 FROM direct_read WHERE account_id = $1 AND conversation_id = $2::uuid AND held', [account, target]);
  return rows.length > 0;
}

// "Marcar tudo como lido" no workspace ativo. Só canais e conversas que a pessoa pode ler agora.
export async function markAllRead(db: Database, workspace: string, account: string, token: string) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return false;
    await lockOwn(tx, workspace, account);
    await tx.query(`
      INSERT INTO channel_read (account_id, channel_id, last_id)
      SELECT $2, c.id, max(m.id) FROM channel c
      JOIN workspace_access access ON access.workspace_id = c.workspace_id AND access.account_id = $2
      JOIN message m ON m.channel_id = c.id
      WHERE c.workspace_id = $1 AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$3 AND expires_at > clock_timestamp())
      GROUP BY c.id
      ON CONFLICT (account_id, channel_id) DO UPDATE
        SET last_id = GREATEST(channel_read.last_id, EXCLUDED.last_id), held = false, updated_at = now()
    `, [workspace, account, tokenHash]);
    await tx.query(`
      INSERT INTO direct_read (account_id, conversation_id, last_id)
      SELECT $2, access.id, max(m.id) FROM direct_read_access access
      JOIN direct_message m ON m.conversation_id = access.id
      WHERE access.workspace_id = $1 AND access.account_id = $2 AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$3 AND expires_at > clock_timestamp())
      GROUP BY access.id
      ON CONFLICT (account_id, conversation_id) DO UPDATE
        SET last_id = GREATEST(direct_read.last_id, EXCLUDED.last_id), held = false, updated_at = now()
    `, [workspace, account, tokenHash]);
    return true;
  }).catch(denyConflict(false));
}

export async function setHomePage(db: Database, account: string, token: string, home: HomePage) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return false;
    await tx.query('SELECT id FROM account WHERE id=$1 FOR UPDATE', [account]);
    const saved = await tx.query(`UPDATE account SET home_page=$3 WHERE id=$1 AND EXISTS (
      SELECT FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp())`, [account, tokenHash, home]);
    return !!saved.affectedRows;
  }).catch(denyConflict(false));
}

// Mensagem entregue por SSE a uma tela aberta conta como lida. Falha silenciosa: o painel só perde precisão.
export function markDelivered(
  db: Database, workspace: string, account: string, token: string, kind: 'channel' | 'direct', target: string,
  rows: readonly { id: string | null }[]
) {
  let last = '';
  for (const { id } of rows) if (id && (id.length > last.length || (id.length === last.length && id > last))) last = id;
  if (last) void markRead(db, workspace, account, token, kind, target, last, true).catch(() => undefined);
}
