import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Client } from 'pg';
import { hashToken } from '../apps/web/src/auth.ts';
import { acceptInvite, changeMember, createInvite, revokeAccess } from '../apps/web/src/collaboration.ts';
import { CommunityError, moderate, decideReport as decideCommunityReport, removeMessage, reportCommunity, sendCommunityMessage } from '../apps/web/src/communities.ts';
import type { Database, Queryable } from '../apps/web/src/database.ts';
import { sendDirect, startDirect } from '../apps/web/src/direct.ts';
import { createChannel, sendChannelMessage } from '../apps/web/src/messages.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { addComment, createPost, decideReport as decidePostReport, PostError, reportPost, setFollow, setLike, setSave } from '../apps/web/src/posts.ts';
import { addVersion, createSkill, decideSkillReport, reportSkill, SkillError } from '../apps/web/src/skills.ts';
import { sendChannelReply } from '../apps/web/src/threads.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Etapa 12: toda escrita que depende de associação, papel, sessão ou suspensão corre em paralelo com a revogação correspondente,
// no pool de PRODUÇÃO (openPostgres), em PostgreSQL descartável. Opt-in e com banco novo criado e apagado pelo teste:
//   TALKBYTE_TEST_SOCKET=/tmp/talkbyte-pg.XXXXXXXX [TALKBYTE_AUDIT_USER=postgres] [TALKBYTE_PERM_ROUNDS=30]
// Invariantes (por escrita, por revogação, por rodada):
//  1. nenhuma resposta fora do contrato (erro de SQL, deadlock, indisponibilidade = "500"): só aceita ou nega por erro de domínio;
//  2. escrita negada não deixa efeito;
//  3. escrita aceita foi confirmada ANTES de a revogação tomar efeito (relógio do banco: último instante antes do COMMIT da escrita
//     < instante em que a revogação executou seu comando), ou seja, nada é gravado por quem já não tinha acesso;
//  4. depois de a revogação ser confirmada, a mesma escrita é sempre negada.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const user = process.env.TALKBYTE_AUDIT_USER ?? 'postgres';
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';
const rounds = Number(process.env.TALKBYTE_PERM_ROUNDS ?? 30);
const databaseName = 'perm_' + randomUUID().replaceAll('-', '').slice(0, 12);
const domain = '@perm.test';
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const between = (low: number, high: number) => low + Math.floor(Math.random() * (high - low + 1));

let db: Database;
type Ids = Awaited<ReturnType<typeof seed>> & { code?: string; invite?: string; report?: string; postReport?: string; skillReport?: string };
let f: Ids;

async function admin<T>(operation: (client: Client) => Promise<T>) {
  const client = new Client({ host: socket, port: 5432, user, database: 'postgres', ssl: false });
  await client.connect();
  try { return await operation(client); } finally { await client.end(); }
}

const skillMarkdown = (name: string) => `---\nname: ${name}\ndescription: Fixture sintética\n---\nCorpo\n`;
const skillInput = (name: string) => ({ files: [{ path: 'SKILL.md', content: skillMarkdown(name) }], license: 'MIT', targets: ['claude' as const], visibility: 'private' });

