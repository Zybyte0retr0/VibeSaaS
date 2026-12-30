import type { Database, Queryable } from './database.ts';
import { communityNews, type CommunityNews } from './communities.ts';
import { trendingPosts, type TrendingPost } from './posts.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { hashToken } from './auth.ts';
import { activeMute } from './mutes.ts';

// Dashboard inicial. Cada bloco vem de uma consulta própria: comunidades e Feed não leem tabelas de workspace
// e o workspace não lê tabelas de comunidades. O painel só junta os resultados.

const visitMinutes = 30;
const firstWindowDays = 7;
const maxWindowDays = 30;

export type Unread = { id: string; name: string; unread: number; latest: string; peer_id?: string };
export type MentionItem = { id: string; channel_id: string; channel: string; author: string; excerpt: string; created_at: Date; older?: boolean };
export type WorkspaceNews = { channels: Unread[]; directs: Unread[]; mentions: MentionItem[] };
export type Dashboard = {
  since: Date;
  workspace?: WorkspaceNews;
  communities: CommunityNews[];
  trending: TrendingPost[];
};

// Uma visita começa quando passam 30 minutos sem abrir o painel. `since` é o início da visita anterior ao
// período atual: recarregar a página não esvazia as listas. Primeira visita: últimos 7 dias. Teto: 30 dias.
export async function touchVisit(db: Database, account: string, token: string) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return undefined;
    await tx.query('SELECT id FROM account WHERE id=$1 FOR UPDATE', [account]).catch(accessLockError);
    const { rows: [row] } = await tx.query<{ since: Date }>(`
      INSERT INTO dashboard_visit (account_id, last_visit, since)
      SELECT $1, clock_timestamp(), clock_timestamp() - make_interval(days => $3::int)
      WHERE EXISTS (SELECT 1 FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at > clock_timestamp())
      ON CONFLICT (account_id) DO UPDATE SET
        since = CASE WHEN clock_timestamp() - dashboard_visit.last_visit > make_interval(mins => $4::int)
          THEN dashboard_visit.last_visit ELSE dashboard_visit.since END,
        last_visit = clock_timestamp()
      RETURNING GREATEST(since, clock_timestamp() - make_interval(days => $5::int)) AS since
    `, [account, tokenHash, firstWindowDays, visitMinutes, maxWindowDays]);
    return row?.since;
  }).catch(denyConflict(undefined));
}

// A contagem para em unreadCap (a tela mostra "99+"): cada sala lê no máximo essa quantidade, da mais nova para trás, seja qual for o volume.
export const unreadCap = 100;

// Sem cursor de leitura, só conta o que é posterior ao marco de instalação (e dos últimos 7 dias). O corte por data vem depois do LIMIT
// (datas crescem com o id), para uma sala antiga nunca lida não ser varrida inteira. ANY(ARRAY[…]) com a ordem do índice força o índice da sala.
const latestUnread = (table: 'message' | 'direct_message', scope: 'channel_id' | 'conversation_id', target: string) => `
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE recent.fresh)::int AS unread, max(recent.id) FILTER (WHERE recent.fresh) AS latest FROM (
      SELECT m.id, r.last_id IS NOT NULL OR m.created_at > GREATEST(me.read_baseline, clock_timestamp() - interval '7 days') AS fresh
      FROM ${table} m
      WHERE m.${scope} = ANY(ARRAY[${target}]) AND m.id > COALESCE(r.last_id, 0) AND m.author_id <> $2 AND m.deleted_at IS NULL
      ORDER BY m.${scope}, m.id DESC LIMIT ${unreadCap}) recent) n`;

const unreadMention = `CASE WHEN r.last_id IS NULL
  THEN m.created_at > GREATEST(me.read_baseline, clock_timestamp() - interval '7 days') ELSE m.id > r.last_id END`;

