import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { ackBusinessDays, parseWorkspaceIds } from '../apps/web/src/incident-notices.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Incidentes do próprio workspace e aviso ao cliente controlador (LGPD fase 5, modelo B; migração 1044). Contas sintéticas, PGlite.
const passphrase = 'test-only-passphrase';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string | string[]> = {}, cookie = '') => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of [value].flat()) body.append(key, item);
    return fetch(origin + path, { method, redirect: 'manual', body: method === 'POST' ? body : undefined,
      headers: { Origin: origin, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
  };
  const post = (path: string, fields: Record<string, string | string[]>, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev' });
    const cookie = response.headers.getSetCookie()[0].split(';')[0];
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, id: row.id, ws: row.ws };
  }
  async function join(owner: { cookie: string; ws: string }, who: { cookie: string }, role: string) {
    const created = await post(`/access/invites?workspace=${owner.ws}`, { role, ...(role === 'administrator' ? { password: passphrase } : {}) }, owner.cookie);
    const code = (await created.text()).match(/value="([\w-]{43})"/)?.[1] ?? '';
    assert.equal((await post('/invites/accept', { code }, who.cookie)).status, 303);
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); delete process.env.TALKBYTE_PRIVACY_OFFICERS; };
  return { db, post, get, register, join, close };
}
const codeOf = (location: string | null) => location!.match(/INC-\d{4}-[A-Z0-9]{8}/)![0];
// Quem usa o painel do workspace precisa levar a versão de acesso (v) que a própria página gera.
async function scope(get: (path: string, cookie?: string) => Promise<Response>, who: { cookie: string; ws: string }) {
  const html = await (await get(`/workspace-privacy?workspace=${who.ws}`, who.cookie)).text();
  const query = html.match(/href="\/workspace-privacy\/incidents(\?workspace=[0-9a-f-]+&amp;v=[0-9a-f]+)"/)?.[1].replaceAll('&amp;', '&');
  assert.ok(query, 'o painel deve linkar para os incidentes do workspace');
  return query;
}
const incidentFields = { title: 'Acesso indevido no workspace', summary: 'Um acesso indevido foi observado, sem dados pessoais aqui.', category: 'unauthorized_access', severity: 'medium' };