async function seed() {
  const suffix = randomUUID().slice(0, 8);
  const accounts: Record<string, string> = {};
  const tokens: Record<string, string> = {};
  for (const name of ['owner', 'actor', 'peer', 'guest', 'target', 'mod', 'other']) {
    const { rows: [row] } = await db.query<{ id: string }>(
      "INSERT INTO account (email, name, password) VALUES ($1, $2, 'fixture') RETURNING id", [`${name}-${suffix}${domain}`, name]);
    accounts[name] = row.id;
    tokens[name] = randomBytes(32).toString('base64url');
  }
  const { rows: [workspace] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'Fixture') RETURNING id", [accounts.owner]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace.id]);
  const { rows: [channel] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1, 'geral') RETURNING id", [workspace.id]);
  const { rows: [parent] } = await db.query<{ id: string }>(
    "INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, 'raiz') RETURNING id::text", [channel.id, accounts.owner]);
  const pair = async (first: string, second: string) => (await db.query<{ id: string }>(`
    INSERT INTO direct_conversation (workspace_id, first_id, second_id) VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid)) RETURNING id`,
  [workspace.id, first, second])).rows[0].id;
  const directActor = await pair(accounts.actor, accounts.peer);
  const directOwner = await pair(accounts.owner, accounts.actor);
  const { rows: [community] } = await db.query<{ id: string }>(`
    INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
    VALUES ($1, 'Fixture', '', 't', 'l', 'p', 'public', $2) RETURNING id`, ['perm-' + suffix, accounts.owner]);
  await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1, $2, 'active')", [community.id, accounts.owner]);
  const { rows: [room] } = await db.query<{ id: string }>("INSERT INTO community_room (community_id, name, position) VALUES ($1, 'geral', 1) RETURNING id", [community.id]);
  for (const name of ['actor', 'target', 'mod', 'other']) {
    await db.query("INSERT INTO community_member (community_id, account_id, state, role) VALUES ($1, $2, 'active', $3)", [community.id, accounts[name], name === 'mod' ? 'moderator' : 'member']);
  }
  const { rows: [communityMessage] } = await db.query<{ id: string }>(
    "INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1, $2, $3, 'fixture') RETURNING id::text", [community.id, room.id, accounts.target]);
  const { rows: [post] } = await db.query<{ id: string }>("INSERT INTO post (author_id, topic, body) VALUES ($1, 'ia', 'texto do alvo') RETURNING id::text", [accounts.target]);
  process.env.TALKBYTE_FEED_MODERATORS = accounts.mod;
  await enableFactor(db, accounts.mod);
  process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '200';
  process.env.TALKBYTE_FEED_COMMENTS_PER_HOUR = '1000';
  process.env.TALKBYTE_SKILLS_PER_HOUR = '200';
  process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE = '120';
  for (const name of Object.keys(accounts)) await db.query("INSERT INTO session (token_hash, account_id, auth_method) VALUES ($1, $2, 'totp')", [hashToken(tokens[name]), accounts[name]]);
  const targetSkill = await createSkill(db, accounts.target, tokens.target, { ...skillInput('skill-alheia'), visibility: 'public' });
  return { a: accounts, t: tokens, ws: workspace.id, channel: channel.id, parent: parent.id, directActor, directOwner, community: community.id,
    room: room.id, communityMessage: communityMessage.id, post: post.id, targetSkill, ownSkill: '' };
}

