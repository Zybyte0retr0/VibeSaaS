import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate, maxMessageChangesPerHour, ResourceLimit } from './limits.ts';
import { wakeLive } from './live-wake.ts';
import { extractMentions, recordMentions } from './read-state.ts';
import { restrictRows } from './row-security.ts';

// Editar e apagar a PRÓPRIA mensagem de canal, resposta de thread ou conversa direta.
// Ordem de travas: sessão → taxa (advisory por conta) → associações (FOR SHARE) → sala (canal, mensagem raiz ou conversa, FOR UPDATE)
// → linha da mensagem. A sala é a mesma que serializa o INSERT, então o cursor de alterações (changed_at, id) nunca é pulado.
// Só o autor altera; quem perdeu a escrita no workspace não edita (apagar o próprio texto de uma conversa direta continua possível).
// Apagar remove o texto do banco (sobra um marcador de 1 caractere e deleted_at) e as menções dele.
// Com TALKBYTE_SCOPED_RLS=1 as escritas rodam sob talkbyte_chat (scripts/setup/scoped-rls-fase8.sql): só as próprias mensagens, no workspace atual.

export type ChangeKind = 'channel' | 'thread' | 'direct';
export type Changed = { channel?: string; parent?: string; conversation?: string };
const placeholder = '.';
const writers = ['owner', 'administrator', 'member'];
const guard = 'EXISTS (SELECT 1 FROM session WHERE account_id = $2 AND token_hash = $3 AND expires_at > clock_timestamp())';
// SQL fixo por tipo (sem interpolação): leitura da linha com trava, edição e exclusão.
const statements = {
  channel: {
    current: 'SELECT body FROM message WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND channel_id = $3::uuid FOR UPDATE',
    edit: `UPDATE message SET body = $4, edited_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND ${guard}`,
    remove: `UPDATE message SET body = $4, deleted_at = clock_timestamp(), changed_at = clock_timestamp(), pinned_at = NULL, pinned_by = NULL WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND ${guard}`
  },
  thread: {
    current: 'SELECT body FROM channel_reply WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND parent_id = $3::bigint FOR UPDATE',
    edit: `UPDATE channel_reply SET body = $4, edited_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND ${guard}`,
    remove: `UPDATE channel_reply SET body = $4, deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND ${guard}`
  },
  direct: {
    current: 'SELECT body FROM direct_message WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND conversation_id = $3::uuid FOR UPDATE',
    edit: `UPDATE direct_message SET body = $4, edited_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND ${guard}`,
    remove: `UPDATE direct_message SET body = $4, deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = $1::bigint AND author_id = $2 AND deleted_at IS NULL AND ${guard}`
  }
} as const;
const homes = {
  channel: 'SELECT channel_id::text AS scope FROM message WHERE id = $1::bigint',
  thread: 'SELECT parent_id::text AS scope FROM channel_reply WHERE id = $1::bigint',
  direct: 'SELECT conversation_id::text AS scope FROM direct_message WHERE id = $1::bigint'
} as const;
const directAccess = {
  edit: ['SELECT peer_id FROM direct_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3::uuid',
    'SELECT c.id FROM direct_conversation c JOIN direct_access access ON access.id = c.id WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3::uuid FOR UPDATE OF c'],
  remove: ['SELECT peer_id FROM direct_read_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3::uuid',
    'SELECT c.id FROM direct_conversation c JOIN direct_read_access access ON access.id = c.id WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3::uuid FOR UPDATE OF c']
} as const;

function lockMembers(tx: Queryable, workspace: string, accounts: string[]) {
  return tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = ANY($2::uuid[]) ORDER BY account_id FOR SHARE',
    [workspace, accounts]).catch(accessLockError);
}

