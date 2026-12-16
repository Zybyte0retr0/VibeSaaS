import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { addBusinessDays, exportSchema, noticeAttention, noticeBusinessDays, type IncidentRow } from '../apps/web/src/incidents.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Registro de incidentes (LGPD, seção 13; migração 1041). Contas e dados sintéticos, PGlite. Inclui a simulação de um incidente fictício
// do começo ao fim, pelo HTTP, como o responsável faria.
const passphrase = 'test-only-passphrase';
const holderMail = 'titular-afetado@example.test';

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
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie, id: row.id };
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); delete process.env.TALKBYTE_PRIVACY_OFFICERS; };
  return { db, post, get, register, close };
}
const codeOf = (location: string | null) => location!.match(/INC-\d{4}-[A-Z0-9]{8}/)![0];
const brasilia = (offsetHours: number) => {
  const date = new Date(Date.now() + offsetHours * 3_600_000 - 3 * 3_600_000);
  return date.toISOString().slice(0, 16).replace('T', ' ');
};

test('prazos: dias úteis pulam fim de semana e a configuração tem limites', () => {
  const friday = new Date('2026-12-18T13:00:00Z');
  assert.equal(addBusinessDays(friday, 3).toISOString(), '2026-12-23T13:00:00.000Z');
  assert.equal(addBusinessDays(new Date('2026-12-19T10:00:00Z'), 1).toISOString(), '2026-12-21T10:00:00.000Z');
  assert.equal(noticeBusinessDays({}), 3);
  assert.equal(noticeBusinessDays({ TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS: '5' }), 5);
  for (const bad of ['0', '31', 'x', '-1', '3.5', '']) assert.equal(noticeBusinessDays({ TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS: bad }), 3, bad);
  const base = { status: 'open', anpd_decision: null, anpd_communicated_at: null, anpd_due_at: new Date(Date.now() + 5 * 86_400_000) } as unknown as IncidentRow;
  assert.equal(noticeAttention(base, 'anpd'), 'pending');
  assert.equal(noticeAttention({ ...base, anpd_due_at: new Date(Date.now() + 3_600_000) }, 'anpd'), 'soon');
  assert.equal(noticeAttention({ ...base, anpd_due_at: new Date(Date.now() - 1000) }, 'anpd'), 'overdue');
  assert.equal(noticeAttention({ ...base, anpd_due_at: new Date(Date.now() - 1000), anpd_decision: 'dont_notify' }, 'anpd'), 'done');
  assert.equal(noticeAttention({ ...base, anpd_due_at: new Date(Date.now() - 1000), anpd_decision: 'notify' }, 'anpd'), 'overdue');
  assert.equal(noticeAttention({ ...base, anpd_due_at: new Date(Date.now() - 1000), anpd_decision: 'notify', anpd_communicated_at: new Date() }, 'anpd'), 'done');
});

test('acesso: só responsável com 2FA ativa; nenhuma outra conta lê nem escreve', { timeout: 60000 }, async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const dan = await register('Dan');
    const ana = await register('Ana');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    const open = { title: 'Teste', summary: 'Resumo sintético do incidente.', category: 'other', severity: 'low' };
    assert.equal((await post('/settings/privacy/incidents', open)).status, 401);
    assert.equal((await post('/settings/privacy/incidents', open, ana.cookie)).status, 404);
    assert.equal((await get('/settings/privacy/incidents', ana.cookie)).status, 404);
    assert.equal((await get('/settings/privacy/incidents/INC-2026-AAAAAAAA', ana.cookie)).status, 404);
    // Responsável sem 2FA: bloqueado com a página de ativação; nada é gravado.
    assert.equal((await get('/settings/privacy/incidents', dan.cookie)).status, 403);
    assert.equal((await post('/settings/privacy/incidents', open, dan.cookie)).status, 403);
    assert.equal((await db.query('SELECT 1 FROM incident')).rows.length, 0);
    await enableFactor(db, dan.id);
    const created = await post('/settings/privacy/incidents', open, dan.cookie);
    assert.equal(created.status, 303);
    const code = codeOf(created.headers.get('location'));
    assert.equal((await get(`/settings/privacy/incidents/${code}`, ana.cookie)).status, 404);
    for (const verb of ['classify', 'impact', 'risk', 'containment', 'decide', 'communicated', 'note', 'close', 'export']) {
      assert.equal((await post(`/settings/privacy/incidents/${code}/${verb}`, { severity: 'critical', note: 'Anotação indevida.' }, ana.cookie)).status, 404, verb);
    }
    assert.equal((await db.query("SELECT 1 FROM incident_event WHERE action <> 'opened'")).rows.length, 0);
    // Perde a 2FA: volta a ser bloqueado, na hora.
    await db.query('DELETE FROM account_totp WHERE account_id=$1', [dan.id]);
    assert.equal((await get(`/settings/privacy/incidents/${code}`, dan.cookie)).status, 403);
    assert.equal((await post(`/settings/privacy/incidents/${code}/note`, { note: 'Sem fator.' }, dan.cookie)).status, 403);
    // Perde o papel: 404.
    await enableFactor(db, dan.id);
    delete process.env.TALKBYTE_PRIVACY_OFFICERS;
    assert.equal((await get(`/settings/privacy/incidents/${code}`, dan.cookie)).status, 404);
  } finally { await close(); }
});