// Devolve tudo ao estado "com acesso" e sem resíduo das rodadas anteriores.
async function baseline(role: 'member' | 'administrator', prepare?: () => Promise<void>) {
  const { a, t } = f;
  for (const name of Object.keys(a)) {
    await db.query("INSERT INTO session (token_hash, account_id, auth_method) VALUES ($1, $2, 'totp') ON CONFLICT (token_hash) DO UPDATE SET expires_at = now() + interval '1 day'", [hashToken(t[name]), a[name]]);
  }
  for (const [name, memberRole] of [['actor', role], ['peer', 'member'], ['target', 'member'], ['guest', 'guest']] as const) {
    await db.query(`INSERT INTO membership (workspace_id, account_id, role) VALUES ($1, $2, $3)
      ON CONFLICT (workspace_id, account_id) DO UPDATE SET role = EXCLUDED.role`, [f.ws, a[name], memberRole]);
  }
  await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [f.ws, a.other]);
  await db.query('DELETE FROM invitation WHERE workspace_id=$1', [f.ws]);
  await db.query("DELETE FROM channel WHERE workspace_id=$1 AND name<>'geral'", [f.ws]);
  await db.query('DELETE FROM message WHERE channel_id=$1 AND id::text<>$2', [f.channel, f.parent]);
  await db.query('DELETE FROM channel_reply WHERE author_id=$1', [a.actor]);
  await db.query('DELETE FROM direct_message WHERE conversation_id IN ($1,$2)', [f.directActor, f.directOwner]);
  await db.query("DELETE FROM direct_conversation WHERE workspace_id=$1 AND id NOT IN ($2,$3)", [f.ws, f.directActor, f.directOwner]);
  await db.query('DELETE FROM community_report WHERE community_id=$1', [f.community]);
  await db.query("UPDATE community_member SET state='active', expelled_at=NULL, muted_until=NULL, role=CASE WHEN account_id=$2 THEN 'moderator' ELSE 'member' END WHERE community_id=$1 AND account_id<>$3",
    [f.community, a.mod, a.owner]);
  await db.query('DELETE FROM community_message WHERE community_id=$1 AND author_id=$2', [f.community, a.actor]);
  await db.query("UPDATE community_message SET body='fixture', removed_at=NULL, removed_by=NULL WHERE id=$1", [f.communityMessage]);
  await db.query('DELETE FROM account_feed_suspension');
  await db.query('DELETE FROM post_report');
  await db.query("UPDATE post SET body='texto do alvo', removed_at=NULL, removed_by=NULL WHERE id=$1::bigint", [f.post]);
  await db.query('DELETE FROM post WHERE author_id=$1', [a.actor]);
  await db.query('DELETE FROM post_comment WHERE author_id=$1', [a.actor]);
  await db.query('DELETE FROM post_like WHERE account_id=$1', [a.actor]);
  await db.query('DELETE FROM post_save WHERE account_id=$1', [a.actor]);
  await db.query('DELETE FROM account_follow WHERE follower_id=$1', [a.actor]);
  await db.query('DELETE FROM skill_report');
  await db.query("UPDATE skill SET removed_at=NULL, removed_by=NULL, visibility='public' WHERE id=$1", [f.targetSkill]);
  await prepare?.();
}

type Revocation = { name: string; sql: string; params: unknown[]; before?: [string, unknown[]]; real?: () => Promise<unknown> };
type Write = {
  name: string;
  role?: 'administrator';
  prepare?: () => Promise<void>;
  run: (database: Database) => Promise<unknown>;
  effect: () => Promise<number>;
  revocations: () => Revocation[];
};

const count = async (sql: string, params: unknown[]) => Number((await db.query<{ total: number }>(sql, params)).rows[0].total);
const logout = (name: string): Revocation => ({ name: `logout de ${name}`, sql: 'DELETE FROM session WHERE token_hash=$1', params: [hashToken(f.t[name])] });
const removeMember = (name: string): Revocation => ({ name: `remoção de ${name}`, sql: 'DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', params: [f.ws, f.a[name]],
  real: name === 'actor' ? () => revokeAccess(db, f.ws, f.a.owner, f.t.owner, 'member', f.a.actor) : undefined });
const demoteMember = (name: string, role = 'guest'): Revocation => ({ name: `rebaixamento de ${name} a ${role}`, sql: 'UPDATE membership SET role=$3 WHERE workspace_id=$1 AND account_id=$2', params: [f.ws, f.a[name], role],
  real: name === 'actor' ? () => changeMember(db, f.ws, f.a.owner, f.t.owner, f.a.actor, role as 'guest', 30) : undefined });
const expel = (name: string): Revocation => ({ name: `expulsão de ${name} da comunidade`,
  sql: "UPDATE community_member SET state='expelled', role='member', expelled_at=clock_timestamp() WHERE community_id=$1 AND account_id=$2", params: [f.community, f.a[name]],
  real: () => moderate(db, f.a.owner, f.t.owner, f.community, f.a[name], 'expel') });
