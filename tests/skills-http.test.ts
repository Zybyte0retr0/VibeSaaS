import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Contas e skills sintéticas. Fluxo pelas rotas /skills: escape, origem, exportação byte a byte e privacidade.
test('Skills pelas rotas: recusas, escape, exportação idêntica, privacidade, denúncia e limite', { timeout: 90000 }, async () => {
  const previous = { mod: process.env.TALKBYTE_FEED_MODERATORS, limit: process.env.TALKBYTE_SKILLS_PER_HOUR };
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (path: string, body: string, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body, redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const post = (path: string, fields: Record<string, string | string[]>, cookie = '', requestOrigin = origin) => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of Array.isArray(value) ? value : [value]) body.append(key, item);
    return send(path, body.toString(), cookie, requestOrigin);
  };
  const get = (path: string, cookie: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie: response.headers.get('set-cookie')!.split(';')[0], id: row.id };
  }
  const markdown = (name: string, body: string) => `---\nname: ${name}\ndescription: Resumo <b>seguro</b>\n---\n${body}\n`;
  const fields = (body: string, extra: Record<string, string | string[]> = {}) =>
    ({ license: 'MIT', target: ['claude', 'codex'], visibility: 'private', skill_md: body, ...extra });
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const mod = await register('Moderadora');
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    await enableFactor(db, mod.id);
    process.env.TALKBYTE_SKILLS_PER_HOUR = '8';

    assert.equal((await fetch(origin + '/skills', { redirect: 'manual' })).status, 401);
    assert.match(await (await get('/', ana.cookie)).text(), /href="\/skills"/);
    const hostile = '<script>alert(1)</script> "aspas" </pre><img src=x onerror=1>';
    const good = fields(markdown('revisor', hostile), { path: ['ref/guia.md', ''], content: ['# Guia <i>x</i>\nlinha', ''] });
    assert.equal((await post('/skills', good, ana.cookie, 'http://evil.test')).status, 403);

    // Recusas com mensagem e sem criar nada.
    const refusals: [Record<string, string | string[]>, RegExp][] = [
      [{ ...good, license: '' }, /licença/i],
      [{ ...good, license: 'Proprietary' }, /licença/i],
      [{ ...good, target: [] }, /ferramenta/i],
      [{ ...good, path: ['bin/a.exe'], content: ['x'] }, /Extensão/],
      [{ ...good, path: ['../a.md'], content: ['x'] }, /caminho/i],
      [{ ...good, path: ['a\\b.md'], content: ['x'] }, /caminho/i],
      [{ ...good, path: ['.oculto/a.md'], content: ['x'] }, /caminho/i],
      [{ ...good, path: ['a.md', 'A.md'], content: ['x', 'y'] }, /repetido/i],
      [{ ...good, path: ['a.md'], content: ['x\0y'] }, /binário/],
      [{ ...good, skill_md: 'sem frontmatter' }, /frontmatter/],
      [{ ...good, skill_md: '---\nname: x\ndescription: y\nallowed-tools: Bash\n---\n' }, /pré-aprova/],
      [{ ...good, skill_md: '---\nname: x\ndescription: y\nmetadata:\n  a: b\n---\n' }, /metadata/],
      [{ ...good, skill_md: '---\nname: x\ndescription: y\nlicense: Apache-2.0\n---\n' }, /igual à licença/]
    ];
    for (const [data, message] of refusals) {
      const response = await post('/skills', data, ana.cookie);
      assert.equal(response.status, 400, String(message));
      assert.match(await response.text(), message);
    }
    // UTF-8 inválido no corpo bruto.
    const invalid = await send('/skills', 'license=MIT&target=claude&skill_md=%FF%FEabc', ana.cookie);
    assert.equal(invalid.status, 400);
    assert.match(await invalid.text(), /UTF-8/);
    // Corpo acima do limite da rota: 413 (ou conexão encerrada pelo servidor antes de terminar o envio).
    const huge = await fetch(origin + '/skills', {
      method: 'POST', body: 'license=MIT&target=claude&skill_md=' + 'a'.repeat(900_000), redirect: 'manual',
      headers: { Origin: origin, Cookie: ana.cookie, Connection: 'close', 'Content-Type': 'application/x-www-form-urlencoded' }
    }).then(item => item.status, () => 413);
    assert.equal(huge, 413);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM skill')).rows[0].n, 0);

    // Criação, página escapada, exportação idêntica.
    const created = await post('/skills', good, ana.cookie);
    assert.equal(created.status, 303);
    const location = created.headers.get('location')!;
    const id = location.split('/').pop()!;
    const html = await (await get(location, ana.cookie)).text();
    assert.doesNotMatch(html, /<script>alert|<img src=x|<b>seguro/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /<pre[^>]*><code>[^]*&lt;\/pre&gt;&lt;img/);
    const versionHtml = await (await get(`${location}/v/1`, ana.cookie)).text();
    assert.match(versionHtml, /\.claude\/skills\/revisor\//);
    assert.match(versionHtml, /\.agents\/skills\/revisor\//);
    assert.match(versionHtml, /~\/\.claude\/skills\/revisor\/SKILL\.md/);
    assert.match(versionHtml, /Caminho a confirmar no teste do dono/);

    const expected = new Map([['SKILL.md', markdown('revisor', hostile)], ['ref/guia.md', '# Guia <i>x</i>\nlinha']]);
    for (const [path, content] of expected) {
      const raw = await get(`${location}/v/1/raw/${path.split('/').map(encodeURIComponent).join('/')}`, ana.cookie);
      assert.equal(raw.status, 200);
      assert.equal(raw.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
      assert.match(raw.headers.get('content-disposition')!, /^attachment; filename="[A-Za-z0-9._-]+"$/);
      const bytes = Buffer.from(await raw.arrayBuffer());
      assert.equal(Buffer.compare(bytes, Buffer.from(content, 'utf8')), 0);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), createHash('sha256').update(content).digest('hex'));
    }
    const manifest = await get(`${location}/v/1/manifest.json`, ana.cookie);
    assert.equal(manifest.headers.get('content-type'), 'text/plain; charset=utf-8');
    const parsed = JSON.parse(await manifest.text());
    assert.equal(parsed.files.length, 2);
    assert.equal(parsed.files[0].sha256, createHash('sha256').update(expected.get('SKILL.md')!).digest('hex'));
    for (const bad of ['v/1/raw/inexistente.md', 'v/1/raw/..%2fSKILL.md', 'v/1/raw/%E0%A4%A', 'v/2/manifest.json', 'v/0', 'v/x']) {
      assert.equal((await get(`${location}/${bad}`, ana.cookie)).status, 404, bad);
    }

    // Privacidade: privada, depois link, depois pública; outra conta recebe sempre 404.
    for (const path of [location, `${location}/v/1`, `${location}/v/1/manifest.json`, `${location}/v/1/raw/SKILL.md`, `${location}/diff?from=1&to=1`]) {
      assert.equal((await get(path, beto.cookie)).status, 404, path);
    }
    assert.equal((await get('/skills/00000000-0000-4000-8000-000000000000', beto.cookie)).status, 404);
    assert.doesNotMatch(await (await get('/skills', beto.cookie)).text(), /data-skill=/);
    assert.equal((await post(`/skills/${id}/visibility`, { visibility: 'public' }, beto.cookie)).status, 404);
    assert.equal((await post(`/skills/${id}/versions`, good, beto.cookie)).status, 404);
    assert.equal((await post(`/skills/${id}/remove`, {}, beto.cookie)).status, 404);
    assert.equal((await post(`/skills/${id}/visibility`, { visibility: 'link' }, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post(`/skills/${id}/visibility`, { visibility: 'link' }, ana.cookie)).status, 303);
    assert.equal((await get(`${location}/v/1/raw/SKILL.md`, beto.cookie)).status, 200);
    assert.doesNotMatch(await (await get('/skills', beto.cookie)).text(), /data-skill=/);
    assert.equal((await post(`/skills/${id}/visibility`, { visibility: 'público' }, ana.cookie)).status, 400);
    assert.equal((await post(`/skills/${id}/visibility`, { visibility: 'public' }, ana.cookie)).status, 303);
    const catalog = await (await get('/skills?q=REVISOR&tool=codex', beto.cookie)).text();
    assert.match(catalog, new RegExp(`data-skill="${id}"`));
    assert.doesNotMatch(await (await get('/skills?q=nada-assim', beto.cookie)).text(), /data-skill=/);
    assert.doesNotMatch(await (await get('/skills?q=%25', beto.cookie)).text(), /data-skill=/);

    // Nova versão pela página (formulário do dono) e diferença; versão 1 intacta.
    const owner = await (await get(location, ana.cookie)).text();
    assert.match(owner, /Nova versão/);
    assert.doesNotMatch(await (await get(location, beto.cookie)).text(), /Nova versão/);
    const second = fields(markdown('revisor', 'corpo novo'), { visibility: 'public' });
    assert.equal((await post(`/skills/${id}/versions`, { ...second, license: '' }, ana.cookie)).status, 400);
    assert.equal((await post(`/skills/${id}/versions`, { ...second, skill_md: markdown('trocado', 'x') }, ana.cookie)).status, 400);
    assert.equal((await post(`/skills/${id}/versions`, second, ana.cookie)).status, 303);
    const raw1 = Buffer.from(await (await get(`${location}/v/1/raw/SKILL.md`, beto.cookie)).arrayBuffer());
    assert.equal(raw1.toString('utf8'), markdown('revisor', hostile));
    assert.equal(Buffer.from(await (await get(`${location}/v/2/raw/SKILL.md`, beto.cookie)).arrayBuffer()).toString('utf8'), markdown('revisor', 'corpo novo'));
    assert.equal((await get(`${location}/v/2/raw/ref/guia.md`, beto.cookie)).status, 404);
    const diff = await (await get(`${location}/diff?from=1&to=2`, beto.cookie)).text();
    assert.match(diff, /ref\/guia\.md<\/code> · removido/);
    assert.match(diff, /\+ corpo novo/);
    assert.doesNotMatch(diff, /<script>alert/);

    // Denúncia e moderação.
    assert.equal((await post(`/skills/${id}/report`, { reason: 'spam' }, ana.cookie)).status, 400);
    assert.equal((await post(`/skills/${id}/report`, { reason: 'tédio' }, beto.cookie)).status, 400);
    assert.equal((await post(`/skills/${id}/report`, { reason: 'spam' }, beto.cookie)).status, 303);
    assert.equal((await get('/skills/moderation', beto.cookie)).status, 404);
    const queue = await (await get('/skills/moderation', mod.cookie)).text();
    const report = queue.match(/\/skills\/moderation\/([0-9a-f-]{36})/)![1];
    assert.equal((await post(`/skills/moderation/${report}`, { decision: 'remove' }, beto.cookie)).status, 403);
    assert.equal((await post(`/skills/moderation/${report}`, { decision: 'remove' }, mod.cookie)).status, 303);
    assert.equal((await get(location, beto.cookie)).status, 404);
    assert.equal((await get(location, ana.cookie)).status, 404);

    // Limite por hora (8): 2 versões já contaram; concorrência não passa do teto e responde 429 com Retry-After.
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      post('/skills', fields(markdown(`lote-${index}`, 'x')), ana.cookie)));
    assert.equal(results.filter(item => item.status === 303).length, 6);
    const limited = results.filter(item => item.status === 429);
    assert.equal(limited.length, 6);
    assert.ok(Number(limited[0].headers.get('retry-after')) >= 1);
  } finally {
    if (previous.mod === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = previous.mod;
    if (previous.limit === undefined) delete process.env.TALKBYTE_SKILLS_PER_HOUR; else process.env.TALKBYTE_SKILLS_PER_HOUR = previous.limit;
    server.close();
    await db.close();
  }
});
