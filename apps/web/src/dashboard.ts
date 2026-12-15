import type { Database, Queryable } from './database.ts';
import { communityNews, type CommunityNews } from './communities.ts';
import { trendingPosts, type TrendingPost } from './posts.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { hashToken } from './auth.ts';

// Dashboard inicial. Cada bloco vem de uma consulta própria: comunidades e Feed não leem tabelas de workspace
// e o workspace não lê tabelas de comunidades. O painel só junta os resultados.

const visitMinutes = 30;
const firstWindowDays = 7;
const maxWindowDays = 30;

export type Unread = { id: string; name: string; unread: number; latest: string };
export type MentionItem = { id: string; channel_id: string; channel: string; author: string; excerpt: string; created_at: Date };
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

// Sem cursor de leitura, só conta o que é posterior ao marco de instalação (e dos últimos 7 dias).
const unreadChannel = `CASE WHEN r.last_id IS NULL
  THEN m.created_at > GREATEST(me.read_baseline, clock_timestamp() - interval '7 days') ELSE m.id > r.last_id END`;

export async function workspaceNews(db: Queryable, workspace: string, account: string): Promise<WorkspaceNews> {
  const { rows: channels } = await db.query<Unread>(`
    SELECT c.id, c.name, count(m.id)::int AS unread, max(m.id)::text AS latest
    FROM channel c
    JOIN workspace_access access ON access.workspace_id = c.workspace_id AND access.account_id = $2
    JOIN account me ON me.id = $2
    LEFT JOIN channel_read r ON r.channel_id = c.id AND r.account_id = $2
    JOIN message m ON m.channel_id = c.id AND m.author_id <> $2 AND m.deleted_at IS NULL AND ${unreadChannel}
    WHERE c.workspace_id = $1
    GROUP BY c.id, c.name ORDER BY max(m.id) DESC LIMIT 30`, [workspace, account]);
  const { rows: directs } = await db.query<Unread>(`
    SELECT access.id, peer.name, count(m.id)::int AS unread, max(m.id)::text AS latest
    FROM direct_read_access access
    JOIN account peer ON peer.id = access.peer_id
    JOIN account me ON me.id = access.account_id
    LEFT JOIN direct_read r ON r.conversation_id = access.id AND r.account_id = access.account_id
    JOIN direct_message m ON m.conversation_id = access.id AND m.author_id <> access.account_id AND m.deleted_at IS NULL AND ${unreadChannel}
    WHERE access.workspace_id = $1 AND access.account_id = $2
    GROUP BY access.id, peer.name ORDER BY max(m.id) DESC LIMIT 30`, [workspace, account]);
  const { rows: mentions } = await db.query<MentionItem>(`
    SELECT mn.message_id::text AS id, c.id AS channel_id, c.name AS channel, author.name AS author,
      left(m.body, 200) AS excerpt, m.created_at
    FROM mention mn
    JOIN workspace_access access ON access.workspace_id = mn.workspace_id AND access.account_id = mn.account_id
    JOIN channel c ON c.id = mn.channel_id AND c.workspace_id = mn.workspace_id
    JOIN message m ON m.id = mn.message_id
    JOIN account author ON author.id = mn.author_id
    JOIN account me ON me.id = mn.account_id
    LEFT JOIN channel_read r ON r.channel_id = c.id AND r.account_id = mn.account_id
    WHERE mn.account_id = $2 AND mn.workspace_id = $1 AND ${unreadChannel}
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