const leaveCommunity = (name: string): Revocation => ({ name: `saída de ${name} da comunidade`, sql: "UPDATE community_member SET state='left', role='member' WHERE community_id=$1 AND account_id=$2", params: [f.community, f.a[name]] });
const demoteModerator: Revocation = { name: 'rebaixamento do moderador', sql: "UPDATE community_member SET role='member' WHERE community_id=$1 AND account_id=$2", params: [], real: undefined };
const mute = (name: string): Revocation => ({ name: `silêncio de ${name}`, sql: "UPDATE community_member SET muted_until=clock_timestamp()+interval '1 hour' WHERE community_id=$1 AND account_id=$2", params: [f.community, f.a[name]] });
const suspend = (name: string): Revocation => ({ name: `suspensão de ${name} do Feed`, sql: `INSERT INTO account_feed_suspension (account_id, until, reason, created_by) VALUES ($1, clock_timestamp()+interval '1 hour', 'teste', $2)
  ON CONFLICT (account_id) DO UPDATE SET until=EXCLUDED.until`, params: [f.a[name], f.a.mod],
  // Mesma trava de decideReport (posts.ts) antes de gravar a suspensão.
  before: ["SELECT pg_advisory_xact_lock(hashtext('talkbyte.post.suspension'), hashtext($1))", [f.a[name]]] });
const takeDownPost: Revocation = { name: 'publicação removida', sql: 'UPDATE post SET body=NULL, code=NULL, code_language=NULL, removed_at=clock_timestamp() WHERE id=$1::bigint', params: [] };

