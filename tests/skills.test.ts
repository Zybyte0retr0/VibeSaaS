import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { enableFactor } from './lifecycle-seed.ts';
import {
  SkillError, addVersion, checkFiles, createSkill, decideSkillReport, diffVersions, getSkill, getVersion, listCatalog, manifestOf,
  packageHash, parseFrontmatter, removeSkill, reportSkill, setVisibility, skillReports, type SkillFileInput, type SkillInput
} from '../apps/web/src/skills.ts';

// Contas e skills sintéticas.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'skills_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}
async function person(db: Database, name: string) {
  const { rows: [row] } = await db.query<{ id: string }>(
    "INSERT INTO account (name, email, password) VALUES ($1,$2,'fixture') RETURNING id", [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`]);
  return { id: row.id, token: await createSession(db, row.id, 'totp') };
}

const skillMd = (name = 'revisor', body = 'Revise o código.') => `---\nname: ${name}\ndescription: "Revisa código com cuidado"\n---\n# ${name}\n${body}\n`;
const input = (extra: Partial<SkillInput> = {}, files: SkillFileInput[] = [{ path: 'SKILL.md', content: skillMd() }]): SkillInput =>
  ({ files, license: 'MIT', targets: ['claude', 'codex'], ...extra });
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => error instanceof SkillError && error.status === status);
}
function bad(files: SkillFileInput[]) {
  assert.throws(() => checkFiles(files), (error: unknown) => error instanceof SkillError && error.status === 400);
}
const md = (path: string, content = 'x'): SkillFileInput => ({ path, content });
const base: SkillFileInput = md('SKILL.md', skillMd());

test('validação: binário, UTF-8, extensão, caminhos, limites e duplicatas', () => {
  assert.equal(checkFiles([base, md('ref/guia.md'), md('dados.json', '{}')]).length, 3);
  bad([base, md('a.md', 'x\0y')]);
  bad([base, md('a.md', 'x\x01y')]);
  bad([base, { path: 'a.md', content: new Uint8Array([0xff, 0xfe, 0x41]) }]);
  bad([base, { path: 'a.md', content: '\ud800' }]);
  bad([base, md('a.md', 'tem � aqui')]);
  for (const path of ['a.exe', 'a.png', 'a.sh', 'a.py', 'a', 'a.md.exe', '.md']) bad([base, md(path)]);
  for (const path of ['../a.md', 'a/../b.md', '/etc/a.md', 'a\\b.md', '.oculto/a.md', 'a/.git.md', 'a//b.md', 'a/b/c/d/e.md', 'a b.md', 'á.md', 'a.md/', ''.padEnd(130, 'a') + '.md']) {
    bad([base, md(path)]);
  }
  bad([base, md('Guia.md'), md('guia.md')]);
  bad([base, md('skill.md')]);
  bad([md('outro.md')]);
  bad([base, md('grande.md', 'x'.repeat(65_537))]);
  bad([base, ...Array.from({ length: 5 }, (_, index) => md(`g${index}.md`, 'x'.repeat(60_000)))]);
  bad([base, ...Array.from({ length: 20 }, (_, index) => md(`f${index}.md`))]);
  bad([]);
  assert.equal(checkFiles([base, md('vazio.md', '')]).length, 2);
  const [first] = checkFiles([{ path: 'SKILL.md', content: 'é' + skillMd() }]);
  assert.equal(first.size, Buffer.byteLength('é' + skillMd()));
  assert.equal(first.sha256, sha('é' + skillMd()));
});

test('frontmatter estrito', () => {
  assert.deepEqual(parseFrontmatter(skillMd('a-b1')), { name: 'a-b1', description: 'Revisa código com cuidado', license: undefined, compatibility: undefined });
  assert.deepEqual(parseFrontmatter("---\nname: x\ndescription: 'um dois'\n---\n"), { name: 'x', description: 'um dois', license: undefined, compatibility: undefined });
  assert.deepEqual(parseFrontmatter('---\r\nname: x\r\ndescription: y\r\n---\r\ncorpo'), { name: 'x', description: 'y', license: undefined, compatibility: undefined });
  const failures = ['sem frontmatter', '---\nname: x\n', '---\nname: X\ndescription: y\n---', '---\nname: ' + 'a'.repeat(65) + '\ndescription: y\n---',
    '---\nname: x\n---', '---\nname: x\ndescription:\n---', '---\nname: x\ndescription: ' + 'y'.repeat(1025) + '\n---',
    '---\nname: x\ndescription: y\nallowed-tools: Bash\n---', '---\nname: x\ndescription: y\nmetadata:\n  a: b\n---',
    '---\nname: x\ndescription: y\ncompatibility: ' + 'z'.repeat(501) + '\n---', '---\nname: x\ndescription: y\ncompatibility:\n---', '---\nname: x\ndescription: y\nlicense:\n---', '---\nname: x\nname: y\ndescription: z\n---', '---\nname: x\ndescription: |\n  bloco\n---',
    '---\nname: x\ndescription: [a, b]\n---', '---\nname: x\ndescription: "aberto\n---', '---\nname: x\ndescription: y\n  continuação\n---', '---\nname: a_b\ndescription: y\n---'];
  const parsed = parseFrontmatter('---\nname: x\ndescription: y\nlicense: MIT\ncompatibility: "Precisa de git"\n---\n');
  assert.deepEqual(parsed, { name: 'x', description: 'y', license: 'MIT', compatibility: 'Precisa de git' });
  assert.throws(() => parseFrontmatter('---\nname: x\ndescription: y\nallowed-tools: Bash\n---'), /pré-aprova/);
  assert.throws(() => parseFrontmatter('---\nname: x\ndescription: y\nmetadata:\n  a: b\n---'), /mapa aninhado/);
  for (const value of failures) assert.throws(() => parseFrontmatter(value), SkillError, value);
});

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: 1019 cria tabelas vazias e restrições fechadas`, { skip }, async () => {
    const { db, close } = await open();
    try {
      for (const table of ['skill', 'skill_version', 'skill_file', 'skill_report']) {
        assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0);
      }
      const a = await person(db, 'Ana');
      const insert = (license: string, targets: string, visibility = 'private', slug = 'x') => db.query(
        `INSERT INTO skill (owner_id, slug, description, license, targets, visibility) VALUES ($1,$2,'d',$3,${targets},$4)`, [a.id, slug, license, visibility]);
      await assert.rejects(insert('Proprietary', "ARRAY['claude']"));
      await assert.rejects(insert('MIT', "ARRAY['cursor']"));
      await assert.rejects(insert('MIT', "ARRAY[]::text[]"));
      await assert.rejects(insert('MIT', "ARRAY['claude']", 'todos'));
      await assert.rejects(insert('MIT', "ARRAY['claude']", 'private', 'Maiúscula'));
      await insert('MIT', "ARRAY['claude','codex']");
      await assert.rejects(insert('MIT', "ARRAY['claude']"), /skill_owner_slug|unique|duplicate/i);
      await rejects(createSkill(db, a.id, a.token, input({ license: '' })), 400);
      await rejects(createSkill(db, a.id, a.token, input({ license: 'Proprietary' })), 400);
      await rejects(createSkill(db, a.id, a.token, input({ targets: [] })), 400);
      await rejects(createSkill(db, a.id, a.token, input({ targets: ['cursor'] })), 400);
      await rejects(createSkill(db, a.id, a.token, input({ visibility: 'todos' })), 400);
      const withLicense = (license: string) => [{ path: 'SKILL.md', content: `---\nname: lic\ndescription: d\nlicense: ${license}\ncompatibility: precisa de git\n---\ncorpo` }];
      await rejects(createSkill(db, a.id, a.token, input({}, withLicense('Apache-2.0'))), 400);
      await createSkill(db, a.id, a.token, input({}, withLicense('MIT')));
      await rejects(createSkill(db, a.id, 'x'.repeat(43), input()), 403);
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM skill_version')).rows[0].n, 1);
    } finally { await close(); }
  });

  test(`${label}: versões imutáveis, hashes, exportação byte a byte, privacidade e diferença`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      const beto = await person(db, 'Beto');
      const unicode = 'Olá ✓ — "aspas" <b>tag</b>\r\nlinha CRLF\n';
      const files = [{ path: 'SKILL.md', content: skillMd('revisor', unicode) }, { path: 'ref/guia.md', content: '# Guia\nUm\n' }, { path: 'dados.json', content: '{"a":1}' }];
      const id = await createSkill(db, ana.id, ana.token, input({}, files));
      const v1 = (await getVersion(db, ana.id, id, '1'))!;
      assert.equal(v1.files.length, 3);
      assert.deepEqual(v1.files.map(file => file.path), checkFiles(files).map(file => file.path));
      for (const file of files) {
        const stored = v1.files.find(item => item.path === file.path)!;
        assert.equal(stored.content, file.content);
        assert.equal(Buffer.compare(Buffer.from(stored.content, 'utf8'), Buffer.from(file.content, 'utf8')), 0);
        assert.equal(stored.sha256, sha(file.content));
        assert.equal(stored.size, Buffer.byteLength(file.content));
      }
      assert.equal(v1.sha256, packageHash(v1.files));
      const manifest = JSON.parse(manifestOf(v1));
      assert.equal(manifest.sha256, v1.sha256);
      assert.deepEqual(manifest.files.map((item: { path: string }) => item.path), ['SKILL.md', 'dados.json', 'ref/guia.md']);
      assert.equal(manifest.files[0].sha256, sha(files[0].content));

      // Nova versão: acrescenta, não altera a anterior e mantém o nome.
      const second = [{ path: 'SKILL.md', content: skillMd('revisor', 'Novo corpo.') }, { path: 'ref/guia.md', content: '# Guia\nUm\nDois\n' }];
      assert.equal(await addVersion(db, ana.id, ana.token, id, input({ license: 'Apache-2.0', targets: ['claude'] }, second)), 2);
      const again = (await getVersion(db, ana.id, id, '1'))!;
      assert.deepEqual(again.files, v1.files);
      assert.equal(again.sha256, v1.sha256);
      assert.equal(again.license, 'MIT');
      const v2 = (await getVersion(db, ana.id, id, '2'))!;
      assert.equal(v2.license, 'Apache-2.0');
      assert.deepEqual(v2.targets, ['claude']);
      assert.equal((await getSkill(db, ana.id, id))!.skill.latest_version, 2);
      assert.equal(await getVersion(db, ana.id, id, '3'), undefined);
      assert.equal(await getVersion(db, ana.id, id, '0'), undefined);
      await rejects(addVersion(db, ana.id, ana.token, id, input({}, [{ path: 'SKILL.md', content: skillMd('outro-nome') }])), 400);
      await rejects(addVersion(db, beto.id, beto.token, id, input({}, second)), 404);
      await rejects(addVersion(db, ana.id, ana.token, id, input({ license: '' }, second)), 400);

      // Hash alterado ou atualização recusados pelo banco.
      await assert.rejects(db.query("UPDATE skill_file SET content='adulterado' WHERE path='SKILL.md'"), /imut/i);
      await assert.rejects(db.query("UPDATE skill_version SET sha256=$1", ['0'.repeat(64)]), /imut/i);
      await assert.rejects(db.query("UPDATE skill_version SET sha256='curto'"));
      assert.equal((await getVersion(db, ana.id, id, '1'))!.sha256, v1.sha256);

      // Diferença.
      const diff = diffVersions(v1.files, v2.files);
      assert.deepEqual(diff.map(item => [item.path, item.status]), [['SKILL.md', 'alterado'], ['dados.json', 'removido'], ['ref/guia.md', 'alterado']]);
      assert.ok(diff[2].lines.some(line => line.kind === '+' && line.text === 'Dois'));
      assert.ok(diff[2].lines.some(line => line.kind === ' ' && line.text === 'Um'));

      // Privacidade: privada só do autor, com o mesmo 404 de uma skill inexistente.
      assert.equal(await getSkill(db, beto.id, id), undefined);
      assert.equal(await getVersion(db, beto.id, id, '1'), undefined);
      assert.equal(await getSkill(db, beto.id, '00000000-0000-4000-8000-000000000000'), undefined);
      assert.equal(await getSkill(db, beto.id, 'lixo'), undefined);
      assert.deepEqual(await listCatalog(db, beto.id), []);
      await rejects(setVisibility(db, beto.id, beto.token, id, 'public'), 404);
      await rejects(setVisibility(db, ana.id, ana.token, id, 'todos'), 400);
      await setVisibility(db, ana.id, ana.token, id, 'link');
      assert.equal((await getVersion(db, beto.id, id, '1'))!.sha256, v1.sha256);
      assert.deepEqual(await listCatalog(db, beto.id), []);
      assert.equal((await listCatalog(db, ana.id, { mine: true })).length, 1);
      await setVisibility(db, ana.id, ana.token, id, 'public');
      assert.equal((await listCatalog(db, beto.id)).length, 1);
      assert.equal((await listCatalog(db, beto.id, { query: 'REVIS', tool: 'claude' })).length, 1);
      assert.equal((await listCatalog(db, beto.id, { query: '%', tool: 'codex' })).length, 0);
      assert.equal((await listCatalog(db, beto.id, { query: 'revisa' })).length, 1);
      assert.equal((await listCatalog(db, beto.id, { query: "x' OR 1=1 --" })).length, 0);

      // Nome repetido, remoção pelo autor e reutilização do nome.
      await rejects(createSkill(db, ana.id, ana.token, input()), 409);
      await rejects(removeSkill(db, beto.id, beto.token, id), 404);
      await removeSkill(db, ana.id, ana.token, id);
      assert.equal(await getSkill(db, ana.id, id), undefined);
      assert.deepEqual(await listCatalog(db, beto.id), []);
      await createSkill(db, ana.id, ana.token, input());
    } finally { await close(); }
  });

  test(`${label}: limite por hora concorrente e denúncias`, { skip }, async () => {
    const { db, close } = await open();
    const previous = process.env.TALKBYTE_SKILLS_PER_HOUR;
    const moderators = process.env.TALKBYTE_FEED_MODERATORS;
    try {
      process.env.TALKBYTE_SKILLS_PER_HOUR = '3';
      const ana = await person(db, 'Ana');
      const beto = await person(db, 'Beto');
      const mod = await person(db, 'Moderadora');
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) =>
        createSkill(db, ana.id, ana.token, input({ visibility: 'public' }, [{ path: 'SKILL.md', content: skillMd(`s${index}`) }]))));
      assert.equal(results.filter(item => item.status === 'fulfilled').length, 3);
      const refused = results.filter(item => item.status === 'rejected');
      assert.equal(refused.length, 5);
      for (const item of refused) {
        assert.ok(item.reason instanceof SkillError && item.reason.status === 429 && (item.reason.retryAfter ?? 0) >= 1);
      }
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM skill_version')).rows[0].n, 3);
      // Nova versão também conta, e apagar não devolve a cota.
      const [{ id }] = (await db.query<{ id: string }>('SELECT id FROM skill LIMIT 1')).rows;
      await rejects(addVersion(db, ana.id, ana.token, id, input({}, [{ path: 'SKILL.md', content: skillMd('s0', 'outra') }])), 429);
      const [mine] = await listCatalog(db, ana.id, { mine: true });
      await removeSkill(db, ana.id, ana.token, mine.id);
      await rejects(createSkill(db, ana.id, ana.token, input()), 429);

      // Denúncia: dono não denuncia a própria, privada não é denunciável, repetir é idempotente, moderação decide.
      const open = (await listCatalog(db, beto.id))[0];
      await rejects(reportSkill(db, ana.id, ana.token, open.id, 'spam'), 400);
      await rejects(reportSkill(db, beto.id, beto.token, open.id, 'tédio'), 400);
      await reportSkill(db, beto.id, beto.token, open.id, 'spam');
      await reportSkill(db, beto.id, beto.token, open.id, 'spam');
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM skill_report')).rows[0].n, 1);
      assert.equal(await skillReports(db, beto.id, beto.token), undefined);
      await rejects(decideSkillReport(db, beto.id, beto.token, 'x', 'remove'), 403);
      const queue = (await skillReports(db, mod.id, mod.token))!;
      assert.equal(queue.length, 1);
      assert.ok(!JSON.stringify(queue).includes(beto.id));
      await rejects(decideSkillReport(db, mod.id, mod.token, queue[0].id, 'banir'), 400);
      await decideSkillReport(db, mod.id, mod.token, queue[0].id, 'remove');
      assert.equal(await getSkill(db, beto.id, open.id), undefined);
      await rejects(decideSkillReport(db, mod.id, mod.token, queue[0].id, 'remove'), 409);
      await rejects(reportSkill(db, beto.id, beto.token, open.id, 'spam'), 404);
    } finally {
      if (previous === undefined) delete process.env.TALKBYTE_SKILLS_PER_HOUR; else process.env.TALKBYTE_SKILLS_PER_HOUR = previous;
      if (moderators === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = moderators;
      await close();
    }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('nada é executado nem gravado em disco pelo módulo de skills', () => {
  for (const file of ['skills.ts', 'skill-views.ts', 'skill-migration.ts']) {
    const source = readFileSync(new URL(`../apps/web/src/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /child_process|node:fs|from 'fs'|\beval\(|new Function|\bspawn\b|\bexec(?:Sync|File)?\(|\bimport\(/, file);
    assert.doesNotMatch(source, /\.query\(\s*`[^`]*\$\{/, file);
  }
});
