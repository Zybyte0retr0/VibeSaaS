import type { Database, Queryable } from './database.ts';

const scopes = {
  holder: { role: 'talkbyte_holder', tables: ['privacy_request', 'privacy_request_event'] },
  request: { role: 'talkbyte_request', tables: ['privacy_request', 'privacy_request_event'] },
  controller: { role: 'talkbyte_controller', tables: ['incident', 'incident_event'] },
  integration: { role: 'talkbyte_integration', tables: ['device_permission', 'workspace_ai_policy'] },
  chat: { role: 'talkbyte_chat', tables: ['message', 'channel_reply', 'direct_message', 'mention', 'channel_reaction', 'thread_reaction', 'direct_reaction'] }
} as const;

export function scoped(db: Database, kind: keyof typeof scopes) {
  return Boolean(db.instance && (process.env.TALKBYTE_SCOPED_RLS === '1' ||
    (kind === 'holder' && process.env.TALKBYTE_HOLDER_RLS === '1')));
}

// Só dentro de db.transaction, depois das travas de autorização. O papel dura até o fim da transação.
export async function restrictRows(db: Database, tx: Queryable, kind: keyof typeof scopes, actor: string, workspace?: string | null, sessionHash = '') {
  if (!scoped(db, kind)) return;
  const { role, tables } = scopes[kind];
  await tx.query("SELECT pg_catalog.set_config('role', $1, true)", [role]);
  // No chat, a view de sessão restringe a leitura ao hash do token atual.
  if (kind === 'chat') await tx.exec('SET LOCAL search_path = pg_catalog, talkbyte_rls, public, pg_temp');
  else await tx.exec('SET LOCAL search_path = pg_catalog, public, pg_temp');
  const { rows: [guard] } = await tx.query<{ protected: boolean }>(`
    SELECT current_user = $5 AND bool_and(row_security_active(name::regclass)) AS protected,
      set_config('talkbyte.holder', $1::uuid::text, true),
      set_config('talkbyte.actor', $1::uuid::text, true),
      set_config('talkbyte.space', coalesce($2::uuid::text,''), true),
      set_config('talkbyte.session_hash', $3, true)
    FROM unnest($4::text[]) AS t(name)`, [actor, workspace ?? null, sessionHash, tables, role]);
  if (!guard?.protected) throw new Error('Políticas de isolamento indisponíveis.');
}

export function scopedRead<T>(db: Database, kind: 'controller' | 'chat' | 'holder' | 'integration', actor: string, workspace: string | undefined,
  read: (tx: Queryable) => Promise<T>, sessionHash = ''): Promise<T> {
  if (!scoped(db, kind) || (kind === 'controller' && workspace === undefined)) return read(db);
  if (kind !== 'holder' && kind !== 'integration' && !workspace) throw new Error('Workspace obrigatório para isolamento.');
  return db.transaction(async tx => {
    await restrictRows(db, tx, kind, actor, workspace, sessionHash);
    return read(tx);
  });
}

// Testa a configuração sem ler dados do usuário. Um papel ausente ou com bypass impede a partida.
export async function verifyRowSecurity(db: Database) {
  for (const kind of Object.keys(scopes) as (keyof typeof scopes)[]) {
    if (scoped(db, kind)) {
      await db.transaction(tx => restrictRows(db, tx, kind, '00000000-0000-0000-0000-000000000000'));
    }
  }
}