const workspaceWrites = (): Write[] => [
  { name: 'mensagem de canal', run: d => sendChannelMessage(d, f.ws, f.a.actor, f.t.actor, f.channel, 'olá'),
    effect: () => count('SELECT count(*)::int AS total FROM message WHERE author_id=$1', [f.a.actor]),
    revocations: () => [removeMember('actor'), demoteMember('actor'), logout('actor')] },
  { name: 'resposta de thread', run: d => sendChannelReply(d, f.ws, f.a.actor, f.t.actor, f.channel, f.parent, 'resposta'),
    effect: () => count('SELECT count(*)::int AS total FROM channel_reply WHERE author_id=$1', [f.a.actor]),
    revocations: () => [removeMember('actor'), demoteMember('actor'), logout('actor')] },
  { name: 'criar canal', role: 'administrator', run: d => createChannel(d, f.ws, f.a.actor, f.t.actor, 'c' + randomUUID().slice(0, 8)),
    effect: () => count('SELECT count(*)::int AS total FROM channel WHERE workspace_id=$1', [f.ws]),
    revocations: () => [removeMember('actor'), demoteMember('actor', 'member'), logout('actor')] },
  { name: 'abrir conversa direta', run: d => startDirect(d, f.ws, f.a.actor, f.t.actor, f.a.peer),
    effect: () => count('SELECT count(*)::int AS total FROM direct_conversation WHERE workspace_id=$1', [f.ws]),
    revocations: () => [removeMember('actor'), demoteMember('actor'), logout('actor'), removeMember('peer')] },
  { name: 'mensagem direta (remetente)', run: d => sendDirect(d, f.ws, f.a.actor, f.t.actor, f.directActor, 'oi'),
    effect: () => count('SELECT count(*)::int AS total FROM direct_message WHERE conversation_id=$1', [f.directActor]),
    revocations: () => [removeMember('actor'), demoteMember('actor'), logout('actor'), removeMember('peer')] },
  { name: 'mensagem direta (para o membro)', run: d => sendDirect(d, f.ws, f.a.owner, f.t.owner, f.directOwner, 'oi'),
    effect: () => count('SELECT count(*)::int AS total FROM direct_message WHERE conversation_id=$1', [f.directOwner]),
    revocations: () => [removeMember('actor'), demoteMember('actor')] },
  { name: 'criar convite', role: 'administrator', run: d => createInvite(d, f.ws, f.a.actor, f.t.actor, 'member'),
    effect: () => count('SELECT count(*)::int AS total FROM invitation WHERE workspace_id=$1', [f.ws]),
    revocations: () => [removeMember('actor'), demoteMember('actor', 'member'), logout('actor')] },
  { name: 'aceitar convite', role: 'administrator',
    prepare: async () => {
      f.code = randomBytes(32).toString('base64url');
      const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO invitation (workspace_id, creator_id, role, token_hash) VALUES ($1,$2,'member',$3) RETURNING id",
        [f.ws, f.a.actor, hashToken(f.code)]);
      f.invite = row.id;
    },
    run: d => acceptInvite(d, f.a.other, f.t.other, f.code!),
    effect: () => count('SELECT count(*)::int AS total FROM membership WHERE workspace_id=$1 AND account_id=$2', [f.ws, f.a.other]),
    revocations: () => [removeMember('actor'), demoteMember('actor', 'member'), logout('other'),
      { name: 'convite revogado', sql: 'UPDATE invitation SET revoked_at=clock_timestamp() WHERE id=$1', params: [f.invite] }] },
  { name: 'revogar convite', role: 'administrator',
    prepare: async () => {
      const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO invitation (workspace_id, creator_id, role, token_hash) VALUES ($1,$2,'guest',$3) RETURNING id",
        [f.ws, f.a.owner, hashToken(randomBytes(16).toString('hex'))]);
      f.invite = row.id;
    },
    run: d => revokeAccess(d, f.ws, f.a.actor, f.t.actor, 'invite', f.invite!),
    effect: () => count('SELECT count(*)::int AS total FROM invitation WHERE workspace_id=$1 AND revoked_at IS NOT NULL', [f.ws]),
    revocations: () => [removeMember('actor'), demoteMember('actor', 'member'), logout('actor')] },
  { name: 'remover membro', role: 'administrator', run: d => changeMember(d, f.ws, f.a.actor, f.t.actor, f.a.target, 'remove'),
    effect: () => count('SELECT count(*)::int AS total FROM membership WHERE workspace_id=$1 AND account_id=$2', [f.ws, f.a.target]),
    revocations: () => [removeMember('actor'), demoteMember('actor', 'member'), logout('actor')] },
  { name: 'mudar papel de membro', role: 'administrator', run: d => changeMember(d, f.ws, f.a.actor, f.t.actor, f.a.target, 'guest', 30),
    effect: () => count("SELECT count(*)::int AS total FROM membership WHERE workspace_id=$1 AND account_id=$2 AND role='guest'", [f.ws, f.a.target]),
    revocations: () => [removeMember('actor'), demoteMember('actor', 'member'), logout('actor')] }
];

const communityWrites = (): Write[] => {
  const moderatorRevocations = () => [{ ...demoteModerator, params: [f.community, f.a.mod], real: () => moderate(db, f.a.owner, f.t.owner, f.community, f.a.mod, 'demote') },
    expel('mod'), logout('mod')];
  return [
    { name: 'mensagem de comunidade', run: d => sendCommunityMessage(d, f.a.actor, f.t.actor, f.community, f.room, 'olá'),
      effect: () => count('SELECT count(*)::int AS total FROM community_message WHERE author_id=$1', [f.a.actor]),
      revocations: () => [expel('actor'), leaveCommunity('actor'), mute('actor'), logout('actor')] },
    { name: 'denúncia de comunidade', run: d => reportCommunity(d, f.a.actor, f.t.actor, f.community, { account: f.a.target }, 'spam'),
      effect: () => count('SELECT count(*)::int AS total FROM community_report WHERE reporter_id=$1', [f.a.actor]),
      revocations: () => [expel('actor'), leaveCommunity('actor'), logout('actor')] },
    { name: 'moderação: silenciar', run: d => moderate(d, f.a.mod, f.t.mod, f.community, f.a.target, 'mute', { minutes: 5 }),
      effect: () => count('SELECT count(*)::int AS total FROM community_member WHERE community_id=$1 AND muted_until IS NOT NULL', [f.community]),
      revocations: moderatorRevocations },
    { name: 'moderação: remover mensagem', run: d => removeMessage(d, f.a.mod, f.t.mod, f.community, f.communityMessage),
      effect: () => count('SELECT count(*)::int AS total FROM community_message WHERE community_id=$1 AND removed_at IS NOT NULL', [f.community]),
      revocations: moderatorRevocations },
    { name: 'moderação: decidir denúncia', prepare: async () => {
        const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO community_report (community_id, reporter_id, target_id, reason) VALUES ($1,$2,$3,'spam') RETURNING id",
          [f.community, f.a.other, f.a.target]);
        f.report = row.id;
      },
      run: d => decideCommunityReport(d, f.a.mod, f.t.mod, f.community, f.report!, 'dismiss'),
      effect: () => count("SELECT count(*)::int AS total FROM community_report WHERE community_id=$1 AND state<>'open'", [f.community]),
      revocations: moderatorRevocations }
  ];
};

