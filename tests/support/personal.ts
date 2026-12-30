import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Client } from 'pg';
import { openDatabase, type Database } from '../../apps/web/src/database.ts';
import { openPostgres } from '../../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../../apps/web/src/server.ts';

// Ambiente dos testes de status, silenciar, salvos, não lida e "Ir para…": contas sintéticas, PGlite sempre e PostgreSQL com
// TALKBYTE_TEST_SOCKET (banco novo por teste, apagado no fim).
export const socket = process.env.TALKBYTE_TEST_SOCKET;
export const engines = [{ name: 'PGlite', postgres: false, skip: false as boolean | string },
  { name: 'PostgreSQL', postgres: true, skip: socket ? false : 'defina TALKBYTE_TEST_SOCKET' }] as const;

type Opened = { db: Database; close: () => Promise<void> };
export type Who = { cookie: string; id: string; token: string; name: string };

async function open(postgres: boolean): Promise<Opened> {
  if (!postgres) { const db = await openDatabase(); return { db, close: () => db.close() }; }
  const name = 'personal_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

export async function harness(postgres: boolean) {
  const { db, close: closeDb } = await open(postgres);
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, who?: Who, headers: Record<string, string> = {}) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: who?.cookie ?? '', ...headers }
  });
  const get = (path: string, who?: Who, signal?: AbortSignal) => fetch(origin + path, { headers: { Cookie: who?.cookie ?? '' }, redirect: 'manual', signal });
  async function page(path: string, who: Who, status = 200) {
    const response = await get(path, who);
    assert.equal(response.status, status, path);
    return (await response.text()).replaceAll('&amp;', '&');
  }
  async function register(name: string): Promise<Who> {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie, id: row.id, token: cookie.split('=')[1], name };
  }
  // Workspace do dono com canal geral; `join` convida pelo fluxo real e seleciona o workspace.
  async function workspaceOf(owner: Who) {
    const { rows: [workspace] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [owner.id]);
    const { rows: [channel] } = await db.query<{ id: string }>("SELECT id FROM channel WHERE workspace_id=$1 ORDER BY (name='geral') DESC, id LIMIT 1", [workspace.id]);
    const join = async (who: Who, role = 'member') => {
      const invited = await post(`/access/invites?workspace=${workspace.id}`, role === 'guest' ? { role, days: '30' } : { role }, owner);
      const code = /name="invite-code" readonly value="([\w-]{43})"/.exec(await invited.text())?.[1];
      assert.ok(code, 'código do convite');
      assert.equal((await post('/invites/accept', { code }, who)).status, 303);
      assert.equal((await post('/workspaces/select', { workspace: workspace.id }, who)).status, 303);
    };
    const send = async (who: Who, body: string, to = channel.id) => {
      assert.equal((await post(`/messages?workspace=${workspace.id}`, { channel: to, body }, who)).status, 303);
      const { rows: [row] } = await db.query<{ id: string }>('SELECT max(id)::text AS id FROM message WHERE channel_id=$1', [to]);
      return row.id;
    };
    const direct = async (who: Who, peer: Who) => {
      const started = await post(`/direct/start?workspace=${workspace.id}`, { peer: peer.id }, who);
      const id = /conversation=([0-9a-f-]{36})/.exec(started.headers.get('location') ?? '')?.[1];
      assert.ok(id, 'conversa direta');
      return id;
    };
    const sendDirect = async (who: Who, conversation: string, body: string) => {
      assert.equal((await post(`/direct/send?workspace=${workspace.id}`, { conversation, body }, who)).status, 303);
      const { rows: [row] } = await db.query<{ id: string }>('SELECT max(id)::text AS id FROM direct_message WHERE conversation_id=$1', [conversation]);
      return row.id;
    };
    return { id: workspace.id, channel: channel.id, join, send, direct, sendDirect };
  }
  const close = async () => { server.close(); server.closeAllConnections(); await closeDb(); };
  return { db, origin, post, get, page, register, workspaceOf, close };
}