test('banco: linha do tempo imutável, incidente sem DELETE, encerrado congelado e restrições coerentes', { timeout: 60000 }, async () => {
  const { db, close } = await setup();
  try {
    const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO incident (code, title, summary, category, severity, detected_at, opened_by, anpd_due_at, holders_due_at)
      VALUES ('INC-2026-ABCDEFGH', 'Teste', 'Resumo sintético longo.', 'other', 'low', now(), gen_random_uuid(), now(), now()) RETURNING id::text`);
    await db.query("INSERT INTO incident_event (incident_id, actor_id, action) VALUES ($1, gen_random_uuid(), 'opened')", [row.id]);
    await assert.rejects(db.query('UPDATE incident_event SET detail = $1', ['x']), /imutável/);
    await assert.rejects(db.query('DELETE FROM incident_event'), /imutável/);
    await assert.rejects(db.query('DELETE FROM incident'), /guarda mínima/);
    await assert.rejects(db.query("UPDATE incident SET code = 'INC-2026-ZZZZZZZZ'"), /imutáveis/);
    await assert.rejects(db.query("UPDATE incident SET anpd_due_at = now() + interval '30 days'"), /imutáveis/);
    await assert.rejects(db.query("UPDATE incident SET anpd_decision = 'dont_notify'"), /check/i, 'não comunicar exige justificativa');
    await assert.rejects(db.query("UPDATE incident SET anpd_communicated_at = now()"), /check/i, 'comunicação exige decisão de comunicar');
    await assert.rejects(db.query("UPDATE incident SET data_categories = ARRAY['inventada']"), /check/i);
    await assert.rejects(db.query("UPDATE incident SET status = 'closed', closed_at = now()"), /check/i, 'não encerra sem os pré-requisitos');
    await assert.rejects(db.query("INSERT INTO incident_event (incident_id, actor_id, action) VALUES ($1, gen_random_uuid(), 'inventada')", [row.id]), /check/i);
    assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1041')).rows.length, 1);
  } finally { await close(); }
});

test('guarda de 5 anos: a retenção da fase 2 nunca apaga incidentes, nem com todos os prazos no mínimo', { timeout: 60000 }, async () => {
  const { db, close } = await setup();
  try {
    const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO incident (code, title, summary, category, severity, status, detected_at, opened_at, opened_by, anpd_due_at, holders_due_at,
      risk_relevant, containment, anpd_decision, anpd_reason, holders_decision, holders_reason, lessons, closed_at)
      VALUES ('INC-2019-ABCDEFGH', 'Antigo', 'Incidente antigo sintético.', 'other', 'low', 'closed', now() - interval '6 years', now() - interval '6 years', gen_random_uuid(),
      now() - interval '6 years', now() - interval '6 years', false, 'contained', 'dont_notify', 'Sem risco relevante.', 'dont_notify', 'Sem risco relevante.', 'Lições sintéticas.', now() - interval '6 years')
      RETURNING id::text`);
    await db.query("INSERT INTO incident_event (incident_id, actor_id, action, at) VALUES ($1, gen_random_uuid(), 'opened', now() - interval '6 years')", [row.id]);
    const minimal = {
      TALKBYTE_RETENTION_LOGIN_CHALLENGE_HOURS: '1', TALKBYTE_RETENTION_TRUSTED_DEVICE_GRACE_DAYS: '1', TALKBYTE_RETENTION_CODE_MISS_DAYS: '1',
      TALKBYTE_RETENTION_TRACKING_CODE_DAYS: '30', TALKBYTE_RETENTION_REQUEST_TEXT_DAYS: '365', TALKBYTE_RETENTION_AUDIT_DAYS: '180',
      TALKBYTE_RETENTION_AUDIT_TRAIL_DAYS: '180', TALKBYTE_RETENTION_FEED_IMPORT_DAYS: '30', TALKBYTE_RETENTION_FEED_ENTRY_DAYS: '90', TALKBYTE_RETENTION_RUN_LOG_DAYS: '90'
    };
    for (let round = 0; round < 2; round++) await runRetention(db, minimal);
    assert.equal((await db.query('SELECT 1 FROM incident')).rows.length, 1);
    assert.equal((await db.query('SELECT 1 FROM incident_event')).rows.length, 1);
    // Mesmo a variável de retenção da trilha usada pelo job não libera DELETE nas tabelas de incidente.
    await assert.rejects(db.query("SELECT set_config('talkbyte.audit_retention', 'on', false)").then(() => db.query('DELETE FROM incident_event')), /imutável/);
    await assert.rejects(db.query('DELETE FROM incident'), /guarda mínima/);
  } finally { await close(); }
});