const feedWrites = (): Write[] => {
  const mine = () => [logout('actor'), suspend('actor')];
  const postBody = { topic: 'ia', body: 'texto', language: '', code: '' };
  const visible = () => [logout('actor'), { ...takeDownPost, params: [f.post] }, suspend('target')];
  return [
    { name: 'publicação', run: d => createPost(d, f.a.actor, f.t.actor, postBody),
      effect: () => count('SELECT count(*)::int AS total FROM post WHERE author_id=$1', [f.a.actor]), revocations: mine },
    { name: 'curtida', run: d => setLike(d, f.a.actor, f.t.actor, f.post, true),
      effect: () => count('SELECT count(*)::int AS total FROM post_like WHERE account_id=$1', [f.a.actor]), revocations: () => [...mine(), ...visible().slice(1)] },
    { name: 'salvar publicação', run: d => setSave(d, f.a.actor, f.t.actor, f.post, true),
      effect: () => count('SELECT count(*)::int AS total FROM post_save WHERE account_id=$1', [f.a.actor]), revocations: visible },
    { name: 'comentário', run: d => addComment(d, f.a.actor, f.t.actor, f.post, 'comentário'),
      effect: () => count('SELECT count(*)::int AS total FROM post_comment WHERE author_id=$1', [f.a.actor]), revocations: () => [...mine(), ...visible().slice(1)] },
    { name: 'denúncia de publicação', run: d => reportPost(d, f.a.actor, f.t.actor, f.post, 'spam'),
      effect: () => count('SELECT count(*)::int AS total FROM post_report WHERE reporter_id=$1', [f.a.actor]), revocations: visible },
    { name: 'seguir pessoa', run: d => setFollow(d, f.a.actor, f.t.actor, { id: f.a.target }, true),
      effect: () => count('SELECT count(*)::int AS total FROM account_follow WHERE follower_id=$1', [f.a.actor]), revocations: () => [logout('actor')] },
    { name: 'moderação do Feed: decidir denúncia', prepare: async () => {
        const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO post_report (post_id, reporter_id, target_id, reason) VALUES ($1::bigint,$2,$3,'spam') RETURNING id",
          [f.post, f.a.other, f.a.target]);
        f.postReport = row.id;
      },
      run: d => decidePostReport(d, f.a.mod, f.t.mod, f.postReport!, 'dismiss', 0),
      effect: () => count("SELECT count(*)::int AS total FROM post_report WHERE state<>'open'", []), revocations: () => [logout('mod')] }
  ];
};

