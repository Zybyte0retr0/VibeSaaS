import { exportPhoto } from './photos.ts';
import { Limiter } from './rate-limit.ts';
import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockEverySession, lockSession } from './access-lock.ts';
import { boxOf, checkFactorOrStepUp } from './two-factor.ts';
import type { Database } from './database.ts';
import { invalidate } from './workspace-events.ts';
import { normalizeUsername } from './identity.ts';
import { loginKey } from './login-limit.ts';
import { purgeImages, readImage } from './feed-images.ts';
import { visibleNotice } from './feed-notices.ts';

// Dados da conta (LGPD): exportação em JSON por páginas e exclusão por anonimização, agendada com 7 dias de carência (ver "Exclusão agendada").
// A linha de `account` NÃO some: é esvaziada (e-mail, nome, usuário, código e senha trocados por valores aleatórios
// inutilizáveis). Assim as mensagens que a pessoa escreveu em canais, threads, conversas diretas e comunidades continuam
// coerentes para os outros participantes, sob o nome "Conta removida", sem nenhuma chave estrangeira solta. Conversas diretas
// também ficam: a outra pessoa continua lendo (visão direct_read_access, migração 1030) sem poder responder. A conversa só é
// apagada quando as duas pontas já foram removidas.

export const removedName = 'Conta removida';

// Janela deslizante simples por chave (processo único, como os demais limites do servidor).
export { Limiter };

// ---- Exportação ---------------------------------------------------------------------------------------------------------

const pageSize = 500;
type Section = { name: string; start: string; sql: string; hide?: string[];
  // Página menor e acréscimo por linha (o arquivo do print, que mora no disco).
  size?: number; extend?: (db: Database, row: Record<string, unknown>) => Promise<Record<string, unknown>> };
