import type { Access } from './auth.ts';
import { permits } from './auth.ts';
import type { Database, Queryable } from './database.ts';

// "Ir para…" (public/goto.js): os destinos que esta conta já pode abrir, lidos na hora em que a caixa é aberta. O filtro é no
// navegador; nada aqui aceita texto de busca. Workspace e comunidades vêm de consultas separadas (as comunidades não leem tabelas
// de workspace). `href` abre; `post` é um formulário (mesma origem) para o que muda estado, como trocar de workspace.
export type GotoItem = { group: string; label: string; hint?: string } & ({ href: string } | { post: string; fields: Record<string, string> });

async function workspaceItems(db: Queryable, account: string, access: Access, revision: string): Promise<GotoItem[]> {
  const space = access.workspace_id;
  const { rows: channels } = await db.query<{ id: string; name: string }>(`
    SELECT c.id, c.name FROM channel c JOIN workspace_access a ON a.workspace_id = c.workspace_id
    WHERE c.workspace_id = $1 AND a.account_id = $2 ORDER BY c.name LIMIT 200`, [space, account]);
  const items: GotoItem[] = channels.map(channel => ({ group: 'Canais', label: '#' + channel.name, href: `/?workspace=${space}&channel=${channel.id}` }));
  if (!permits(access.role, 'write')) return items;
  // Pessoas do workspace (as mesmas da conversa direta), sem quem está bloqueado em qualquer sentido.
  const { rows: people } = await db.query<{ id: string; name: string; username: string; conversation: string | null }>(`
    SELECT peer.id, peer.name, peer.username, d.id AS conversation FROM workspace_access target
    JOIN account peer ON peer.id = target.account_id
    LEFT JOIN direct_read_access d ON d.workspace_id = target.workspace_id AND d.account_id = $2 AND d.peer_id = peer.id
    WHERE target.workspace_id = $1 AND peer.id <> $2 AND target.role <> 'guest'
      AND EXISTS (SELECT 1 FROM workspace_access self WHERE self.workspace_id = $1 AND self.account_id = $2 AND self.role <> 'guest')
      AND NOT EXISTS (SELECT 1 FROM account_block b WHERE (b.blocker_id = $2 AND b.blocked_id = peer.id) OR (b.blocker_id = peer.id AND b.blocked_id = $2))
    ORDER BY peer.name, peer.id LIMIT 200`, [space, account]);
  for (const person of people) {
    const base = { group: 'Pessoas', label: person.name, hint: '@' + person.username };
    items.push(person.conversation ? { ...base, href: `/direct?workspace=${space}&conversation=${person.conversation}` }
      : { ...base, post: `/direct/start?workspace=${space}&v=${revision}`, fields: { peer: person.id } });
  }
  // Conversas cuja outra pessoa não está mais na lista (saiu ou foi removida): continuam legíveis.
  const { rows: old } = await db.query<{ id: string; name: string }>(`
    SELECT d.id, peer.name FROM direct_read_access d JOIN account peer ON peer.id = d.peer_id
    WHERE d.workspace_id = $1 AND d.account_id = $2 AND NOT (d.peer_id = ANY($3::uuid[]))
      AND NOT EXISTS (SELECT 1 FROM account_block b WHERE (b.blocker_id = $2 AND b.blocked_id = d.peer_id) OR (b.blocker_id = d.peer_id AND b.blocked_id = $2))
    ORDER BY peer.name, d.id LIMIT 100`, [space, account, people.map(person => person.id)]);
  for (const item of old) items.push({ group: 'Conversas diretas', label: item.name, href: `/direct?workspace=${space}&conversation=${item.id}` });
  return items;
}

async function communityItems(db: Queryable, account: string): Promise<GotoItem[]> {
  const { rows } = await db.query<{ community: string; name: string; room: string; room_name: string; position: number }>(`
    SELECT c.id AS community, c.name, r.id AS room, r.name AS room_name, r.position FROM community_member m
    JOIN community c ON c.id = m.community_id JOIN community_room r ON r.community_id = c.id
    WHERE m.account_id = $1 AND m.state = 'active' ORDER BY c.name, c.id, r.position LIMIT 300`, [account]);
  return rows.flatMap(row => [
    ...(Number(row.position) === 1 ? [{ group: 'Comunidades', label: row.name, href: `/communities/${row.community}` }] : []),
    { group: 'Salas', label: '#' + row.room_name, hint: row.name, href: `/communities/${row.community}/rooms/${row.room}` }
  ]);
}

function pageItems(access: Access | undefined, others: Access[], phone: boolean): GotoItem[] {
  const page = (label: string, href: string): GotoItem => ({ group: 'Páginas', label, href });
  const items = [page('Dashboard', '/dashboard'), page('Salvos', '/saved'), page('Feed', '/posts'), page('Comunidades', '/communities'),
    page('Skills', '/skills'), page('Perfil e status', '/profile'), page('Configurações', '/settings'), page('Privacidade', '/settings/privacy'),
    page('Workspaces', '/workspaces'), page('Fontes (RSS)', '/feed')];
  if (access) {
    const query = `?workspace=${access.workspace_id}`;
    if (permits(access.role, 'write')) items.push(page('Mensagens diretas', '/direct' + query));
    if (permits(access.role, 'manage')) {
      items.push(page('Chats de IA', '/agent' + query), page('Privacidade do workspace', '/workspace-privacy' + query));
      if (!phone) items.push(page('Dispositivos', '/devices' + query), page('Remote Control', '/remote' + query));
    }
    if (permits(access.role, 'members')) items.push(page('Gerenciar acesso', '/access' + query));
  }
  for (const space of others) items.push({ group: 'Workspaces', label: space.workspace_name, post: '/workspaces/select', fields: { workspace: space.workspace_id } });
  return items;
}

export async function gotoItems(db: Database, account: string, active: Access | undefined, all: Access[], revision: string, phone: boolean) {
  const shown = active?.blocked ? undefined : active;
  return [
    ...(shown ? await workspaceItems(db, account, shown, revision) : []),
    ...await communityItems(db, account),
    ...pageItems(shown, all.filter(item => item.workspace_id !== active?.workspace_id), phone)
  ];
}
