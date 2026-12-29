import type { Database, Queryable } from './database.ts';
import { activeMute, type Mutes } from './mutes.ts';

// Marcas pessoais de uma página de conversa (silenciados, menções nos silenciados e o que está salvo) em uma consulta só,
// porque o orçamento de consultas por tela é medido em tests/desempenho-envio.test.ts. Tudo é da própria conta.
// $1 = conta, $2 = workspace, $3 = ids das mensagens exibidas.
const marks = (saved: 'message_id' | 'direct_id') => `
  SELECT mu.channel_id::text AS channel, mu.conversation_id::text AS conversation, mu.mentions, mu.until_at, NULL::text AS saved,
    CASE WHEN mu.channel_id IS NULL OR mu.mentions THEN 0 ELSE (
      SELECT count(*)::int FROM mention mn
      JOIN workspace_access access ON access.workspace_id = mn.workspace_id AND access.account_id = mn.account_id
      JOIN message m ON m.id = mn.message_id AND m.deleted_at IS NULL
      JOIN account me ON me.id = mn.account_id
      LEFT JOIN channel_read r ON r.channel_id = mn.channel_id AND r.account_id = mn.account_id
      WHERE mn.channel_id = mu.channel_id AND mn.account_id = mu.account_id AND mn.workspace_id = $2
        AND CASE WHEN r.last_id IS NULL THEN m.created_at > GREATEST(me.read_baseline, clock_timestamp() - interval '7 days') ELSE m.id > r.last_id END
    ) END AS total
  FROM account_mute mu WHERE mu.account_id = $1 AND ${activeMute('mu')}
  UNION ALL
  SELECT NULL, NULL, false, NULL, ${saved}::text, 0 FROM saved_message WHERE account_id = $1 AND ${saved} = ANY($3::bigint[])`;
const queries = { channel: marks('message_id'), direct: marks('direct_id') };

export type PageMarks = Mutes & { mentions: Map<string, number> };

export async function pageMarks(
  db: Database | Queryable, workspace: string, account: string, kind: 'channel' | 'direct', messages: { id: string; saved?: boolean }[] = []
): Promise<PageMarks> {
  const { rows } = await db.query<{ channel: string | null; conversation: string | null; mentions: boolean; until_at: Date | null; saved: string | null; total: number }>(
    queries[kind], [account, workspace, messages.map(item => item.id)]);
  const out: PageMarks = { channels: new Map(), directs: new Map(), mentions: new Map() };
  const saved = new Set<string>();
  for (const row of rows) {
    if (row.saved) saved.add(row.saved);
    else if (row.channel) {
      out.channels.set(row.channel, { until: row.until_at, mentions: row.mentions });
      if (Number(row.total)) out.mentions.set(row.channel, Number(row.total));
    } else out.directs.set(row.conversation!, { until: row.until_at, mentions: row.mentions });
  }
  for (const message of messages) message.saved = saved.has(message.id);
  return out;
}