// Conta edições e exclusões (edited_at, deleted_at), não changed_at: reações recebidas também movem changed_at e não gastam o teto do autor.
async function enforceChangeLimit(tx: Queryable, account: string) {
  await lockRate(tx, 'message.change', account);
  const { rows: [recent] } = await tx.query<{ total: number }>(`
    SELECT ((SELECT count(*) FROM message WHERE author_id = $1 AND changed_at IS NOT NULL
        AND (edited_at > clock_timestamp() - interval '1 hour' OR deleted_at > clock_timestamp() - interval '1 hour'))
      + (SELECT count(*) FROM channel_reply WHERE author_id = $1 AND changed_at IS NOT NULL
        AND (edited_at > clock_timestamp() - interval '1 hour' OR deleted_at > clock_timestamp() - interval '1 hour'))
      + (SELECT count(*) FROM direct_message WHERE author_id = $1 AND changed_at IS NOT NULL
        AND (edited_at > clock_timestamp() - interval '1 hour' OR deleted_at > clock_timestamp() - interval '1 hour')))::int AS total`, [account]);
  if (Number(recent.total) >= maxMessageChangesPerHour) {
    throw new ResourceLimit(`Limite de ${maxMessageChangesPerHour} edições ou exclusões por hora. Aguarde para tentar de novo.`, 429, 3600);
  }
}

// `body` null apaga. Devolve onde a mensagem mora (para voltar à tela) ou undefined quando não existe, não é sua ou perdeu o acesso.
export async function changeMessage(
  db: Database, workspace: string, account: string, token: string, kind: ChangeKind, id: string, body: string | null
): Promise<Changed | undefined> {
  const tokenHash = hashToken(token);
  const mode = body === null ? 'remove' : 'edit';
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return undefined;
    await enforceChangeLimit(tx, account);
    // Onde a mensagem mora (leitura sem trava; tudo é conferido de novo depois das travas).
    const { rows: [home] } = await tx.query<{ scope: string }>(homes[kind], [id]);
    if (!home) return undefined;
    let changed: Changed;
    let wake: [Parameters<typeof wakeLive>[1], string];
    if (kind === 'direct') {
      const { rows: [access] } = await tx.query<{ peer_id: string }>(directAccess[mode][0], [workspace, account, home.scope]);
      if (!access) return undefined;
      await lockMembers(tx, workspace, [account, access.peer_id]);
      const { rows: [locked] } = await tx.query(directAccess[mode][1], [workspace, account, home.scope]);
      if (!locked) return undefined;
      changed = { conversation: home.scope };
      wake = ['direct', home.scope];
    } else {
      await lockMembers(tx, workspace, [account]);
      // Canal (mensagem raiz) ou mensagem raiz da thread (resposta): a mesma trava que o envio usa.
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
      changed = kind === 'channel' ? { channel: room.channel } : { channel: room.channel, parent: home.scope };
      wake = kind === 'channel' ? ['channel', room.channel] : ['thread', home.scope];
    }
    // RLS opcional (TALKBYTE_SCOPED_RLS=1): leitura da linha, edição, exclusão e menções seguem sob o papel de chat, depois de todas as travas.
    await restrictRows(db, tx, 'chat', account, workspace, tokenHash);
    const { rows: [current] } = await tx.query<{ body: string }>(statements[kind].current, [id, account, home.scope]);
    if (!current) return undefined;
    if (body !== null && body === current.body) return changed;
    const result = await tx.query(statements[kind][mode], [id, account, tokenHash, body ?? placeholder]);
    if (!result.affectedRows) return undefined;
    if (kind === 'channel') {
      // Menções: sai quem não está mais no texto (ou todos, ao apagar). Quem já tinha a menção mantém a data; novas entram agora.
      const names = body === null ? [] : extractMentions(body);
      await tx.query(`DELETE FROM mention WHERE message_id = $1::bigint AND account_id NOT IN
        (SELECT id FROM account WHERE username = ANY($2::text[]))`, [id, names]);
      if (body !== null) await recordMentions(tx, workspace, changed.channel!, id, account, body);
    }
    await wakeLive(tx, wake[0], wake[1]);
    return changed;
  }).catch(denyConflict(undefined));
}
