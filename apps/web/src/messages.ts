import { restrictRows } from './row-security.ts';
import { hashToken } from './auth.ts';
import { wakeLive } from './live-wake.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { recordMentions } from './read-state.ts';
import { lockRate, maxChannels, ResourceLimit } from './limits.ts';
import { sendKey } from './send-key.ts';

export async function sendChannelMessage(db: Database, workspace: string, account: string, token: string, channel: string, body: string, key?: string | null) {
  const tokenHash = hashToken(token);
  const stored = sendKey(key, body);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return false;
    await lockMembership(tx, workspace, account);
    // Allocate IDs only after earlier writers in this channel commit or roll back.
    const { rows: [allowed] } = await tx.query(`
      SELECT channel.id FROM channel
      JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
      WHERE channel.id = $1 AND channel.workspace_id = $2 AND account_id = $3
        AND role IN ('owner', 'administrator', 'member')
      FOR UPDATE OF channel
    `, [channel, workspace, account]);
    if (!allowed) return false;
    await restrictRows(db, tx, 'chat', account, workspace, tokenHash);
    // Repetição do mesmo formulário: o envio original vale (a trava do canal acima serializa as duas tentativas).
    if (stored && (await tx.query('SELECT id FROM message WHERE channel_id = $1 AND author_id = $2 AND send_key IN ($3, split_part($3, \'.\', 1))', [channel, account, stored])).rows.length) return true;
    const { rows: [created] } = await tx.query<{ id: string }>(
      `INSERT INTO message (channel_id, author_id, body, send_key)
       SELECT $1, $2, $3, NULLIF($5::text, '') FROM session
       WHERE account_id = $2 AND token_hash = $4 AND expires_at > clock_timestamp()
       RETURNING id::text`,
      [channel, account, body, tokenHash, stored]
    );
    if (!created) return false;
    await wakeLive(tx, 'channel', channel);
    // Menções @usuario na mesma transação: só contas com acesso atual ao workspace.
    await recordMentions(tx, workspace, channel, created.id, account, body);
    return true;
  }).catch(denyConflict(false));
}

function lockMembership(tx: Queryable, workspace: string, account: string) {
  return tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE',
    [workspace, account]).catch(accessLockError);
}

export async function createChannel(db: Database, workspace: string, account: string, token: string, name: string) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return;
    // Sessão → taxa (advisory por workspace) → associação. A contagem e o INSERT ficam sob a mesma trava.
    await lockRate(tx, 'channel.create', workspace);
    await lockMembership(tx, workspace, account);
    const { rows: [existing] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM channel WHERE workspace_id=$1', [workspace]);
    if (Number(existing.total) >= maxChannels) throw new ResourceLimit(`Limite de ${maxChannels} canais por workspace.`);
    const { rows: [channel] } = await tx.query<{ id: string }>(`
      INSERT INTO channel (workspace_id, name)
      SELECT access.workspace_id, $2 FROM workspace_access access
      JOIN session ON session.account_id = access.account_id
      WHERE access.workspace_id = $1 AND access.account_id = $3 AND access.role IN ('owner', 'administrator')
        AND session.token_hash = $4 AND session.expires_at > clock_timestamp()
      RETURNING id
    `, [workspace, name, account, tokenHash]);
    return channel?.id;
  }).catch(denyConflict(undefined));
}