test('o dono registra e acompanha incidentes do próprio workspace, isolados de outros workspaces e da plataforma', { timeout: 90000 }, async () => {
  const { db, post, get, register, join, close } = await setup();
  try {
    const ana = await register('Ana'); const bia = await register('Bia'); const adm = await register('Adm'); const dan = await register('Dan');
    await join(ana, adm, 'administrator');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    await enableFactor(db, dan.id);
    const qa = await scope(get, ana);
    const base = `/workspace-privacy/incidents`;
    // Abre, lista, classifica, avalia, decide, comunica e encerra: o mesmo fluxo da plataforma, só que dentro do workspace.
    const opened = await post(base + qa, incidentFields, ana.cookie);
    assert.equal(opened.status, 303);
    const code = codeOf(opened.headers.get('location'));
    assert.match(await (await get(`${base}${qa}`, ana.cookie)).text(), new RegExp(code));
    const detail = await (await get(`${base}/${code}${qa}`, ana.cookie)).text();
    assert.match(detail, /Incidente/);
    assert.match(detail, new RegExp(`action="/workspace-privacy/incidents/${code}/classify\\?workspace=${ana.ws}&amp;v=`));
    assert.equal((await post(`${base}/${code}/impact${qa}`, { categories: ['identity'], basis: 'estimate', count: '4' }, ana.cookie)).status, 303);
    assert.equal((await post(`${base}/${code}/risk${qa}`, { criteria: [], relevant: 'no', notes: 'Sem dados sensíveis envolvidos.' }, ana.cookie)).status, 303);
    assert.equal((await post(`${base}/${code}/containment${qa}`, { state: 'contained', note: 'Sessões encerradas e senhas trocadas.' }, ana.cookie)).status, 303);
    assert.equal((await post(`${base}/${code}/decide${qa}`, { notice: 'anpd', decision: 'dont_notify', reason: 'Sem risco relevante aos titulares.' }, ana.cookie)).status, 303);
    assert.equal((await post(`${base}/${code}/decide${qa}`, { notice: 'holders', decision: 'dont_notify', reason: 'Sem risco relevante aos titulares.' }, ana.cookie)).status, 303);
    const exported = await post(`${base}/${code}/export${qa}`, {}, ana.cookie);
    assert.equal(exported.status, 200);
    assert.match(await exported.text(), /Registro do controlador/);
    assert.equal((await post(`${base}/${code}/close${qa}`, { lessons: 'Revisar a política de convites do workspace.' }, ana.cookie)).status, 303);
    assert.equal((await post(`${base}/${code}/note${qa}`, { note: 'depois de encerrado' }, ana.cookie)).status, 409);
    const row = (await db.query<{ workspace_id: string; status: string }>('SELECT workspace_id::text, status FROM incident WHERE code=$1', [code])).rows[0];
    assert.deepEqual(row, { workspace_id: ana.ws, status: 'closed' });

    // Aberto de novo para os testes negativos: outro dono, administrador, estranho e responsável da plataforma.
    const second = codeOf((await post(base + qa, { ...incidentFields, title: 'Segundo incidente' }, ana.cookie)).headers.get('location'));
    const qb = await scope(get, bia);
    for (const [path, status] of [[`${base}/${second}${qb}`, 404], [`${base}${qb}`, 200]] as const) assert.equal((await get(path, bia.cookie)).status, status, path);
    assert.doesNotMatch(await (await get(`${base}${qb}`, bia.cookie)).text(), new RegExp(`${code}|${second}`), 'a lista da Bia não traz incidentes da Ana');
    assert.equal((await post(`${base}/${second}/note${qb}`, { note: 'invasão de outro workspace' }, bia.cookie)).status, 404);
    // O código de um workspace nunca abre pela rota de outro, nem pela da plataforma (nem para o responsável).
    assert.equal((await get(`/settings/privacy/incidents/${second}`, dan.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/incidents/${second}/note`, { note: 'x'.repeat(10) }, dan.cookie)).status, 404);
    assert.doesNotMatch(await (await get('/settings/privacy/incidents?all=1', dan.cookie)).text(), new RegExp(`${code}|${second}`));
    // A trilha da plataforma também não lista eventos de incidentes de workspace.
    assert.doesNotMatch(await (await get('/settings/privacy/audit', dan.cookie)).text(), new RegExp(`${code}|${second}`));
    // Administrador (e sessão sem workspace) não entram; o outro dono não força o workspace da Ana pela query.
    assert.equal((await get(`${base}?workspace=${ana.ws}`, adm.cookie)).status, 404);
    assert.equal((await post(`${base}?workspace=${ana.ws}`, incidentFields, adm.cookie)).status, 404);
    assert.equal((await get(`${base}?workspace=${ana.ws}`, bia.cookie)).status, 404);
    assert.equal((await post(`${base}?workspace=${ana.ws}`, incidentFields, bia.cookie)).status, 404);
    assert.equal((await get(`${base}${qa}`)).status === 200, false);
    // O dono do workspace não vira responsável da plataforma: a rota da plataforma continua 404 para ele.
    assert.equal((await get('/settings/privacy/incidents', ana.cookie)).status, 404);
    // Guarda do banco: o escopo é imutável e o incidente não se apaga.
    await assert.rejects(db.query('UPDATE incident SET workspace_id = $2 WHERE code = $1', [second, bia.ws]), /imutáveis/);
    await assert.rejects(db.query('DELETE FROM incident WHERE code = $1', [second]), /não pode ser apagado/);
    // A trilha do workspace (dono) mostra os eventos do incidente; a plataforma não os lista.
    assert.match(await (await get(`/workspace-privacy?workspace=${ana.ws}`, ana.cookie)).text(), /incident\.opened|Incidentes e avisos/);
  } finally { await close(); }
});

test('a CEZBYTE marca workspaces afetados: só os donos desses workspaces veem o aviso e registram a ciência uma vez', { timeout: 90000 }, async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const ana = await register('Ana'); const bia = await register('Bia'); const caio = await register('Caio'); const dan = await register('Dan'); const eva = await register('Eva');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    const opened = await post('/settings/privacy/incidents', { ...incidentFields, title: 'Incidente da plataforma' }, dan.cookie);
    assert.equal(opened.status, 403, 'responsável sem 2FA não abre incidente');
    await enableFactor(db, dan.id);
    const code = codeOf((await post('/settings/privacy/incidents', { ...incidentFields, title: 'Incidente da plataforma' }, dan.cookie)).headers.get('location'));
    const flag = (fields: Record<string, string>, cookie = dan.cookie) => post(`/settings/privacy/incidents/${code}/workspaces`, fields, cookie);
    const message = 'Credenciais de integração podem ter sido expostas; troque as chaves.';
    // Negativos: quem não é responsável, ids ruins, workspace inexistente, mensagem curta ou com dado pessoal.
    assert.equal((await flag({ workspaces: ana.ws, message }, ana.cookie)).status, 404);
    assert.equal((await flag({ workspaces: 'nao-e-uuid', message })).status, 400);
    assert.equal((await flag({ workspaces: '00000000-0000-4000-8000-000000000000', message })).status, 400);
    assert.equal((await flag({ workspaces: ana.ws, message: 'curta' })).status, 400);
    assert.equal((await flag({ workspaces: ana.ws, message: 'Avise fulano@example.test sobre isso' })).status, 400);
    assert.equal((await db.query('SELECT 1 FROM incident_workspace')).rows.length, 0);
    assert.equal((await flag({ workspaces: `${ana.ws}\n${bia.ws}\n${ana.ws}`, message })).status, 303);
    assert.equal((await flag({ workspaces: ana.ws, message })).status, 303, 'repetir não duplica');
    const stored = (await db.query<{ workspace_id: string; due: boolean }>('SELECT workspace_id::text, ack_due_at > flagged_at AS due FROM incident_workspace ORDER BY workspace_id')).rows;
    assert.deepEqual(stored.map(item => item.workspace_id).sort(), [ana.ws, bia.ws].sort());
    assert.ok(stored.every(item => item.due), 'o prazo de ciência fica registrado');
    // A tela do responsável mostra o estado, sem nomes de workspace.
    const officerView = await (await get(`/settings/privacy/incidents/${code}`, dan.cookie)).text();
    assert.match(officerView, new RegExp(ana.ws));
    assert.doesNotMatch(officerView, /Workspace de Ana/);

    const seen = async (who: { cookie: string; ws: string }) => await (await get(`/workspace-privacy?workspace=${who.ws}`, who.cookie)).text();
    const anaPanel = await seen(ana);
    assert.match(anaPanel, new RegExp(code));
    assert.match(anaPanel, /Credenciais de integração/);
    assert.match(anaPanel, /Registrar ciência/);
    // O dono vê o resumo preparado para ele, não a linha do tempo interna nem as decisões da plataforma.
    assert.doesNotMatch(anaPanel, /Prazos de referência para as comunicações|aviso a 2 workspace/);
    assert.match(await (await get('/settings/privacy', ana.cookie)).text(), /Avisos de incidentes nos seus workspaces/);
    // Quem não foi avisado não vê nada; o aviso de um workspace não vaza para o outro dono.
    for (const who of [caio, eva]) {
      assert.doesNotMatch(await seen(who), new RegExp(code));
      assert.doesNotMatch(await (await get('/settings/privacy', who.cookie)).text(), /Avisos de incidentes nos seus workspaces/);
    }
    assert.doesNotMatch(await (await get('/settings/privacy', dan.cookie)).text(), /Avisos de incidentes nos seus workspaces/);
    // Ciência: só o dono do workspace avisado, uma vez; o outro dono não registra a do vizinho.
    const query = (html: string) => html.match(/action="\/workspace-privacy\/notices\/INC-[0-9A-Z-]+\/ack(\?workspace=[0-9a-f-]+&amp;v=[0-9a-f]+)"/)![1].replaceAll('&amp;', '&');
    const qa = query(anaPanel);
    assert.equal((await post(`/workspace-privacy/notices/${code}/ack${qa}`, {}, caio.cookie)).status, 404);
    assert.equal((await post(`/workspace-privacy/notices/${code}/ack?workspace=${ana.ws}`, {}, bia.cookie)).status, 404);
    assert.equal((await get(`/workspace-privacy/notices/${code}/ack${qa}`, ana.cookie)).status, 405);
    assert.equal((await post(`/workspace-privacy/notices/INC-2026-AAAAAAAA/ack${qa}`, {}, ana.cookie)).status, 404, 'código sem aviso');
    assert.equal((await db.query('SELECT 1 FROM incident_workspace WHERE acknowledged_at IS NOT NULL')).rows.length, 0);
    assert.equal((await post(`/workspace-privacy/notices/${code}/ack${qa}`, {}, ana.cookie)).status, 303);
    assert.equal((await post(`/workspace-privacy/notices/${code}/ack${qa}`, {}, ana.cookie)).status, 409);
    const acked = (await db.query<{ workspace_id: string; by: string }>('SELECT workspace_id::text, acknowledged_by::text AS by FROM incident_workspace WHERE acknowledged_at IS NOT NULL')).rows;
    assert.deepEqual(acked, [{ workspace_id: ana.ws, by: ana.id }]);
    assert.match(await seen(ana), /Ciência registrada em/);
    assert.match(await seen(bia), /Registrar ciência/, 'a ciência da Ana não conta para a Bia');
    // O responsável vê quem deu ciência.
    assert.match(await (await get(`/settings/privacy/incidents/${code}`, dan.cookie)).text(), /Sem ciência|Aguardando|<time/);
    // Guardas do banco: linhas do aviso nunca se apagam e só a ciência muda.
    await assert.rejects(db.query('DELETE FROM incident_workspace WHERE workspace_id = $1', [bia.ws]), /não pode ser apagado/);
    await assert.rejects(db.query('UPDATE incident_workspace SET message = $2 WHERE workspace_id = $1', [bia.ws, 'mensagem trocada depois']), /só a ciência/);
    await assert.rejects(db.query('UPDATE incident_workspace SET acknowledged_at = now(), acknowledged_by = $2 WHERE workspace_id = $1', [ana.ws, bia.id]), /já foi registrada/);
    // Incidente de workspace não pode ser marcado como "da plataforma".
    const own = codeOf((await post(`/workspace-privacy/incidents${await scope(get, caio)}`, incidentFields, caio.cookie)).headers.get('location'));
    assert.equal((await post(`/settings/privacy/incidents/${own}/workspaces`, { workspaces: caio.ws, message }, dan.cookie)).status, 404);
  } finally { await close(); }
});

test('prazo de ciência e lista de workspaces têm limites e formato fixos', () => {
  assert.equal(ackBusinessDays({}), 2);
  assert.equal(ackBusinessDays({ TALKBYTE_INCIDENT_ACK_BUSINESS_DAYS: '5' }), 5);
  for (const bad of ['0', '31', 'x', '-1', '']) assert.equal(ackBusinessDays({ TALKBYTE_INCIDENT_ACK_BUSINESS_DAYS: bad }), 2, bad);
  const id = '3f2b8c1e-5a4d-4e7f-9b1a-2c3d4e5f6a7b';
  assert.deepEqual(parseWorkspaceIds(` ${id.toUpperCase()},\n${id} `), [id]);
  assert.throws(() => parseWorkspaceIds(''), /ao menos um/);
  assert.throws(() => parseWorkspaceIds(`${id} 123`), /inválido/);
  assert.throws(() => parseWorkspaceIds(Array.from({ length: 51 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`).join(' ')), /No máximo 50/);
});