test('simulação: incidente fictício do começo ao fim, com prazos, decisões, encerramento e exportação', { timeout: 120000 }, async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const dan = await register('Dan');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    await enableFactor(db, dan.id);
    const at = (code: string, verb = '') => `/settings/privacy/incidents/${code}${verb}`;
    // Texto com dado pessoal é recusado (e nada é gravado).
    for (const summary of [`Vazamento do e-mail ${holderMail} na lista`, 'Titular com CPF 123.456.789-09 exposto', 'Ligar para (11) 91234-5678 sobre o caso']) {
      const refused = await post('/settings/privacy/incidents', { title: 'Vazamento', summary, category: 'data_exposure', severity: 'high' }, dan.cookie);
      assert.equal(refused.status, 400);
      assert.match(await refused.text(), /não registre dados pessoais/);
    }
    assert.equal((await post('/settings/privacy/incidents', { title: 'x', summary: 'curto', category: 'other', severity: 'low' }, dan.cookie)).status, 400);
    assert.equal((await post('/settings/privacy/incidents', { title: 'Vazamento', summary: 'Resumo longo o bastante.', category: 'inventada', severity: 'low' }, dan.cookie)).status, 400);
    assert.equal((await post('/settings/privacy/incidents', { title: 'Vazamento', summary: 'Resumo longo o bastante.', category: 'other', severity: 'low', detected: '2026-02-31 10:00' }, dan.cookie)).status, 400);
    assert.equal((await post('/settings/privacy/incidents', { title: 'Vazamento', summary: 'Resumo longo o bastante.', category: 'other', severity: 'low', detected: brasilia(48) }, dan.cookie)).status, 400, 'futuro');
    assert.equal((await db.query('SELECT 1 FROM incident')).rows.length, 0);

    // 1. Abertura: ciência há 10 dias, então os prazos de 3 dias úteis já venceram e o painel alerta.
    const opened = await post('/settings/privacy/incidents', { title: 'Lista de contatos exposta em exercício', category: 'data_exposure', severity: 'medium',
      summary: 'Exercício de simulação: um arquivo de apoio com contatos ficou acessível por engano por algumas horas.', detected: brasilia(-240) }, dan.cookie);
    assert.equal(opened.status, 303);
    const code = codeOf(opened.headers.get('location'));
    const { rows: [fresh] } = await db.query<{ days: number }>('SELECT round(extract(epoch FROM anpd_due_at - detected_at)/86400)::int AS days FROM incident WHERE code=$1', [code]);
    assert.ok(fresh.days >= 3 && fresh.days <= 5, 'prazo de referência de 3 dias úteis');
    const center = await (await get('/settings/privacy', dan.cookie)).text();
    assert.match(center, /1 aberto\(s\)/);
    assert.match(center, /2 comunicação\(ões\) vencida\(s\)/);
    const detail = await (await get(at(code), dan.cookie)).text();
    assert.match(detail, /VENCIDO \(decisão pendente\)/);

    // 2. Encerrar cedo é recusado e lista o que falta.
    const early = await post(at(code, '/close'), { lessons: 'Tentativa precoce de encerramento.' }, dan.cookie);
    assert.equal(early.status, 409);
    const earlyText = await early.text();
    assert.match(earlyText, /avaliação de risco/);
    assert.match(earlyText, /contenção concluída/);
    // Decidir antes de avaliar o risco também.
    assert.equal((await post(at(code, '/decide'), { notice: 'anpd', decision: 'notify' }, dan.cookie)).status, 409);

    // 3. Classificação, dados e titulares (categorias e contagem), risco, contenção.
    assert.equal((await post(at(code, '/classify'), { severity: 'high', category: 'unauthorized_access' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/impact'), { categories: ['contact', 'usage'], count: '12', basis: 'estimate' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/impact'), { categories: ['contact'], count: '', basis: 'estimate' }, dan.cookie)).status, 400);
    assert.equal((await post(at(code, '/impact'), { categories: ['inventada'], count: '1', basis: 'exact' }, dan.cookie)).status, 400);
    assert.equal((await post(at(code, '/risk'), { criteria: ['crit_authentication'], relevant: 'yes', notes: `Contatos de ${holderMail}` }, dan.cookie)).status, 400);
    assert.equal((await post(at(code, '/risk'), { criteria: ['crit_authentication', 'crit_large_scale'], relevant: 'yes', notes: 'Dados de contato e uso expostos; possível phishing.' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/containment'), { state: 'contained', note: 'Arquivo removido do acesso público e links revogados.' }, dan.cookie)).status, 303);

    // 4. Decisões: não comunicar exige justificativa; comunicar à ANPD e aos titulares exige registrar o envio.
    assert.equal((await post(at(code, '/decide'), { notice: 'holders', decision: 'dont_notify', reason: '' }, dan.cookie)).status, 400);
    assert.equal((await post(at(code, '/decide'), { notice: 'holders', decision: 'dont_notify', reason: 'Avaliação inicial: sem dano relevante.' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/communicated'), { notice: 'holders', reference: 'x' }, dan.cookie)).status, 409, 'não decidiu comunicar');
    assert.equal((await post(at(code, '/decide'), { notice: 'holders', decision: 'notify', reason: 'Revisão: o risco foi considerado relevante.' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/decide'), { notice: 'anpd', decision: 'notify' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/close'), { lessons: 'Ainda faltam as comunicações.' }, dan.cookie)).status, 409);
    assert.equal((await post(at(code, '/communicated'), { notice: 'anpd', reference: 'protocolo-fake-001' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/communicated'), { notice: 'anpd', reference: 'outra' }, dan.cookie)).status, 409, 'só uma vez');
    assert.equal((await post(at(code, '/communicated'), { notice: 'holders' }, dan.cookie)).status, 303);
    assert.equal((await post(at(code, '/decide'), { notice: 'anpd', decision: 'dont_notify', reason: 'Mudança tardia indevida.' }, dan.cookie)).status, 409, 'já comunicado');
    assert.equal((await post(at(code, '/note'), { note: 'Equipe revisou os acessos ao arquivo de apoio.' }, dan.cookie)).status, 303);
    const afterNotices = await (await get('/settings/privacy', dan.cookie)).text();
    assert.match(afterNotices, /0 comunicação\(ões\) vencida\(s\)/);

    // 5. Encerramento com lições; depois nada muda.
    assert.equal((await post(at(code, '/close'), { lessons: 'curto' }, dan.cookie)).status, 400);
    assert.equal((await post(at(code, '/close'), { lessons: 'Revisar a publicação de arquivos de apoio e exigir revisão em dupla.' }, dan.cookie)).status, 303);
    for (const [verb, fields] of [['classify', { severity: 'low', category: 'other' }], ['note', { note: 'Nota tardia.' }], ['close', { lessons: 'Segunda vez.' }]] as const) {
      assert.equal((await post(at(code, `/${verb}`), fields, dan.cookie)).status, 409, verb);
    }
    await assert.rejects(db.query("UPDATE incident SET severity = 'low' WHERE code = $1", [code]), /encerrado é imutável/);
    assert.equal((await get('/settings/privacy', dan.cookie).then(response => response.text())).includes('0 aberto(s)'), true);

    // 6. Exportação em JSON para envio manual: sem dados pessoais e com a linha do tempo completa (o próprio export entra nela).
    const exported = await post(at(code, '/export'), {}, dan.cookie);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-disposition') ?? '', new RegExp(`attachment; filename="${code}\\.json"`));
    const raw = await exported.text();
    const data = JSON.parse(raw);
    assert.equal(data.schema, exportSchema);
    assert.equal(data.incident.code, code);
    assert.equal(data.incident.status, 'closed');
    assert.equal(data.incident.holders_count, 12);
    assert.deepEqual(data.incident.data_categories, ['contact', 'usage']);
    assert.equal(data.incident.risk.relevant, true);
    assert.equal(data.incident.risk.criteria.crit_large_scale, true);
    assert.equal(data.incident.anpd.decision, 'notify');
    assert.equal(data.incident.anpd.reference, 'protocolo-fake-001');
    assert.equal(data.incident.holders.decision, 'notify');
    assert.match(data.incident.lessons, /Revisar a publicação/);
    assert.deepEqual(data.timeline.map((event: { action: string }) => event.action),
      ['opened', 'classified', 'impact', 'risk', 'containment', 'decision', 'decision', 'decision', 'communicated', 'communicated', 'note', 'closed', 'exported']);
    for (const text of [holderMail, dan.cookie.split('=')[1], passphrase, 'dan@example.test']) assert.ok(!raw.includes(text), 'exportação sem dados pessoais nem credenciais');
    const ids = data.timeline.map((event: { id: string }) => Number(event.id));
    assert.deepEqual(ids, [...ids].sort((a, b) => a - b));

    // 7. A trilha unificada enxerga os eventos do incidente e as consultas do responsável.
    const trail = await (await get('/settings/privacy/audit?action=incident', dan.cookie)).text();
    assert.match(trail, /incident\.exported/);
    assert.match(trail, /incident\.closed/);
    assert.match(trail, /incident\.view/);
    assert.ok(!trail.includes(holderMail));
    // Lista e exibição seguem escapando texto.
    assert.match(await (await get('/settings/privacy/incidents?all=1', dan.cookie)).text(), /Lista de contatos exposta em exercício/);
  } finally { await close(); }
});

test('telas: texto é escapado e a página de incidente não vaza entre abertos e encerrados', { timeout: 60000 }, async () => {
  const { db, post, get, register, close } = await setup();
  try {
    const dan = await register('Dan');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    await enableFactor(db, dan.id);
    const opened = await post('/settings/privacy/incidents', { title: '<script>alert(1)</script>', summary: 'Resumo <b>ousado</b> sem dados pessoais.', category: 'other', severity: 'low' }, dan.cookie);
    const code = codeOf(opened.headers.get('location'));
    const html = await (await get(`/settings/privacy/incidents/${code}`, dan.cookie)).text();
    assert.doesNotMatch(html, /<script>alert|<b>ousado/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal((await get('/settings/privacy/incidents/INC-2026-AAAAAAAA', dan.cookie)).status, 404);
    assert.equal((await get('/settings/privacy/incidents/inc-1', dan.cookie)).status, 404);
    assert.equal((await post(`/settings/privacy/incidents/${code}/inventada`, {}, dan.cookie)).status, 404);
  } finally { await close(); }
});