export async function workspaceNews(db: Queryable, workspace: string, account: string): Promise<WorkspaceNews> {
  const { rows: channels } = await db.query<Unread>(`
    SELECT c.id, c.name, CASE WHEN mu.id IS NULL THEN n.unread ELSE ment.total END AS unread, n.latest::text AS latest
    FROM channel c
    JOIN workspace_access access ON access.workspace_id = c.workspace_id AND access.account_id = $2
    JOIN account me ON me.id = $2
    LEFT JOIN channel_read r ON r.channel_id = c.id AND r.account_id = $2
    ${latestUnread('message', 'channel_id', 'c.id')}
    LEFT JOIN account_mute mu ON mu.account_id = $2 AND mu.channel_id = c.id AND ${activeMute('mu')}
    -- Silenciado: só as menções não lidas contam, e nem elas quando a pessoa silenciou também as menções.
    LEFT JOIN LATERAL (SELECT count(*)::int AS total FROM mention mn JOIN message m ON m.id = mn.message_id AND m.deleted_at IS NULL
      WHERE mu.id IS NOT NULL AND NOT mu.mentions AND mn.account_id = $2 AND mn.channel_id = c.id AND ${unreadMention}) ment ON true
    WHERE c.workspace_id = $1 AND n.unread > 0 AND (mu.id IS NULL OR ment.total > 0)
    ORDER BY n.latest DESC LIMIT 30`, [workspace, account]);
  const { rows: directs } = await db.query<Unread>(`
    SELECT access.id, peer.id AS peer_id, peer.name, n.unread, n.latest::text AS latest
    FROM direct_read_access access
    JOIN account peer ON peer.id = access.peer_id
    JOIN account me ON me.id = access.account_id
    LEFT JOIN direct_read r ON r.conversation_id = access.id AND r.account_id = access.account_id
    ${latestUnread('direct_message', 'conversation_id', 'access.id')}
    WHERE access.workspace_id = $1 AND access.account_id = $2 AND n.unread > 0
      AND NOT EXISTS (SELECT 1 FROM account_mute mu WHERE mu.account_id = $2 AND mu.conversation_id = access.id AND ${activeMute('mu')})
    ORDER BY n.latest DESC LIMIT 30`, [workspace, account]);
  const { rows: mentions } = await db.query<MentionItem>(`
    SELECT mn.message_id::text AS id, c.id AS channel_id, c.name AS channel, author.name AS author,
      left(m.body, 200) AS excerpt, m.created_at,
      -- Fora das 100 que o canal mostra: o link abre a página em que a mensagem está.
      (SELECT count(*) FROM (SELECT 1 FROM message n WHERE n.channel_id = c.id AND n.id > m.id LIMIT 100) later) >= 100 AS older
    FROM mention mn
    JOIN workspace_access access ON access.workspace_id = mn.workspace_id AND access.account_id = mn.account_id
    JOIN channel c ON c.id = mn.channel_id AND c.workspace_id = mn.workspace_id
    JOIN message m ON m.id = mn.message_id
    JOIN account author ON author.id = mn.author_id
    JOIN account me ON me.id = mn.account_id
    LEFT JOIN channel_read r ON r.channel_id = c.id AND r.account_id = mn.account_id
    WHERE mn.account_id = $2 AND mn.workspace_id = $1 AND ${unreadMention}
      AND NOT EXISTS (SELECT 1 FROM account_mute mu WHERE mu.account_id = $2 AND mu.channel_id = c.id AND mu.mentions AND ${activeMute('mu')})
    ORDER BY mn.message_id DESC LIMIT 10`, [workspace, account]);
  return { channels, directs, mentions };
}

export async function loadDashboard(db: Database, account: string, workspace: string | undefined, since: Date): Promise<Dashboard> {
  return {
    since,
    workspace: workspace ? await workspaceNews(db, workspace, account) : undefined,
    communities: await communityNews(db, account, since),
    trending: await trendingPosts(db, account, since)
  };
}
