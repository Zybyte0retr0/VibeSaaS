import type { Queryable } from '../apps/web/src/database.ts';
import { createSession } from '../apps/web/src/auth.ts';

// Dados sintéticos para os testes do ciclo de vida (registro de exclusões, retenção, bloqueio). Tudo por SQL direto: sem HTTP.
export type Seed = {
  ana: string; beto: string; workspace: string; channel: string; anaToken: string; betoToken: string;
  message: string; reply: string; conversation: string; direct: string; community: string; communityMessage: string;
  post: string; comment: string; request: string;
};

export async function seedLifecycle(db: Queryable, tag = 'x'): Promise<Seed> {
  const one = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];
  const ana = (await one<{ id: string }>(`INSERT INTO account (email, name, password, username, discoverable) VALUES ($1,'Ana','fixture',$2,true) RETURNING id`,
    [`ana-${tag}@example.test`, `ana-dev-${tag}`])).id;
  const beto = (await one<{ id: string }>(`INSERT INTO account (email, name, password, username, discoverable) VALUES ($1,'Beto','fixture',$2,true) RETURNING id`,
    [`beto-${tag}@example.test`, `beto-dev-${tag}`])).id;
  const workspace = (await one<{ id: string }>(`INSERT INTO workspace (owner_id, name) VALUES ($1,'Equipe sintética') RETURNING id`, [ana])).id;
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace]);
  await db.query(`INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')`, [workspace, beto]);
  const channel = (await one<{ id: string }>(`INSERT INTO channel (workspace_id, name) VALUES ($1,'geral') RETURNING id`, [workspace])).id;
  const message = (await one<{ id: string }>(`INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'mensagem sintética de canal') RETURNING id::text`, [channel, beto])).id;
  const reply = (await one<{ id: string }>(`INSERT INTO channel_reply (parent_id, author_id, body) VALUES ($1::bigint,$2,'resposta sintética') RETURNING id::text`, [message, beto])).id;
  const first = ana < beto ? ana : beto;
  const second = ana < beto ? beto : ana;
  const conversation = (await one<{ id: string }>(`INSERT INTO direct_conversation (workspace_id, first_id, second_id) VALUES ($1,$2,$3) RETURNING id`, [workspace, first, second])).id;
  const direct = (await one<{ id: string }>(`INSERT INTO direct_message (conversation_id, author_id, body) VALUES ($1,$2,'dm sintética') RETURNING id::text`, [conversation, beto])).id;
  const community = (await one<{ id: string }>(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
    VALUES ($1,'Comunidade sintética','d','ia','TypeScript','pt-BR','public',$2) RETURNING id`, [`comunidade-${tag}`, ana])).id;
  const room = (await one<{ id: string }>(`INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id`, [community])).id;
  await db.query(`INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')`, [community, ana, beto]);
  const communityMessage = (await one<{ id: string }>(`INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1,$2,$3,'sala sintética') RETURNING id::text`,
    [community, room, beto])).id;
  const post = (await one<{ id: string }>(`INSERT INTO post (author_id, topic, body) VALUES ($1,'ia','post sintético') RETURNING id::text`, [beto])).id;
  const comment = (await one<{ id: string }>(`INSERT INTO post_comment (post_id, author_id, body) VALUES ($1::bigint,$2,'comentário sintético') RETURNING id::text`, [post, beto])).id;
  const request = (await one<{ id: string }>(`INSERT INTO privacy_request (protocol, account_id, channel, kind, detail, contact)
    VALUES ($1,$2,'account','access','pedido sintético','beto@example.test') RETURNING id`, [`LGPD-2026-${tag.toUpperCase().padEnd(8, 'A').slice(0, 8)}`.replace(/[^A-Z0-9-]/g, 'A'), beto])).id;
  const anaToken = await createSession(db, ana, 'totp');
  const betoToken = await createSession(db, beto, 'totp');
  return { ana, beto, workspace, channel, anaToken, betoToken, message, reply, conversation, direct, community, communityMessage, post, comment, request };
}

// Apaga de verdade pelos mesmos caminhos do aplicativo (ou o mesmo SQL de estado), disparando os gatilhos do registro.
export async function deleteEverything(db: Queryable, seed: Seed) {
  await db.query(`UPDATE message SET body='.', deleted_at=clock_timestamp(), changed_at=clock_timestamp() WHERE id=$1::bigint`, [seed.message]);
  await db.query(`UPDATE channel_reply SET body='.', deleted_at=clock_timestamp(), changed_at=clock_timestamp() WHERE id=$1::bigint`, [seed.reply]);
  await db.query(`UPDATE direct_message SET body='.', deleted_at=clock_timestamp(), changed_at=clock_timestamp() WHERE id=$1::bigint`, [seed.direct]);
  await db.query('UPDATE community_message SET body=NULL, removed_at=clock_timestamp() WHERE id=$1::bigint', [seed.communityMessage]);
  await db.query('UPDATE post_comment SET body=NULL, removed_at=clock_timestamp() WHERE id=$1::bigint', [seed.comment]);
  await db.query('UPDATE post SET body=NULL, removed_at=clock_timestamp() WHERE id=$1::bigint', [seed.post]);
  await db.query(`UPDATE privacy_request SET detail=NULL, contact=NULL, response=NULL, status='answered', closed_at=clock_timestamp() WHERE id=$1`, [seed.request]);
}

// Estado "restaurado de um backup antigo": tudo de volta, e o banco restaurado não conhece nenhuma exclusão.
export async function resurrect(db: Queryable, seed: Seed) {
  await db.query(`UPDATE message SET body='mensagem sintética de canal', deleted_at=NULL WHERE id=$1::bigint`, [seed.message]);
  await db.query(`UPDATE channel_reply SET body='resposta sintética', deleted_at=NULL WHERE id=$1::bigint`, [seed.reply]);
  await db.query(`UPDATE direct_message SET body='dm sintética', deleted_at=NULL WHERE id=$1::bigint`, [seed.direct]);
  await db.query(`UPDATE community_message SET body='sala sintética', removed_at=NULL WHERE id=$1::bigint`, [seed.communityMessage]);
  await db.query(`UPDATE post SET body='post sintético', removed_at=NULL WHERE id=$1::bigint`, [seed.post]);
  await db.query(`UPDATE post_comment SET body='comentário sintético', removed_at=NULL WHERE id=$1::bigint`, [seed.comment]);
  await db.query(`UPDATE privacy_request SET detail='pedido sintético', contact='beto@example.test', status='received', closed_at=NULL WHERE id=$1`, [seed.request]);
}

export async function alive(db: Queryable, seed: Seed) {
  const one = async (sql: string, params: unknown[]) => (await db.query<{ n: number }>(sql, params)).rows[0].n;
  return {
    message: await one('SELECT count(*)::int AS n FROM message WHERE id=$1::bigint AND deleted_at IS NULL', [seed.message]),
    reply: await one('SELECT count(*)::int AS n FROM channel_reply WHERE id=$1::bigint AND deleted_at IS NULL', [seed.reply]),
    direct: await one('SELECT count(*)::int AS n FROM direct_message WHERE id=$1::bigint AND deleted_at IS NULL', [seed.direct]),
    communityMessage: await one('SELECT count(*)::int AS n FROM community_message WHERE id=$1::bigint AND body IS NOT NULL', [seed.communityMessage]),
    post: await one('SELECT count(*)::int AS n FROM post WHERE id=$1::bigint AND body IS NOT NULL', [seed.post]),
    comment: await one('SELECT count(*)::int AS n FROM post_comment WHERE id=$1::bigint AND body IS NOT NULL', [seed.comment]),
    request: await one('SELECT count(*)::int AS n FROM privacy_request WHERE id=$1 AND (detail IS NOT NULL OR contact IS NOT NULL)', [seed.request])
  };
}

// 2FA confirmada (enabled_at preenchido) para contas privilegiadas nos testes; o segredo é fixo e sintético.
export async function enableFactor(db: Queryable, account: string) {
  await db.query(`INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', clock_timestamp())
    ON CONFLICT (account_id) DO UPDATE SET enabled_at = clock_timestamp()`, [account]);
  // As sessões já abertas valem como abertas com o código (privileged.ts exige um fator forte na sessão, não só na conta).
  await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [account]);
}
