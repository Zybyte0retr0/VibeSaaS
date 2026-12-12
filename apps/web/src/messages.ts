import type { Database } from './database.ts';

export async function sendChannelMessage(db: Database, workspace: string, account: string, channel: string, body: string) {
  return db.transaction(async tx => {
    // Membership revocation and this message write must serialize, as in thread replies:
    // a removal either commits first and the write is rejected, or waits for the write to commit.
    await tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE',
      [workspace, account]);
    const result = await tx.query(`
      INSERT INTO message (channel_id, author_id, body)
      SELECT channel.id, $3, $4 FROM channel
      JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
      WHERE channel.id = $1 AND channel.workspace_id = $2 AND account_id = $3
        AND role IN ('owner', 'administrator', 'member')
    `, [channel, workspace, account, body]);
    return Boolean(result.affectedRows);
  });
}