const skillWrites = (): Write[] => [
  { name: 'publicar skill', run: d => createSkill(d, f.a.actor, f.t.actor, skillInput('nova-skill')),
    prepare: async () => { await db.query('DELETE FROM skill WHERE owner_id=$1', [f.a.actor]); },
    effect: () => count('SELECT count(*)::int AS total FROM skill WHERE owner_id=$1', [f.a.actor]), revocations: () => [logout('actor')] },
  { name: 'nova versão de skill', run: d => addVersion(d, f.a.actor, f.t.actor, f.ownSkill, skillInput('minha-skill')),
    prepare: async () => {
      await db.query('DELETE FROM skill WHERE owner_id=$1', [f.a.actor]);
      f.ownSkill = await createSkill(db, f.a.actor, f.t.actor, skillInput('minha-skill'));
    },
    effect: () => count('SELECT count(*)::int AS total FROM skill_version v JOIN skill s ON s.id=v.skill_id WHERE s.owner_id=$1', [f.a.actor]),
    revocations: () => [logout('actor'), { name: 'skill removida pela moderação', sql: 'UPDATE skill SET removed_at=clock_timestamp() WHERE owner_id=$1', params: [f.a.actor] }] },
  { name: 'denúncia de skill', run: d => reportSkill(d, f.a.actor, f.t.actor, f.targetSkill, 'spam'),
    effect: () => count('SELECT count(*)::int AS total FROM skill_report WHERE reporter_id=$1', [f.a.actor]),
    revocations: () => [logout('actor'), { name: 'skill privada', sql: "UPDATE skill SET visibility='private' WHERE id=$1", params: [f.targetSkill] },
      { name: 'skill removida', sql: 'UPDATE skill SET removed_at=clock_timestamp() WHERE id=$1', params: [f.targetSkill] }] },
  { name: 'moderação de skills: decidir denúncia', prepare: async () => {
      const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO skill_report (skill_id, reporter_id, target_id, reason) VALUES ($1,$2,$3,'spam') RETURNING id",
        [f.targetSkill, f.a.other, f.a.target]);
      f.skillReport = row.id;
    },
    run: d => decideSkillReport(d, f.a.mod, f.t.mod, f.skillReport!, 'dismiss'),
    effect: () => count("SELECT count(*)::int AS total FROM skill_report WHERE state<>'open'", []), revocations: () => [logout('mod')] }
];

const allWrites = () => [...workspaceWrites(), ...communityWrites(), ...feedWrites(), ...skillWrites()];

// "Erro de domínio" é negação legítima (403/404/409/429...). Qualquer outra falha equivale a um 500.
async function attempt(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    const result = await operation();
    return !(result === false || result === undefined || result === null);
  } catch (error) {
    if (error instanceof CommunityError || error instanceof PostError || error instanceof SkillError) return false;
    throw error;
  }
}

const epoch = 'SELECT extract(epoch FROM clock_timestamp())::float8 AS t';

// A escrita roda por este invólucro: guarda o instante do banco logo antes do COMMIT.
function timed() {
  const stamps: number[] = [];
  const wrapped: Database = {
    ...db,
    query: (sql, params) => db.query(sql, params),
    exec: sql => db.exec(sql),
    transaction: operation => db.transaction(async (tx: Queryable) => {
      const result = await operation(tx);
      stamps.push(Number((await tx.query<{ t: number }>(epoch)).rows[0].t));
      return result;
    })
  };
  return { db: wrapped, stamps };
}

