import { denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

export const retentionChoices = [7, 30, 90] as const;
const shownMessages = 100;

export type AgentChat = {
  id: string; device_id: string; device_name: string; adapter: string; model: string;
  retention_days: number | null; revoked: boolean; busy: boolean; stored: boolean;
};
export type ChatMessage = { attempt_id: string; role: 'user' | 'assistant'; body: string; created_at: Date };
export type Announced = { device: string; adapter: string; model: string };

// Só o dono do workspace enxerga os próprios chats. Conexões anunciadas agora ganham o chat aqui (idempotente, sem texto).
export async function listChats(db: Queryable, owner: string, workspace: string, announced: Announced[] = []) {
  if (announced.length) {
    await db.query(`
      INSERT INTO agent_chat (owner_id, workspace_id, device_id, adapter, model)
      SELECT w.owner_id, w.id, d.id, a.adapter, a.model
      FROM unnest($3::uuid[], $4::text[], $5::text[]) AS a(device, adapter, model)
      JOIN device d ON d.id = a.device AND d.revoked_at IS NULL
      JOIN workspace w ON w.id = d.workspace_id AND w.id = $2 AND w.owner_id = $1
      ON CONFLICT (owner_id, device_id, adapter, model) DO NOTHING
    `, [owner, workspace, announced.map(item => item.device), announced.map(item => item.adapter), announced.map(item => item.model)]);
  }
  const { rows } = await db.query<AgentChat>(`
    SELECT * FROM (
      SELECT c.id, c.device_id, d.name AS device_name, c.adapter, c.model, c.retention_days, d.revoked_at IS NOT NULL AS revoked,
        EXISTS (SELECT 1 FROM agent_job j WHERE j.device_id = c.device_id AND j.adapter = c.adapter AND j.state IN ('pending', 'running', 'cancelling')
          AND j.expires_at > clock_timestamp()) AS busy,
        EXISTS (SELECT 1 FROM agent_chat_message m WHERE m.chat_id = c.id AND m.expires_at > clock_timestamp()) AS stored
      FROM agent_chat c JOIN device d ON d.id = c.device_id
      JOIN workspace w ON w.id = c.workspace_id AND w.owner_id = c.owner_id
      WHERE c.owner_id = $1 AND c.workspace_id = $2
    ) list WHERE NOT revoked OR stored
    ORDER BY lower(device_name), adapter, model, id LIMIT 100
  `, [owner, workspace]);
  return rows;
}

export async function chatMessages(db: Queryable, owner: string, workspace: string, chat: string) {
  const { rows } = await db.query<ChatMessage>(`
    SELECT attempt_id, role, body, created_at FROM (
      SELECT m.id, m.attempt_id, m.role, m.body, m.created_at FROM agent_chat_message m JOIN agent_chat c ON c.id = m.chat_id
      WHERE c.id::text = $1 AND c.owner_id = $2 AND c.workspace_id = $3 AND c.retention_days IS NOT NULL AND m.expires_at > clock_timestamp()
      ORDER BY m.created_at DESC, m.id DESC LIMIT $4::int
    ) recent ORDER BY created_at, id
  `, [chat, owner, workspace, shownMessages]);
  return rows;
}

// Ligar, mudar o prazo ou desligar. Ordem de travas: sessão → associação (workspace) → chat. Desligar apaga na mesma transação.
// Um prazo menor vale também para o que já está guardado; um prazo maior nunca estende mensagens antigas.
export async function setRetention(db: Database, who: { account: string; workspace: string; tokenHash: string }, chat: string, days: number | null) {
  if (days !== null && !(retentionChoices as readonly number[]).includes(days)) return false;
  return db.transaction(async tx => {
    if (!await lockSession(tx, who.account, who.tokenHash, who.workspace)) return false;
    const { rows: [owned] } = await tx.query<{ revoked: boolean }>(`
      SELECT d.revoked_at IS NOT NULL AS revoked FROM agent_chat c JOIN device d ON d.id = c.device_id
      JOIN workspace w ON w.id = c.workspace_id AND w.owner_id = c.owner_id
      WHERE c.id::text = $1 AND c.owner_id = $2 AND c.workspace_id = $3 FOR SHARE OF w
    `, [chat, who.account, who.workspace]);
    if (!owned || (owned.revoked && days !== null)) return false;
    await tx.query('UPDATE agent_chat SET retention_days = $2::int WHERE id = $1', [chat, days]);
    if (days === null) await tx.query('DELETE FROM agent_chat_message WHERE chat_id = $1', [chat]);
    else await tx.query('UPDATE agent_chat_message SET expires_at = LEAST(expires_at, created_at + make_interval(days => $2::int)) WHERE chat_id = $1', [chat, days]);
    return true;
  }).catch(denyConflict(false));
}

// Dentro da transação que criou a tentativa: liga a tentativa ao chat da conexão (lido da própria linha, para valer com qualquer
// adaptador) e, só com o histórico ligado, grava o envio. O upsert trava a linha do chat contra um "desligar" concorrente.
export async function attachChat(tx: Queryable, job: string, prompt: string) {
  const { rows: [chat] } = await tx.query<{ id: string; retention_days: number | null }>(`
    INSERT INTO agent_chat (owner_id, workspace_id, device_id, adapter, model)
    SELECT owner_id, workspace_id, device_id, adapter, model FROM agent_job WHERE id = $1
    ON CONFLICT (owner_id, device_id, adapter, model) DO UPDATE SET model = EXCLUDED.model
    RETURNING id, retention_days
  `, [job]);
  await tx.query('UPDATE agent_job SET chat_id = $2 WHERE id = $1', [job, chat.id]);
  if (chat.retention_days !== null) {
    await tx.query(`
      INSERT INTO agent_chat_message (chat_id, attempt_id, role, body, expires_at)
      VALUES ($1, $2, 'user', $3, clock_timestamp() + make_interval(days => $4::int))
    `, [chat.id, job, prompt.replaceAll('\0', ''), chat.retention_days]);
  }
  return chat.id;
}

// Na conclusão: só a resposta inteira, uma vez, e só se o envio desta tentativa ainda existe (desligar apaga o envio, então uma resposta
// atrasada é descartada mesmo que o histórico seja religado). Mesmo vencimento do envio.
export async function storeResponse(tx: Queryable, job: string, body: string) {
  const { rows: [chat] } = await tx.query<{ id: string; retention_days: number | null }>(`
    SELECT c.id, c.retention_days FROM agent_job j JOIN agent_chat c ON c.id = j.chat_id
    WHERE j.id = $1 AND j.state = 'completed' AND j.output_bytes = $2::int FOR UPDATE OF c
  `, [job, Buffer.byteLength(body)]);
  const text = body.replaceAll('\0', '');
  if (!chat || chat.retention_days === null || !text) return;
  await tx.query(`
    INSERT INTO agent_chat_message (chat_id, attempt_id, role, body, expires_at)
    SELECT chat_id, attempt_id, 'assistant', $3, expires_at FROM agent_chat_message
    WHERE chat_id = $1 AND attempt_id = $2 AND role = 'user' AND expires_at > clock_timestamp()
    ON CONFLICT (chat_id, attempt_id, role) DO NOTHING
  `, [chat.id, job, text]);
}