// Todas as consultas: $1 = conta, $2 = cursor; devolvem a coluna k (texto) usada só para paginar e nunca exportada.
// Nada de terceiros além do nome público (apelido e usuário) de quem aparece na conversa ou na lista de seguidores.
const nil = '00000000-0000-0000-0000-000000000000';
const sections: Section[] = [
  { name: 'workspaces', start: nil, sql: `
    SELECT a.workspace_id::text AS k, a.workspace_id AS id, w.name, a.role
    FROM workspace_access a JOIN workspace w ON w.id = a.workspace_id
    WHERE a.account_id = $1 AND a.workspace_id > $2::uuid ORDER BY a.workspace_id LIMIT ${pageSize}` },
  { name: 'devices', start: nil, sql: `
    SELECT d.id::text AS k, d.id, d.name, d.workspace_id, d.last_seen_at, d.revoked_at
    FROM device d JOIN workspace w ON w.id = d.workspace_id
    WHERE w.owner_id = $1 AND d.id > $2::uuid ORDER BY d.id LIMIT ${pageSize}` },
  { name: 'sessions', start: '', sql: `
    SELECT token_hash AS k, expires_at, created_at, last_seen_at, device_label FROM session
    WHERE account_id = $1 AND rotated_to IS NULL AND token_hash COLLATE "C" > $2::text ORDER BY token_hash COLLATE "C" LIMIT ${pageSize}` },
  { name: 'security_alerts', start: '0', sql: `
    SELECT id::text AS k, kind, detail, created_at, seen_at, seen_how FROM security_alert
    WHERE account_id = $1 AND id > $2::bigint ORDER BY id LIMIT ${pageSize}` },
  // Chave de recuperação e pedidos em espera (migração 1079): só datas e estado, nunca o hash.
  { name: 'recovery', start: nil, sql: `
    SELECT id::text AS k, kind, created_at, confirmed_at, ready_at, expires_at FROM (
      SELECT id, account_id, 'key' AS kind, created_at, confirmed_at, NULL::timestamptz AS ready_at, NULL::timestamptz AS expires_at FROM account_recovery_key
      UNION ALL
      SELECT id, account_id, CASE kind WHEN 'key' THEN 'key_request' ELSE 'operator_code' END, created_at, NULL, ready_at, expires_at FROM account_recovery_pending) r
    WHERE account_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  // Status, silenciamentos e salvos (migração 1082). Do salvo saem só o identificador e as datas: o texto da mensagem é de quem a escreveu.
  { name: 'status', start: nil, sql: `
    SELECT account_id::text AS k, emoji, body, expires_at, updated_at FROM account_status WHERE account_id = $1 AND account_id > $2::uuid LIMIT ${pageSize}` },
  { name: 'mutes', start: nil, sql: `
    SELECT id::text AS k, channel_id, conversation_id, mentions, until_at, created_at FROM account_mute
    WHERE account_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  { name: 'saved_messages', start: '0', sql: `
    SELECT id::text AS k, message_id::text AS channel_message_id, reply_id::text AS thread_reply_id, direct_id::text AS direct_message_id, created_at, done_at
    FROM saved_message WHERE account_id = $1 AND id > $2::bigint ORDER BY id LIMIT ${pageSize}` },
  { name: 'consent_history', start: '0', sql: `
    SELECT id::text AS k, purpose, version, granted, source, recorded_at FROM consent_record
    WHERE account_id = $1 AND id > $2::bigint ORDER BY id LIMIT ${pageSize}` },
  { name: 'privacy_requests', start: '', sql: `
    SELECT protocol AS k, protocol, kind, scope, status, detail, response, received_at, due_at, responded_at, closed_at FROM privacy_request
    WHERE account_id = $1 AND protocol COLLATE "C" > $2::text ORDER BY protocol COLLATE "C" LIMIT ${pageSize}` },
  { name: 'processing_blocks', start: '0', sql: `
    SELECT id::text AS k, blocked_at, released_at FROM data_block
    WHERE account_id = $1 AND id > $2::bigint ORDER BY id LIMIT ${pageSize}` },
  { name: 'legal_acceptances', start: '0', sql: `
    SELECT a.id::text AS k, d.kind, d.version, a.source, a.accepted_at FROM legal_acceptance a JOIN legal_document d ON d.id = a.document_id
    WHERE a.account_id = $1 AND a.id > $2::bigint ORDER BY a.id LIMIT ${pageSize}` },
  { name: 'channel_messages', start: '0', sql: `
    SELECT m.id::text AS k, m.id::text AS id, c.id AS channel_id, c.name AS channel, w.name AS workspace, m.body, m.created_at
    FROM message m JOIN channel c ON c.id = m.channel_id JOIN workspace w ON w.id = c.workspace_id
    WHERE m.author_id = $1 AND m.deleted_at IS NULL AND m.id > $2::bigint ORDER BY m.id LIMIT ${pageSize}` },
  { name: 'thread_replies', start: '0', sql: `
    SELECT r.id::text AS k, r.id::text AS id, r.parent_id::text AS message_id, c.name AS channel, w.name AS workspace, r.body, r.created_at
    FROM channel_reply r JOIN message p ON p.id = r.parent_id JOIN channel c ON c.id = p.channel_id JOIN workspace w ON w.id = c.workspace_id
    WHERE r.author_id = $1 AND r.deleted_at IS NULL AND r.id > $2::bigint ORDER BY r.id LIMIT ${pageSize}` },
  { name: 'direct_messages', start: '0', sql: `
    SELECT d.id::text AS k, d.id::text AS id, d.conversation_id, o.name AS with_name, w.name AS workspace, d.body, d.created_at
    FROM direct_message d JOIN direct_conversation v ON v.id = d.conversation_id
    JOIN account o ON o.id = CASE WHEN v.first_id = $1 THEN v.second_id ELSE v.first_id END
    JOIN workspace w ON w.id = v.workspace_id
    WHERE d.author_id = $1 AND d.deleted_at IS NULL AND d.id > $2::bigint ORDER BY d.id LIMIT ${pageSize}` },
  { name: 'community_messages', start: '0', sql: `
    SELECT m.id::text AS k, m.id::text AS id, c.name AS community, r.name AS room, m.body, m.created_at, m.removed_at
    FROM community_message m JOIN community c ON c.id = m.community_id
    JOIN community_room r ON r.community_id = m.community_id AND r.id = m.room_id
    WHERE m.author_id = $1 AND m.id > $2::bigint ORDER BY m.id LIMIT ${pageSize}` },
  { name: 'community_replies', start: '0', sql: `
    SELECT r.id::text AS k, r.id::text AS id, c.name AS community, rm.name AS room, r.message_id::text AS message_id, r.body, r.created_at, r.edited_at, r.removed_at
    FROM community_reply r JOIN community c ON c.id = r.community_id
    JOIN community_room rm ON rm.community_id = r.community_id AND rm.id = r.room_id
    WHERE r.author_id = $1 AND r.id > $2::bigint ORDER BY r.id LIMIT ${pageSize}` },
  { name: 'ai_chats', start: nil, sql: `
    SELECT c.id::text AS k, c.id, d.name AS device, c.adapter, c.model, c.retention_days, c.created_at
    FROM agent_chat c JOIN device d ON d.id = c.device_id WHERE c.owner_id = $1 AND c.id > $2::uuid ORDER BY c.id LIMIT ${pageSize}` },
  // Só existe texto quando a pessoa ligou o histórico do chat; vencidas não saem.
  { name: 'ai_chat_messages', start: nil, sql: `
    SELECT m.id::text AS k, m.chat_id, m.attempt_id, m.role, m.body, m.created_at, m.expires_at
    FROM agent_chat_message m JOIN agent_chat c ON c.id = m.chat_id
    WHERE c.owner_id = $1 AND m.expires_at > clock_timestamp() AND m.id > $2::uuid ORDER BY m.id LIMIT ${pageSize}` },
  // A4: avisos de limite (só metadados), preferências e aparelhos inscritos (nunca o endereço de push).
  { name: 'linked_phones', start: nil, sql: `
    SELECT p.id::text AS k, p.label, p.created_at, p.last_used_at,
      (SELECT json_agg(json_build_object('computer', d.name, 'approved_at', l.approved_at) ORDER BY l.created_at)
        FROM device_link l JOIN device d ON d.id = l.device_id WHERE l.phone_id = p.id) AS computers
    FROM device_phone p WHERE p.owner_id = $1 AND p.id > $2::uuid ORDER BY p.id LIMIT ${pageSize}` },
  { name: 'limit_notices', start: nil, sql: `
    SELECT n.id::text AS k, d.name AS device, n.provider, n.model, n.kind, n.window_kind AS window, n.cycle::text AS cycle, n.reset_at, n.created_at, n.read_at
    FROM limit_notice n JOIN device d ON d.id = n.device_id WHERE n.owner_id = $1 AND n.id > $2::uuid ORDER BY n.id LIMIT ${pageSize}` },
  { name: 'limit_meters', start: '', sql: `
    SELECT m.device_id::text || '/' || m.provider || '/' || m.model AS k, d.name AS device, m.provider, m.model, m.state,
      m.window_kind AS window, m.cycle::text AS cycle, m.observed_at, m.reset_at
    FROM limit_meter m JOIN device d ON d.id = m.device_id JOIN workspace w ON w.id = d.workspace_id
    WHERE w.owner_id = $1 AND m.device_id::text || '/' || m.provider || '/' || m.model > $2::text COLLATE "C"
    ORDER BY m.device_id::text || '/' || m.provider || '/' || m.model COLLATE "C" LIMIT ${pageSize}` },
  { name: 'notification_preferences', start: nil, sql: `
    SELECT account_id::text AS k, limit_restored, limit_estimated, feed_comments, feed_reactions, feed_follows, feed_mentions FROM notification_pref WHERE account_id = $1 AND account_id > $2::uuid LIMIT ${pageSize}` },
  // Avisos do Feed recebidos. O nome de quem causou só sai enquanto o aviso ainda é visível na tela (mesma regra da lista).
  { name: 'feed_notifications', start: '0', sql: `
    SELECT n.id::text AS k, n.kind, n.post_id::text AS post_id, n.comment_id::text AS comment_id, n.created_at, n.read_at,
      (SELECT a.name FROM account a WHERE a.id = n.actor_id AND ${visibleNotice}) AS from_name
    FROM feed_notification n WHERE n.account_id = $1 AND n.id > $2::bigint ORDER BY n.id LIMIT ${pageSize}` },
  { name: 'push_devices', start: nil, sql: `
    SELECT id::text AS k, id, label, created_at, last_sent_at FROM push_subscription
    WHERE account_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  { name: 'reserved_usernames', start: '', sql: `
    SELECT visual_key AS k, visual_key AS reserved_name, expires_at FROM username_quarantine
    WHERE account_id = $1 AND visual_key > $2::text COLLATE "C" ORDER BY visual_key LIMIT ${pageSize}` },
  { name: 'posts', start: '0', sql: `
    SELECT id::text AS k, id::text AS id, kind, topic, body, code_language, code, created_at, edited_at, removed_at
    FROM post WHERE author_id = $1 AND id > $2::bigint ORDER BY id LIMIT ${pageSize}` },
  { name: 'comments', start: '0', sql: `
    SELECT id::text AS k, id::text AS id, post_id::text AS post_id, parent_id::text AS parent_id, body, created_at, edited_at, removed_at
    FROM post_comment WHERE author_id = $1 AND id > $2::bigint ORDER BY id LIMIT ${pageSize}` },
  { name: 'likes', start: '0', sql: `
    SELECT post_id::text AS k, post_id::text AS post_id, created_at FROM post_like
    WHERE account_id = $1 AND post_id > $2::bigint ORDER BY post_id LIMIT ${pageSize}` },
  { name: 'post_reactions', start: '', sql: `
    SELECT to_char(post_id, 'FM00000000000000000000') || ':' || code AS k, post_id::text AS post_id, code, created_at
    FROM post_reaction WHERE account_id = $1 AND to_char(post_id, 'FM00000000000000000000') || ':' || code > $2::text COLLATE "C"
    ORDER BY post_id, code COLLATE "C" LIMIT ${pageSize}` },
  { name: 'post_images', start: '0', size: 10, extend: async (db, row) => ({ ...row, base64: (await readImage(db, String(row.id)))?.toString('base64') ?? null }), sql: `
    SELECT i.post_id::text AS k, i.post_id::text AS post_id, i.id::text AS id, i.mime, i.bytes, i.width, i.height, i.created_at
    FROM post_image i JOIN post p ON p.id = i.post_id WHERE p.author_id = $1 AND i.post_id > $2::bigint ORDER BY i.post_id LIMIT 10` },
  { name: 'saved_posts', start: '0', sql: `
    SELECT post_id::text AS k, post_id::text AS post_id, created_at FROM post_save
    WHERE account_id = $1 AND post_id > $2::bigint ORDER BY post_id LIMIT ${pageSize}` },
  { name: 'channel_reactions', start: '', sql: `
    SELECT to_char(message_id, 'FM00000000000000000000') || ':' || code AS k, message_id::text AS message_id, code, created_at
    FROM channel_reaction WHERE account_id = $1 AND to_char(message_id, 'FM00000000000000000000') || ':' || code > $2::text COLLATE "C"
    ORDER BY message_id, code COLLATE "C" LIMIT ${pageSize}` },
  { name: 'thread_reactions', start: '', sql: `
    SELECT to_char(reply_id, 'FM00000000000000000000') || ':' || code AS k, reply_id::text AS reply_id, code, created_at
    FROM thread_reaction WHERE account_id = $1 AND to_char(reply_id, 'FM00000000000000000000') || ':' || code > $2::text COLLATE "C"
    ORDER BY reply_id, code COLLATE "C" LIMIT ${pageSize}` },
  { name: 'direct_reactions', start: '', sql: `
    SELECT to_char(message_id, 'FM00000000000000000000') || ':' || code AS k, message_id::text AS message_id, code, created_at
    FROM direct_reaction WHERE account_id = $1 AND to_char(message_id, 'FM00000000000000000000') || ':' || code > $2::text COLLATE "C"
    ORDER BY message_id, code COLLATE "C" LIMIT ${pageSize}` },
  { name: 'community_reactions', start: '', sql: `
    SELECT to_char(x.message_id, 'FM00000000000000000000') || ':' || x.code AS k, c.name AS community, x.message_id::text AS message_id, x.code, x.created_at
    FROM community_reaction x JOIN community c ON c.id = x.community_id
    WHERE x.account_id = $1 AND to_char(x.message_id, 'FM00000000000000000000') || ':' || x.code > $2::text COLLATE "C"
    ORDER BY x.message_id, x.code COLLATE "C" LIMIT ${pageSize}` },
  { name: 'community_reply_reactions', start: '', sql: `
    SELECT to_char(x.reply_id, 'FM00000000000000000000') || ':' || x.code AS k, c.name AS community, x.reply_id::text AS reply_id, x.code, x.created_at
    FROM community_reply_reaction x JOIN community c ON c.id = x.community_id
    WHERE x.account_id = $1 AND to_char(x.reply_id, 'FM00000000000000000000') || ':' || x.code > $2::text COLLATE "C"
    ORDER BY x.reply_id, x.code COLLATE "C" LIMIT ${pageSize}` },
  { name: 'following', start: nil, sql: `
    SELECT f.followed_id::text AS k, a.username, a.name, f.created_at FROM account_follow f JOIN account a ON a.id = f.followed_id
    WHERE f.follower_id = $1 AND f.followed_id > $2::uuid ORDER BY f.followed_id LIMIT ${pageSize}` },
  { name: 'followers', start: nil, sql: `
    SELECT f.follower_id::text AS k, a.username, a.name, f.created_at FROM account_follow f JOIN account a ON a.id = f.follower_id
    WHERE f.followed_id = $1 AND f.follower_id > $2::uuid ORDER BY f.follower_id LIMIT ${pageSize}` },
  { name: 'blocked', start: nil, sql: `
    SELECT b.blocked_id::text AS k, a.username, a.name, b.created_at FROM account_block b JOIN account a ON a.id = b.blocked_id
    WHERE b.blocker_id = $1 AND b.blocked_id > $2::uuid ORDER BY b.blocked_id LIMIT ${pageSize}` },
  { name: 'communities', start: nil, sql: `
    SELECT m.community_id::text AS k, c.id, c.name, m.state, m.role, (c.owner_id = m.account_id) AS owner, m.joined_at
    FROM community_member m JOIN community c ON c.id = m.community_id
    WHERE m.account_id = $1 AND m.community_id > $2::uuid ORDER BY m.community_id LIMIT ${pageSize}` },
  { name: 'skills', start: nil, sql: `
    SELECT id::text AS k, id, slug, description, license, targets, visibility, latest_version, created_at, removed_at
    FROM skill WHERE owner_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  { name: 'trusted_devices', start: nil, sql: `
    SELECT id::text AS k, id, label, created_at, last_used_at, expires_at FROM account_trusted_device
    WHERE account_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  // Passkeys: só metadados (rótulo, datas, se sincroniza). Nunca o identificador da credencial nem a chave pública.
  { name: 'passkeys', start: nil, sql: `
    SELECT id::text AS k, id, label, created_at, last_used_at, backed_up FROM account_passkey
    WHERE account_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  { name: 'feed_sources', start: nil, sql: `
    SELECT id::text AS k, id, name, category FROM feed_source WHERE account_id = $1 AND id > $2::uuid ORDER BY id LIMIT ${pageSize}` },
  { name: 'feed_favorites', start: '', sql: `
    SELECT url AS k, url, title, imported_at FROM feed_entry
    WHERE account_id = $1 AND favorite AND url COLLATE "C" > $2::text ORDER BY url COLLATE "C" LIMIT ${pageSize}` }
];
export const exportSections = sections.map(section => section.name);

// LGPD-039: portabilidade (art. 18, V) cobre só o que a pessoa forneceu ou produziu. Registros de segurança, de consentimento, de
// solicitações, de moderação e as listas feitas por terceiros (seguidores, participação em workspaces) saem do modo "portability".
export const portableSections: readonly string[] = ['status', 'mutes', 'saved_messages', 'channel_messages', 'thread_replies', 'direct_messages', 'community_messages', 'community_replies', 'ai_chat_messages', 'posts',
  'comments', 'likes', 'post_reactions', 'post_images', 'saved_posts', 'following', 'blocked', 'skills', 'feed_sources', 'feed_favorites'];
export const exportLabels: Record<string, string> = {
  workspaces: 'Workspaces de que participo', devices: 'Dispositivos do Bridge', sessions: 'Sessões', security_alerts: 'Alertas de segurança', recovery: 'Recuperação de conta (datas e estado)',
  consent_history: 'Histórico de consentimentos', privacy_requests: 'Solicitações de privacidade', processing_blocks: 'Bloqueios de tratamento',
  legal_acceptances: 'Aceites de documentos', channel_messages: 'Mensagens de canais', thread_replies: 'Respostas em threads',
  direct_messages: 'Mensagens diretas que escrevi', community_messages: 'Mensagens em comunidades', community_replies: 'Respostas em fios de comunidades', posts: 'Publicações', comments: 'Comentários', post_reactions: 'Reações em publicações', channel_reactions: 'Reações em canais', thread_reactions: 'Reações em respostas de threads',
  direct_reactions: 'Reações em mensagens diretas', community_reactions: 'Reações em comunidades', community_reply_reactions: 'Reações em fios de comunidades', post_images: 'Prints anexados (com o arquivo)',
  likes: 'Curtidas', saved_posts: 'Publicações salvas', following: 'Quem eu sigo', followers: 'Quem me segue', blocked: 'Pessoas bloqueadas',
  communities: 'Comunidades', ai_chats: 'Chats de IA', ai_chat_messages: 'Mensagens de chats de IA com histórico ligado', limit_notices: 'Avisos de limite', linked_phones: 'Aparelhos ligados (celular)', limit_meters: 'Últimos estados de cota informados', notification_preferences: 'Preferências de notificação', feed_notifications: 'Avisos do Feed', push_devices: 'Aparelhos com notificação push', skills: 'Skills', trusted_devices: 'Dispositivos lembrados', passkeys: 'Passkeys (só metadados)',
  feed_sources: 'Fontes do Feed', feed_favorites: 'Favoritos do Feed', reserved_usernames: 'Nomes de usuário antigos reservados',
  status: 'Meu status', mutes: 'Canais e conversas silenciados', saved_messages: 'Mensagens salvas para depois'
};
export type ExportMode = 'access' | 'portability';
export type ExportOptions = { mode?: ExportMode; only?: readonly string[] };
// Normaliza o pedido: modo desconhecido vira acesso completo; seções inválidas são ignoradas; lista vazia significa tudo.
export function exportPlan(options: ExportOptions = {}) {
  const mode: ExportMode = options.mode === 'portability' ? 'portability' : 'access';
  const wanted = new Set((options.only ?? []).filter(name => exportSections.includes(name)));
  const names = exportSections.filter(name => (!wanted.size || wanted.has(name)) && (mode === 'access' || portableSections.includes(name)));
  return { mode, names, omitted: exportSections.filter(name => !names.includes(name)) };
}

// Gera o JSON aos pedaços (nunca monta o arquivo inteiro na memória). O chamador aplica contrapressão.
export async function* exportChunks(db: Database, account: string, options: ExportOptions = {}): AsyncGenerator<string> {
  const plan = exportPlan(options);
  const { rows: [profile] } = await db.query(`
    SELECT id, email, name, username, public_code, discoverable, feed_people, theme, home_page, registered_at, preferred_workspace
    FROM account WHERE id = $1`, [account]);
  const { rows: [dev] } = await db.query(
    'SELECT headline, bio, languages, updated_at FROM dev_profile WHERE account_id = $1', [account]);
  const { rows: notices } = await db.query(`SELECT decision, reason, suspended_until, headline_before, bio_before, created_at, appeal_state, appeal_text, appealed_at, appeal_decided_at
    FROM profile_notice WHERE target_id = $1 ORDER BY created_at, id LIMIT 100`, [account]);
  const photo = await exportPhoto(db, account);
  yield '{"format":"talkbyte-export-1","generated_at":' + JSON.stringify(new Date().toISOString()) +
    ',"scope":' + JSON.stringify('Somente dados desta conta. Fora do arquivo: senha e hashes, tokens e chaves (inclusive os dos dispositivos lembrados), credenciais de dispositivos, ' +
      'prompts e respostas de IA (voláteis; só entram os dos chats em que você ligou o histórico) e dados de outras pessoas além do nome público.') +
    ',"mode":' + JSON.stringify(plan.mode) + ',"sections_included":' + JSON.stringify(plan.names) + ',"sections_omitted":' + JSON.stringify(plan.omitted) +
    ',"account":' + JSON.stringify(profile ?? null) + ',"dev_profile":' + JSON.stringify(dev ?? null) + ',"photo":' + JSON.stringify(photo) +
    (plan.mode === 'access' ? ',"profile_notices":' + JSON.stringify(notices) : '');
  for (const section of sections) {
    if (!plan.names.includes(section.name)) continue;
    yield `,${JSON.stringify(section.name)}:[`;
    let cursor = section.start;
    let first = true;
    for (;;) {
      const { rows } = await db.query<Record<string, unknown> & { k: string }>(section.sql, [account, cursor]);
      if (!rows.length) break;
      for (const row of rows) {
        const { k, ...visible } = row;
        void k;
        yield (first ? (first = false, '') : ',') + JSON.stringify(section.extend ? await section.extend(db, visible) : visible);
      }
      cursor = rows[rows.length - 1].k;
      if (rows.length < (section.size ?? pageSize)) break;
    }
    yield ']';
  }
  yield '}';
}

// ---- Exclusão agendada --------------------------------------------------------------------------------------------------
// Pedir a exclusão NÃO apaga nada: grava deletion_requested_at e deletion_due_at (carência de 7 dias). Nesse prazo a conta funciona
// normalmente, todas as sessões mostram o aviso e a senha basta para cancelar. A varredura (deletion-sweep.ts) executa as vencidas
// com eraseDueAccount, que mantém as regras da exclusão por anonimização descritas no topo deste arquivo.

export const deletionGraceDays = 7;
const lockSecurity = "SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.delete'), hashtext($1))";

export type RequestResult =
  | { ok: true; due: Date }
  | { ok: false; reason: 'session' | 'username' | 'code' | 'limited' };

export function requestDeletion(db: Database, account: string, token: string, username: string, code: string, nowMs = Date.now()): Promise<RequestResult> {
  const box = boxOf(db);
  const typed = normalizeUsername(username);
  return db.transaction(async (tx): Promise<RequestResult> => {
    if (!await lockSession(tx, account, hashToken(token))) return { ok: false, reason: 'session' };
    await tx.query(lockSecurity, [account]);
    const { rows: [current] } = await tx.query<{ username: string; removed: boolean; due: Date | null }>(
      'SELECT username, removed_at IS NOT NULL AS removed, deletion_due_at AS due FROM account WHERE id = $1 FOR UPDATE', [account]);
    if (!current || current.removed) return { ok: false, reason: 'session' };
    if (!typed || typed !== current.username) return { ok: false, reason: 'username' };
    if (current.due) return { ok: true, due: current.due };
    // Com 2FA ativa, o código (TOTP ou de recuperação) é obrigatório; sem 2FA o pedido segue (a tela recomenda ativá-la).
    const factor = await checkFactorOrStepUp(box, tx, account, hashToken(token), code, 'deletion', nowMs);
    if (factor === 'bad') return { ok: false, reason: 'code' };
    if (factor === 'limited') return { ok: false, reason: 'limited' };
    const { rows: [row] } = await tx.query<{ due: Date }>(`UPDATE account SET deletion_requested_at = clock_timestamp(),
      deletion_due_at = clock_timestamp() + make_interval(days => $2::int), deletion_retry_at = NULL,
      deletion_block_kind = NULL, deletion_block_name = NULL WHERE id = $1 RETURNING deletion_due_at AS due`, [account, deletionGraceDays]);
    return { ok: true, due: row.due };
  }).catch(denyConflict<RequestResult>({ ok: false, reason: 'session' }));
}

// O chamador já conferiu a senha. Cancelar nunca exige 2FA: o dono legítimo sempre consegue.
export function cancelDeletion(db: Database, account: string, token: string): Promise<boolean> {
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await tx.query(lockSecurity, [account]);
    await tx.query('SELECT id FROM account WHERE id = $1 FOR UPDATE', [account]);
    await tx.query(`UPDATE account SET deletion_requested_at = NULL, deletion_due_at = NULL, deletion_retry_at = NULL,
      deletion_block_kind = NULL, deletion_block_name = NULL WHERE id = $1 AND removed_at IS NULL`, [account]);
    return true;
  }).catch(denyConflict(false));
}

export type EraseResult =
  | { ok: true }
  | { ok: false; reason: 'skip' | 'busy' }
  | { ok: false; reason: 'workspace' | 'community'; name: string };

// Executa a exclusão vencida de uma conta. Reconfere sob trava que o pedido segue vigente e vencido (um cancelamento que chegou
// antes vence a corrida). Dono de workspace ou comunidade com outras pessoas: não exclui, mantém agendada e grava o motivo.
// `force` é só da reaplicação após restauração (lifecycle.ts): a exclusão já foi decidida e executada antes do backup ser restaurado, então
// não espera o prazo nem recua por haver outras pessoas no workspace ou na comunidade (as linhas voltaram com o backup).
export function eraseDueAccount(db: Database, account: string, sweepLock = false, force = false): Promise<EraseResult> {
  return db.transaction(async (tx): Promise<EraseResult> => {
    if (sweepLock) {
      const { rows: [lock] } = await tx.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext('talkbyte.account.sweep'), 1) AS locked");
      if (!lock?.locked) return { ok: false, reason: 'busy' };
    }
    // 1. Sessões: trava todas (ordem fixa). Envios em curso já seguram a sua; os seguintes não a encontram.
    const sessions = await lockEverySession(tx, account);
    // 2. Taxa: uma exclusão por conta de cada vez. 3. A conta, relida sob trava.
    await tx.query(lockSecurity, [account]);
    const { rows: [current] } = await tx.query<{ due: boolean }>(`
      SELECT (deletion_due_at <= clock_timestamp() OR $2::boolean) AS due FROM account WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [account, force]);
    if (!current?.due) return { ok: false, reason: 'skip' };
    const blocked = async (kind: 'workspace' | 'community', name: string): Promise<EraseResult> => {
      await tx.query(`UPDATE account SET deletion_block_kind = $2, deletion_block_name = $3,
        deletion_retry_at = clock_timestamp() + interval '1 hour' WHERE id = $1`, [account, kind, name]);
      return { ok: false, reason: kind, name };
    };
    // 4. Associações: workspaces próprios (organização, por id) e depois comunidades próprias e participações.
    await tx.query(`SELECT o.workspace_id FROM organization o JOIN workspace w ON w.id = o.workspace_id
      WHERE w.owner_id = $1 ORDER BY o.workspace_id FOR UPDATE OF o`, [account]).catch(accessLockError);
    const { rows: [shared] } = await tx.query<{ name: string }>(`
      SELECT w.name FROM workspace w WHERE w.owner_id = $1
        AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = w.id AND m.account_id <> $1) ORDER BY w.name LIMIT 1`, [account]);
    if (shared && !force) return await blocked('workspace', shared.name);
    await tx.query('SELECT id FROM community WHERE owner_id = $1 ORDER BY id FOR UPDATE', [account]).catch(accessLockError);
    const { rows: [busy] } = await tx.query<{ name: string }>(`
      SELECT c.name FROM community c WHERE c.owner_id = $1 AND (
        EXISTS (SELECT 1 FROM community_member m WHERE m.community_id = c.id AND m.account_id <> $1 AND m.state IN ('active','pending'))
        OR EXISTS (SELECT 1 FROM community_message x WHERE x.community_id = c.id AND x.author_id <> $1)
        OR EXISTS (SELECT 1 FROM community_reply y WHERE y.community_id = c.id AND y.author_id <> $1))
      ORDER BY c.name LIMIT 1`, [account]);
    if (busy && !force) return await blocked('community', busy.name);
    const { rows: joined } = await tx.query<{ access_version: string }>(
      'SELECT access_version FROM community_member WHERE account_id = $1 ORDER BY community_id FOR UPDATE', [account]).catch(accessLockError);
    await tx.query('SELECT workspace_id FROM membership WHERE account_id = $1 ORDER BY workspace_id FOR UPDATE', [account]).catch(accessLockError);

    // Privacidade: preferências e aceites saem; solicitações ficam só como registro (tipo, datas, situação), sem texto nem contato.
    await tx.query("SELECT set_config('talkbyte.erasing', 'on', true)");
    await tx.query('DELETE FROM consent_record WHERE account_id = $1', [account]);
    await tx.query('DELETE FROM legal_acceptance WHERE account_id = $1', [account]);
    await tx.query(`UPDATE privacy_request SET detail = NULL, contact = NULL, response = NULL, workspace_id = NULL,
      status = CASE WHEN closed_at IS NULL THEN 'withdrawn' ELSE status END, closed_at = COALESCE(closed_at, clock_timestamp())
      WHERE account_id = $1`, [account]);

    // Acesso: derruba streams e sessões (mesmo aviso do logout e da remoção de membro).
    for (const item of sessions) await invalidate(tx, item.scope_version);
    for (const item of joined) await invalidate(tx, item.access_version);
    await tx.query("DELETE FROM membership WHERE account_id = $1 RETURNING pg_notify('talkbyte_access', access_version::text)", [account]);
    await tx.query('DELETE FROM session WHERE account_id = $1', [account]);
    await tx.query("UPDATE invitation SET revoked_at = clock_timestamp() WHERE creator_id = $1 AND used_at IS NULL AND revoked_at IS NULL", [account]);

    // Tudo que é só da conta: workspaces próprios (cascata: canais, dispositivos Bridge, concessões, jobs), comunidades próprias,
    // skills, Feed pessoal, perfil de dev, seguidores, bloqueios, curtidas, salvos, leituras e menções recebidas.
    await tx.query('DELETE FROM workspace WHERE owner_id = $1', [account]);
    await tx.query('DELETE FROM community WHERE owner_id = $1', [account]);
    await tx.query('DELETE FROM agent_job WHERE owner_id = $1', [account]);
    await tx.query('DELETE FROM agent_chat WHERE owner_id = $1', [account]);
    // Conversa direta: fica legível para a outra pessoa (direct_read_access), sem resposta. Só some quando as duas pontas foram removidas.
    await tx.query(`DELETE FROM direct_conversation c WHERE (c.first_id = $1 OR c.second_id = $1) AND EXISTS (
      SELECT 1 FROM account o WHERE o.id = CASE WHEN c.first_id = $1 THEN c.second_id ELSE c.first_id END AND o.removed_at IS NOT NULL)`, [account]);
    for (const sql of [
      'DELETE FROM skill WHERE owner_id = $1', 'DELETE FROM skill_report WHERE reporter_id = $1',
      'DELETE FROM post_report WHERE reporter_id = $1', 'DELETE FROM profile_report WHERE reporter_id = $1 OR target_id = $1', 'DELETE FROM profile_notice WHERE target_id = $1', 'DELETE FROM community_report WHERE reporter_id = $1',
      'DELETE FROM post_like WHERE account_id = $1', 'DELETE FROM post_reaction WHERE account_id = $1', 'DELETE FROM post_save WHERE account_id = $1',
      // O texto fica na sala dos outros, mas a chave de envio (com o resumo dele) não serve mais a uma conta sem sessão.
      'UPDATE message SET send_key = NULL WHERE author_id = $1 AND send_key IS NOT NULL', 'UPDATE channel_reply SET send_key = NULL WHERE author_id = $1 AND send_key IS NOT NULL',
      'UPDATE direct_message SET send_key = NULL WHERE author_id = $1 AND send_key IS NOT NULL',
      'UPDATE message SET pinned_by = NULL WHERE pinned_by = $1', 'UPDATE community_message SET pinned_by = NULL WHERE pinned_by = $1',
      'DELETE FROM channel_reaction WHERE account_id = $1', 'DELETE FROM thread_reaction WHERE account_id = $1', 'DELETE FROM direct_reaction WHERE account_id = $1',
      'DELETE FROM community_reaction WHERE account_id = $1', 'DELETE FROM community_reply_reaction WHERE account_id = $1',
      'DELETE FROM account_follow WHERE follower_id = $1 OR followed_id = $1',
      'DELETE FROM feed_notification WHERE account_id = $1 OR actor_id = $1',
      'DELETE FROM account_block WHERE blocker_id = $1 OR blocked_id = $1',
      'DELETE FROM dev_profile WHERE account_id = $1', 'DELETE FROM account_photo WHERE account_id = $1', 'DELETE FROM dashboard_visit WHERE account_id = $1',
      'DELETE FROM channel_read WHERE account_id = $1', 'DELETE FROM direct_read WHERE account_id = $1',
      'DELETE FROM mention WHERE account_id = $1', 'DELETE FROM account_totp WHERE account_id = $1',
      'DELETE FROM account_recovery_code WHERE account_id = $1', 'DELETE FROM account_code_miss WHERE account_id = $1',
      'DELETE FROM account_trusted_device WHERE account_id = $1', 'DELETE FROM account_login_challenge WHERE account_id = $1',
      'DELETE FROM account_passkey WHERE account_id = $1', 'DELETE FROM account_passkey_challenge WHERE account_id = $1',
      'DELETE FROM account_recovery_key WHERE account_id = $1', 'DELETE FROM account_recovery_pending WHERE account_id = $1',
      'DELETE FROM security_alert WHERE account_id = $1', 'DELETE FROM account_seen_device WHERE account_id = $1', 'DELETE FROM account_stepup_grant WHERE account_id = $1',
      'DELETE FROM limit_notice WHERE owner_id = $1', 'DELETE FROM device_phone WHERE owner_id = $1', 'DELETE FROM device_link_code WHERE owner_id = $1', 'DELETE FROM notification_pref WHERE account_id = $1', 'DELETE FROM push_subscription WHERE account_id = $1',
      'DELETE FROM feed_entry WHERE account_id = $1', 'DELETE FROM feed_import WHERE account_id = $1',
      'DELETE FROM feed_source WHERE account_id = $1', 'DELETE FROM data_block WHERE account_id = $1',
      'DELETE FROM account_status WHERE account_id = $1', 'DELETE FROM account_mute WHERE account_id = $1', 'DELETE FROM saved_message WHERE account_id = $1'
    ]) await tx.query(sql, [account]);
    // Publicações e comentários: o texto some, a estrutura da discussão fica (mesma forma da remoção por moderação).
    await tx.query(`UPDATE post SET body = NULL, code = NULL, code_language = NULL, removed_at = clock_timestamp()
      WHERE author_id = $1 AND removed_at IS NULL`, [account]);
    await tx.query('UPDATE post_comment SET body = NULL, removed_at = clock_timestamp() WHERE author_id = $1 AND removed_at IS NULL', [account]);
    // Comunidades de outros: sai; a linha só fica (como "left") se houver mensagens que dependem dela.
    await tx.query(`UPDATE community_member SET state = 'left', role = 'member', muted_until = NULL, expelled_at = NULL,
      access_version = gen_random_uuid() WHERE account_id = $1`, [account]);
    await tx.query(`DELETE FROM community_member m WHERE m.account_id = $1 AND NOT EXISTS
      (SELECT 1 FROM community_message x WHERE x.community_id = m.community_id AND x.author_id = m.account_id)
      AND NOT EXISTS (SELECT 1 FROM community_reply y WHERE y.community_id = m.community_id AND y.author_id = m.account_id)`, [account]);

    // Contador de senhas erradas do e-mail que a conta tinha (login-limit.ts): some junto.
    const { rows: [mail] } = await tx.query<{ email: string }>('SELECT email FROM account WHERE id = $1', [account]);
    if (mail) await tx.query('DELETE FROM login_miss WHERE key_hash = $1', [loginKey(mail.email)]);

    // Anonimização da conta: o nome de usuário fica livre na hora (sem quarentena; ver PROJECT_STATE).
    const unusable = `${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;
    await tx.query(`UPDATE account SET email = 'removida-' || gen_random_uuid() || '@talkbyte.invalid', name = $2, password = $3,
      username = 'removida-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12), public_code = talkbyte_public_code(),
      discoverable = false, feed_people = false, processing_blocked_at = NULL, removed_at = clock_timestamp(), preferred_workspace = NULL, theme = 'classic', home_page = 'workspace',
      deletion_requested_at = NULL, deletion_due_at = NULL, deletion_retry_at = NULL, deletion_block_kind = NULL, deletion_block_name = NULL WHERE id = $1`,
    [account, removedName, unusable]);
    return { ok: true };
  }).catch(denyConflict<EraseResult>({ ok: false, reason: 'skip' })).then(async result => {
    // Só depois do commit: os prints das publicações apagadas saem do disco (o que falhar, a retenção repete).
    if (result.ok) await purgeImages(db);
    return result;
  });
}