type Mode = 'A' | 'B' | 'C';
async function race(write: Write, revocation: Revocation, mode: Mode) {
  const before = await write.effect();
  const writing = timed();
  let lock = 0;
  let accepted: boolean;
  if (mode === 'C') {
    const offset = between(0, 8);
    const [revoked, outcome] = await Promise.all([revocation.real!(), sleep(offset).then(() => attempt(() => write.run(writing.db)))]);
    assert.ok(revoked, `${revocation.name}: a revogação de produção deve ser confirmada`);
    accepted = outcome;
  } else {
    let signal!: () => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    // Modo B: quem sai primeiro é sorteado (a escrita pode chegar antes da revogação).
    const writerFirst = mode === 'B' && Math.random() < 0.5;
    const revoking = (writerFirst ? sleep(between(0, 12)) : Promise.resolve()).then(() => db.transaction(async tx => {
      if (revocation.before) await tx.query(...revocation.before);
      await tx.query(revocation.sql, revocation.params);
      lock = Number((await tx.query<{ t: number }>(epoch)).rows[0].t);
      signal();
      await sleep(mode === 'A' ? between(10, 40) : between(0, 30));
      return true;
    }));
    revoking.catch(() => signal());
    if (mode === 'A') await Promise.race([started, revoking]);
    const writingOutcome = (mode === 'A' || writerFirst ? Promise.resolve() : sleep(between(0, 15))).then(() => attempt(() => write.run(writing.db)));
    const [, outcome] = await Promise.all([revoking, writingOutcome]);
    accepted = outcome;
    if (accepted) {
      const stamp = writing.stamps.at(-1);
      assert.ok(stamp !== undefined && stamp < lock,
        `${write.name} / ${revocation.name} (modo ${mode}): escrita confirmada depois de a revogação tomar efeito (${stamp} >= ${lock})`);
    } else assert.equal(await write.effect(), before, `${write.name} / ${revocation.name}: escrita negada deixou efeito`);
  }
  if (mode === 'C' && !accepted) assert.equal(await write.effect(), before, `${write.name} / ${revocation.name}: escrita negada deixou efeito`);
  // Depois da revogação confirmada, a escrita é sempre negada.
  assert.equal(await attempt(() => write.run(db)), false, `${write.name} / ${revocation.name}: aceita depois da revogação confirmada`);
  return accepted;
}

before(async () => {
  if (skip) return;
  await admin(client => client.query(`CREATE DATABASE ${databaseName}`));
  db = await openPostgres(socket!, databaseName, user);
  const { rows: [foreign] } = await db.query<{ total: number }>('SELECT count(*)::int AS total FROM account');
  assert.equal(Number(foreign.total), 0, 'banco novo esperado');
  f = await seed();
});

after(async () => {
  if (skip) return;
  await db?.close().catch(() => undefined);
  await admin(client => client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`));
});

const names = allWrites().map(write => write.name);
test('PostgreSQL: o catálogo de escritas cobre as áreas com permissão', { skip }, () => {
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.length >= 24, `escritas: ${names.length}`);
  for (const area of ['mensagem de canal', 'resposta de thread', 'abrir conversa direta', 'criar canal', 'criar convite', 'aceitar convite', 'remover membro',
    'mudar papel de membro', 'mensagem de comunidade', 'moderação: silenciar', 'publicação', 'curtida', 'comentário', 'publicar skill', 'nova versão de skill', 'denúncia de skill']) {
    assert.ok(names.includes(area), area);
  }
});

for (const [index, name] of names.entries()) {
  test(`PostgreSQL: ${name} em paralelo com cada revogação (${rounds} rodadas)`, { skip, timeout: 600000 }, async t => {
    const write = allWrites()[index];
    for (const revocationName of write.revocations().map(item => item.name)) {
      const tally = { A: [0, 0], B: [0, 0], C: [0, 0] } as Record<Mode, [number, number]>;
      for (let round = 0; round < rounds; round++) {
        // Recria as revogações a cada rodada: elas guardam ids que a preparação renova.
        await baseline(write.role ?? 'member', write.prepare);
        const revocation = write.revocations().find(item => item.name === revocationName)!;
        const mode: Mode = revocation.real && round % 3 === 2 ? 'C' : round % 2 === 0 ? 'A' : 'B';
        const accepted = await race(write, revocation, mode);
        tally[mode][accepted ? 0 : 1]++;
      }
      t.diagnostic(`${name} / ${revocationName}: aceitas/negadas A=${tally.A} B=${tally.B} C=${tally.C}`);
    }
  });
}
