import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate } from './limits.ts';
import { wakeLive } from './live-wake.ts';
import { reactionCodes, type Reaction, type ReactionCode } from './reaction-codes.ts';
import type { ChangeKind, Changed } from './message-edit.ts';

// Reações em mensagem de canal, resposta de thread ou conversa direta (migração 1053).
// Ordem de travas: sessão → taxa (advisory por conta) → associações (FOR SHARE) → sala (canal, mensagem raiz ou conversa, FOR UPDATE)
// → linha da mensagem. É a ordem de message-edit.ts: a sala é a mesma que serializa o INSERT, então o cursor (changed_at, id) do tempo real
// nunca é pulado. Reagir move `changed_at` da mensagem; o evento `updated` já existente leva as contagens aos outros leitores.
// Só reage quem pode escrever no workspace (owner, administrator, member) e, na conversa direta, só com as duas pontas ativas.
// Mensagem apagada não recebe reação. Nunca há texto livre: o código vem da lista fechada de reaction-codes.ts.

const writers = ['owner', 'administrator', 'member'];
const guard = 'EXISTS (SELECT 1 FROM session WHERE account_id = $2 AND token_hash = $3 AND expires_at > clock_timestamp())';
// SQL fixo por tipo (sem interpolação): leitura, alternância e contagem.
const statements = {
  channel: {
    home: 'SELECT channel_id::text AS scope FROM message WHERE id = $1::bigint',
    lock: 'SELECT id FROM message WHERE id = $1::bigint AND channel_id = $2::uuid AND deleted_at IS NULL FOR UPDATE',
    touch: `UPDATE message SET changed_at = clock_timestamp() WHERE id = $1::bigint AND deleted_at IS NULL AND ${guard}`,
    remove: 'DELETE FROM channel_reaction WHERE message_id = $1::bigint AND account_id = $2 AND code = $3',
    add: 'INSERT INTO channel_reaction (message_id, account_id, code) VALUES ($1::bigint, $2, $3) ON CONFLICT DO NOTHING',
    summary: 'SELECT code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM channel_reaction WHERE message_id = $1::bigint GROUP BY code',
    many: 'SELECT message_id::text AS id, code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM channel_reaction WHERE message_id = ANY($1::bigint[]) GROUP BY message_id, code'
  },
  thread: {
    home: 'SELECT parent_id::text AS scope FROM channel_reply WHERE id = $1::bigint',
    lock: 'SELECT id FROM channel_reply WHERE id = $1::bigint AND parent_id = $2::bigint AND deleted_at IS NULL FOR UPDATE',
    touch: `UPDATE channel_reply SET changed_at = clock_timestamp() WHERE id = $1::bigint AND deleted_at IS NULL AND ${guard}`,
    remove: 'DELETE FROM thread_reaction WHERE reply_id = $1::bigint AND account_id = $2 AND code = $3',
    add: 'INSERT INTO thread_reaction (reply_id, account_id, code) VALUES ($1::bigint, $2, $3) ON CONFLICT DO NOTHING',
    summary: 'SELECT code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM thread_reaction WHERE reply_id = $1::bigint GROUP BY code',
    many: 'SELECT reply_id::text AS id, code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM thread_reaction WHERE reply_id = ANY($1::bigint[]) GROUP BY reply_id, code'
  },
  direct: {
    home: 'SELECT conversation_id::text AS scope FROM direct_message WHERE id = $1::bigint',
    lock: 'SELECT id FROM direct_message WHERE id = $1::bigint AND conversation_id = $2::uuid AND deleted_at IS NULL FOR UPDATE',
    touch: `UPDATE direct_message SET changed_at = clock_timestamp() WHERE id = $1::bigint AND deleted_at IS NULL AND ${guard}`,
    remove: 'DELETE FROM direct_reaction WHERE message_id = $1::bigint AND account_id = $2 AND code = $3',
    add: 'INSERT INTO direct_reaction (message_id, account_id, code) VALUES ($1::bigint, $2, $3) ON CONFLICT DO NOTHING',
    summary: 'SELECT code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM direct_reaction WHERE message_id = $1::bigint GROUP BY code',
    many: 'SELECT message_id::text AS id, code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM direct_reaction WHERE message_id = ANY($1::bigint[]) GROUP BY message_id, code'
  }
} as const;

type Row = { code: ReactionCode; count: number; mine: boolean };
const order = new Map<string, number>(reactionCodes.map((item, index) => [item.code, index]));
const sorted = (rows: Row[]): Reaction[] => rows
  .map(row => ({ code: row.code, count: Number(row.count), mine: row.mine }))
  .sort((a, b) => (order.get(a.code) ?? 99) - (order.get(b.code) ?? 99));

// Reações das mensagens já lidas e autorizadas pela página (ids vêm do banco). Uma consulta por tipo.
export async function loadReactions(db: Queryable, kind: ChangeKind, ids: string[], viewer: string): Promise<Map<string, Reaction[]>> {
  const out = new Map<string, Reaction[]>();
  if (!ids.length) return out;
  const { rows } = await db.query<Row & { id: string }>(statements[kind].many, [ids, viewer]);
  for (const row of rows) out.set(row.id, [...(out.get(row.id) ?? []), row]);
  for (const [id, list] of out) out.set(id, sorted(list));
  return out;
}

export async function attachReactions<T extends { id: string; deleted?: boolean; reactions?: Reaction[] }>(
  db: Queryable, kind: ChangeKind, messages: T[], viewer: string
) {
  const live = messages.filter(message => !message.deleted);
  const found = await loadReactions(db, kind, live.map(message => message.id), viewer);
  for (const message of live) message.reactions = found.get(message.id) ?? [];
}

const directAccess = [
  'SELECT peer_id FROM direct_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3::uuid',
  'SELECT c.id FROM direct_conversation c JOIN direct_access access ON access.id = c.id WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3::uuid FOR UPDATE OF c'
] as const;

function lockMembers(tx: Queryable, workspace: string, accounts: string[]) {
  return tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = ANY($2::uuid[]) ORDER BY account_id FOR SHARE',
    [workspace, accounts]).catch(accessLockError);
}

export type ToggleResult = { where: Changed; reactions: Reaction[] };

// Liga ou desliga a reação da conta. Devolve onde a mensagem mora e as reações atuais, ou undefined quando a mensagem não existe,
// foi apagada ou a conta perdeu o acesso (a mesma resposta para todos esses casos).
export async function toggleReaction(
  db: Database, workspace: string, account: string, token: string, kind: ChangeKind, id: string, code: ReactionCode
): Promise<ToggleResult | undefined> {
  const tokenHash = hashToken(token);
  const sql = statements[kind];
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return undefined;
    await lockRate(tx, 'message.react', account);
    const { rows: [home] } = await tx.query<{ scope: string }>(sql.home, [id]);
    if (!home) return undefined;
    let where: Changed;
    let wake: [Parameters<typeof wakeLive>[1], string];
    if (kind === 'direct') {
      const { rows: [access] } = await tx.query<{ peer_id: string }>(directAccess[0], [workspace, account, home.scope]);
      if (!access) return undefined;
      await lockMembers(tx, workspace, [account, access.peer_id]);
      const { rows: [locked] } = await tx.query(directAccess[1], [workspace, account, home.scope]);
      if (!locked) return undefined;
      where = { conversation: home.scope };
      wake = ['direct', home.scope];
    } else {
      await lockMembers(tx, workspace, [account]);
      const { rows: [room] } = kind === 'channel'
        ? await tx.query<{ channel: string }>(`
          SELECT c.id::text AS channel FROM channel c JOIN workspace_access access ON access.workspace_id = c.workspace_id
          WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3::uuid AND access.role::text = ANY($4::text[])
          FOR UPDATE OF c`, [workspace, account, home.scope, writers])
        : await tx.query<{ channel: string }>(`
          SELECT c.id::text AS channel FROM message m JOIN channel c ON c.id = m.channel_id
          JOIN workspace_access access ON access.workspace_id = c.workspace_id
          WHERE c.workspace_id = $1 AND access.account_id = $2 AND m.id = $3::bigint AND access.role::text = ANY($4::text[])
          FOR UPDATE OF m`, [workspace, account, home.scope, writers]);
      if (!room) return undefined;
      where = kind === 'channel' ? { channel: room.channel } : { channel: room.channel, parent: home.scope };
      wake = kind === 'channel' ? ['channel', room.channel] : ['thread', home.scope];
    }
    const { rows: [message] } = await tx.query(sql.lock, [id, home.scope]);
    if (!message) return undefined;
    // `touch` confere de novo a sessão depois das esperas e só então a reação é escrita.
    const touched = await tx.query(sql.touch, [id, account, tokenHash]);
    if (!touched.affectedRows) return undefined;
    const removed = await tx.query(sql.remove, [id, account, code]);
    if (!removed.affectedRows) await tx.query(sql.add, [id, account, code]);
    const { rows } = await tx.query<Row>(sql.summary, [id, account]);
    await wakeLive(tx, wake[0], wake[1]);
    return { where, reactions: sorted(rows) };
  }).catch(denyConflict(undefined));
}
