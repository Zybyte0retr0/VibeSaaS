// Ensaio de backup/restauração e carga representativa em PostgreSQL local (socket Unix).
// Uso: TALKBYTE_TEST_SOCKET=/caminho/do/socket node scripts/postgres-restore-drill.mjs
// Cria dois bancos descartáveis, gera dados sintéticos, faz pg_dump -Fc, pg_restore, confere tudo e mede carga.
// Saída só no terminal. Dump e bancos ficam em /var/tmp e no cluster e são apagados no fim, mesmo em falha.
// Variáveis: TALKBYTE_DRILL_PROFILE (min|small|medium|large, padrão medium), TALKBYTE_DRILL_SECONDS,
// TALKBYTE_DRILL_CONCURRENCY, TALKBYTE_DRILL_LOAD=0 (pula a carga), TALKBYTE_PG_BIN (pasta do pg_dump),
// TALKBYTE_DRILL_<VOLUME> (ACCOUNTS, MESSAGES, DIRECT_MESSAGES, COMMUNITIES, COMMUNITY_MESSAGES, POSTS, SKILLS).
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { startDirect } from '../apps/web/src/direct.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { createPost, listPosts } from '../apps/web/src/posts.ts';
import { listCommunities } from '../apps/web/src/communities.ts';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

const run = promisify(execFile);
const profiles = {
  min: { accounts: 40, messages: 400, directMessages: 100, communities: 6, communityMessages: 100, posts: 60, skills: 8, seconds: 2, concurrency: 4 },
  small: { accounts: 300, messages: 20000, directMessages: 5000, communities: 30, communityMessages: 5000, posts: 2000, skills: 60, seconds: 5, concurrency: 8 },
  medium: { accounts: 2000, messages: 200000, directMessages: 60000, communities: 200, communityMessages: 60000, posts: 20000, skills: 600, seconds: 15, concurrency: 8 },
  large: { accounts: 10000, messages: 1000000, directMessages: 300000, communities: 600, communityMessages: 300000, posts: 100000, skills: 3000, seconds: 30, concurrency: 8 }
};
const names = { accounts: 'ACCOUNTS', messages: 'MESSAGES', directMessages: 'DIRECT_MESSAGES', communities: 'COMMUNITIES',
  communityMessages: 'COMMUNITY_MESSAGES', posts: 'POSTS', skills: 'SKILLS', seconds: 'SECONDS', concurrency: 'CONCURRENCY' };

function configure(env) {
  const profile = env.TALKBYTE_DRILL_PROFILE ?? 'medium';
  if (!Object.hasOwn(profiles, profile)) throw new Error('Perfil inválido: use min, small, medium ou large.');
  const volume = { ...profiles[profile] };
  for (const [key, suffix] of Object.entries(names)) {
    const raw = env[`TALKBYTE_DRILL_${suffix}`];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 5_000_000) throw new Error(`TALKBYTE_DRILL_${suffix} inválido.`);
    volume[key] = value;
  }
  return { profile, volume, load: env.TALKBYTE_DRILL_LOAD !== '0' };
}

function findBinary(name, env) {
  const dirs = [env.TALKBYTE_PG_BIN, ...(env.PATH ?? '').split(':')];
  if (existsSync('/usr/lib/postgresql')) {
    for (const version of readdirSync('/usr/lib/postgresql').sort((a, b) => Number(b) - Number(a))) dirs.push(`/usr/lib/postgresql/${version}/bin`);
  }
  return dirs.filter(Boolean).map(dir => `${dir}/${name}`).find(path => existsSync(path));
}

const quantile = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0;
const ms = value => value.toFixed(1);
const seconds = start => ((performance.now() - start) / 1000).toFixed(1) + ' s';
const say = text => process.stdout.write(text + '\n');
const identifier = /^drill_(src|rst)_[0-9a-f]{8}$/;

// Gera os dados com SQL em lote numa única conexão (tabelas temporárias existem só nela).
async function generate(client, v) {
  const sql = (text, params = []) => client.query(text, params);
  const workspaces = Math.max(2, Math.ceil(v.accounts / 10));
  const channels = workspaces * 3;
  await sql(`CREATE TEMP TABLE drill_acc AS SELECT g AS n, gen_random_uuid() AS id FROM generate_series(1,$1::int) g`, [v.accounts]);
  await sql(`CREATE TEMP TABLE drill_ws AS SELECT g AS n, gen_random_uuid() AS id FROM generate_series(1,$1::int) g`, [workspaces]);
  await sql(`INSERT INTO account (id,email,name,password,discoverable)
    SELECT id, 'drill' || n || '@drill.test', 'Pessoa ' || n || ' ação', 'fixture', n % 3 = 0 FROM drill_acc`);
  await sql(`INSERT INTO workspace (id,owner_id,name) SELECT w.id, a.id, 'Equipe ' || w.n FROM drill_ws w JOIN drill_acc a ON a.n = w.n`);
  await sql('INSERT INTO organization (workspace_id) SELECT id FROM drill_ws');
  await sql(`INSERT INTO membership (workspace_id,account_id,role)
    SELECT DISTINCT ON (w.id, a.id) w.id, a.id,
      CASE WHEN a.n % 25 = 0 THEN 'guest' WHEN a.n % 10 = 0 THEN 'administrator' ELSE 'member' END
    FROM drill_acc a JOIN drill_ws w ON w.n IN (((a.n - 1) % $1::int) + 1, ((a.n * 7) % $1::int) + 1)
    WHERE w.n <> a.n`, [workspaces]);
  await sql(`UPDATE account SET preferred_workspace = w.id FROM drill_acc a JOIN drill_ws w ON w.n = ((a.n - 1) % $1::int) + 1 WHERE account.id = a.id`, [workspaces]);
  await sql(`INSERT INTO channel (workspace_id,name) SELECT w.id, c FROM drill_ws w, unnest(ARRAY['geral','dev','ia']) c`);
  await sql(`CREATE TEMP TABLE drill_chan AS SELECT row_number() OVER (ORDER BY id) AS n, id, workspace_id FROM channel`);
  await sql(`CREATE TEMP TABLE drill_mem AS SELECT workspace_id, account_id,
    row_number() OVER (PARTITION BY workspace_id ORDER BY account_id) AS k, count(*) OVER (PARTITION BY workspace_id) AS cnt
    FROM workspace_access WHERE role <> 'guest'`);
  await sql(`INSERT INTO message (channel_id,author_id,body,created_at)
    SELECT c.id, m.account_id, 'mensagem sintética ' || g || ' — "ok" ''x'' \\ ação', now() - ((($1::int - g) * 2) || ' seconds')::interval
    FROM generate_series(1,$1::int) g JOIN drill_chan c ON c.n = 1 + g % $2::int
    JOIN drill_mem m ON m.workspace_id = c.workspace_id AND m.k = 1 + (g / $2::int) % m.cnt ORDER BY g`, [v.messages, channels]);
  await sql(`INSERT INTO channel_reply (parent_id,author_id,body) SELECT id, author_id, 'resposta ' || id FROM message WHERE id % 20 = 0`);
  await sql(`CREATE TEMP TABLE drill_pair AS
    SELECT row_number() OVER (ORDER BY a.workspace_id, a.account_id) AS n, a.workspace_id,
      LEAST(a.account_id, b.account_id) AS first_id, GREATEST(a.account_id, b.account_id) AS second_id
    FROM drill_mem a JOIN drill_mem b ON b.workspace_id = a.workspace_id AND b.k = a.k % a.cnt + 1 AND b.account_id <> a.account_id`);
  await sql(`INSERT INTO direct_conversation (workspace_id,first_id,second_id)
    SELECT workspace_id, first_id, second_id FROM drill_pair ON CONFLICT DO NOTHING`);
  await sql(`CREATE TEMP TABLE drill_dm AS SELECT row_number() OVER (ORDER BY id) AS n, id, first_id, second_id FROM direct_conversation`);
  await sql(`INSERT INTO direct_message (conversation_id,author_id,body,created_at)
    SELECT d.id, CASE WHEN g % 2 = 0 THEN d.first_id ELSE d.second_id END, 'dm sintética ' || g, now() - ((($1::int - g) * 3) || ' seconds')::interval
    FROM generate_series(1,$1::int) g JOIN drill_dm d ON d.n = 1 + g % (SELECT count(*) FROM drill_dm) ORDER BY g`, [v.directMessages]);
  const topics = ['ia', 'si', 'agi', 'programacao', 'carreira', 'saas', 'ferramentas', 'vagas'];
  await sql(`INSERT INTO community (slug,name,description,topic,language,locale,visibility,owner_id)
    SELECT 'comunidade-' || c.n, 'Comunidade ' || ($2::text[])[1 + c.n % 8] || ' ' || c.n, 'Descrição sintética da comunidade ' || c.n,
      ($2::text[])[1 + c.n % 8], CASE WHEN c.n % 2 = 0 THEN 'TypeScript' ELSE 'Python' END, CASE WHEN c.n % 3 = 0 THEN 'en' ELSE 'pt-BR' END,
      CASE WHEN c.n % 4 = 0 THEN 'approval' ELSE 'public' END, a.id
    FROM generate_series(1,$1::int) c(n) JOIN drill_acc a ON a.n = c.n`, [v.communities, topics]);
  await sql(`INSERT INTO community_room (community_id,name,position) SELECT c.id, r.name, r.position
    FROM community c, (VALUES ('geral',1),('dev',2),('ajuda',3)) r(name, position)`);
  await sql(`INSERT INTO community_member (community_id,account_id,state)
    SELECT DISTINCT ON (c.id, a.id) c.id, a.id, 'active' FROM community c
    JOIN generate_series(0,24) j ON true JOIN drill_acc a ON a.n = 1 + ((substring(c.slug from 12)::int + j * 13) % $1::int)`, [v.accounts]);
  await sql(`INSERT INTO community_member (community_id,account_id,state) SELECT id, owner_id, 'active' FROM community ON CONFLICT DO NOTHING`);
  await sql(`CREATE TEMP TABLE drill_room AS SELECT row_number() OVER (ORDER BY r.id) AS n, r.id, r.community_id FROM community_room r`);
  await sql(`CREATE TEMP TABLE drill_cm AS SELECT community_id, account_id,
    row_number() OVER (PARTITION BY community_id ORDER BY account_id) AS k, count(*) OVER (PARTITION BY community_id) AS cnt
    FROM community_member WHERE state = 'active'`);
  await sql(`INSERT INTO community_message (community_id,room_id,author_id,body,created_at)
    SELECT r.community_id, r.id, m.account_id, 'sala sintética ' || g, now() - ((($1::int - g) * 4) || ' seconds')::interval
    FROM generate_series(1,$1::int) g JOIN drill_room r ON r.n = 1 + g % (SELECT count(*) FROM drill_room)
    JOIN drill_cm m ON m.community_id = r.community_id AND m.k = 1 + (g / 3) % m.cnt ORDER BY g`, [v.communityMessages]);
  await sql(`INSERT INTO post (author_id,topic,body,code_language,code,created_at)
    SELECT a.id, ($2::text[])[1 + g % 8], 'publicação sintética ' || g, CASE WHEN g % 10 = 0 THEN 'typescript' END,
      CASE WHEN g % 10 = 0 THEN 'const x = ' || g || ';' END, now() - ((($1::int - g) * 20) || ' seconds')::interval
    FROM generate_series(1,$1::int) g JOIN drill_acc a ON a.n = 1 + g % $3::int ORDER BY g`, [v.posts, topics, v.accounts]);
  await sql(`CREATE TEMP TABLE drill_post AS SELECT row_number() OVER (ORDER BY id) AS n, id FROM post`);
  await sql(`INSERT INTO post_like (post_id,account_id) SELECT p.id, a.id FROM generate_series(1,$1::int * 2) g
    JOIN drill_post p ON p.n = 1 + g % $1::int JOIN drill_acc a ON a.n = 1 + (g * 31 + g / $1::int) % $2::int ON CONFLICT DO NOTHING`, [v.posts, v.accounts]);
  await sql(`INSERT INTO post_save (post_id,account_id) SELECT p.id, a.id FROM generate_series(1,$1::int) g
    JOIN drill_post p ON p.n = 1 + g % $1::int JOIN drill_acc a ON a.n = 1 + (g * 17) % $2::int ON CONFLICT DO NOTHING`, [v.posts, v.accounts]);
  await sql(`INSERT INTO post_comment (post_id,author_id,body,created_at)
    SELECT p.id, a.id, 'comentário sintético ' || g, now() - ((($1::int - g) * 10) || ' seconds')::interval
    FROM generate_series(1,$1::int) g JOIN drill_post p ON p.n = 1 + g % $1::int JOIN drill_acc a ON a.n = 1 + (g * 13) % $2::int ORDER BY g`, [v.posts, v.accounts]);
  await sql(`INSERT INTO account_follow (follower_id,followed_id) SELECT a.id, b.id FROM drill_acc a
    JOIN drill_acc b ON b.n = 1 + (a.n * 5) % $1::int AND b.n <> a.n ON CONFLICT DO NOTHING`, [v.accounts]);
  await sql(`INSERT INTO feed_entry (account_id,url,title) SELECT a.id, 'https://exemplo.test/' || a.n || '/' || g, 'Item ' || g
    FROM drill_acc a, generate_series(1,3) g`);
  await sql(`INSERT INTO skill (owner_id,slug,description,license,targets,visibility)
    SELECT a.id, 'skill-' || s.n, 'Skill sintética ' || s.n, 'MIT', CASE WHEN s.n % 2 = 0 THEN ARRAY['claude','codex'] ELSE ARRAY['claude'] END,
      CASE WHEN s.n % 5 = 0 THEN 'private' ELSE 'public' END
    FROM generate_series(1,$1::int) s(n) JOIN drill_acc a ON a.n = 1 + s.n % $2::int`, [v.skills, v.accounts]);
  await sql(`INSERT INTO skill_version (skill_id,version,author_id,description,license,targets,sha256,total_bytes)
    SELECT s.id, ver, s.owner_id, s.description, s.license, s.targets, encode(sha256(convert_to(s.slug || ver, 'UTF8')), 'hex'), 300
    FROM skill s, generate_series(1,2) ver`);
  await sql(`UPDATE skill SET latest_version = 2`);
  await sql(`INSERT INTO skill_file (version_id,path,content,size,sha256)
    SELECT v.id, f.path, repeat('conteúdo sintético ', 5), octet_length(repeat('conteúdo sintético ', 5)),
      encode(sha256(convert_to(repeat('conteúdo sintético ', 5), 'UTF8')), 'hex')
    FROM skill_version v, (VALUES ('SKILL.md'),('docs/a.md'),('docs/b.txt')) f(path)`);
  await sql(`INSERT INTO dev_profile (account_id,headline,bio,languages) SELECT id, 'Dev ' || n, 'Bio sintética ' || n, ARRAY['typescript','sql'] FROM drill_acc WHERE n % 4 = 0`);
}

async function loadUsers(client, count) {
  const { rows } = await client.query(`
    SELECT a.id AS account, a.preferred_workspace AS workspace,
      (SELECT c.id FROM channel c WHERE c.workspace_id = a.preferred_workspace ORDER BY c.name LIMIT 1) AS channel,
      (SELECT p.account_id FROM workspace_access p WHERE p.workspace_id = a.preferred_workspace AND p.account_id <> a.id
         AND p.role <> 'guest' ORDER BY p.account_id LIMIT 1) AS peer
    FROM account a JOIN workspace_access me ON me.workspace_id = a.preferred_workspace AND me.account_id = a.id AND me.role <> 'guest'
    WHERE a.email LIKE 'drill%@drill.test' ORDER BY a.email LIMIT $1`, [count]);
  return rows.filter(row => row.channel && row.peer);
}

// Fingerprint: contagem e soma de hashes por tabela (independe da ordem), sequências, índices, restrições, gatilhos e funções.
async function fingerprint(client) {
  const out = { tables: {}, sequences: {}, catalog: {} };
  const { rows: tables } = await client.query(`SELECT c.relname AS name FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`);
  for (const { name } of tables) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Nome de tabela inesperado.');
    const { rows: [row] } = await client.query(`SELECT count(*)::text AS n, COALESCE(sum(hashtextextended(t::text, 0)::numeric), 0)::text AS h FROM public."${name}" t`);
    out.tables[name] = `${row.n}:${row.h}`;
  }
  const { rows: sequences } = await client.query(`SELECT sequencename AS name, last_value::text AS last FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1`);
  for (const row of sequences) out.sequences[row.name] = row.last;
  const lists = {
    indexes: `SELECT indexdef AS v FROM pg_indexes WHERE schemaname = 'public'`,
    constraints: `SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS v FROM pg_constraint WHERE connamespace = 'public'::regnamespace`,
    triggers: `SELECT tgrelid::regclass::text || ' ' || pg_get_triggerdef(oid) AS v FROM pg_trigger WHERE NOT tgisinternal`,
    functions: `SELECT pg_get_functiondef(oid) AS v FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind = 'f' AND NOT EXISTS
      (SELECT 1 FROM pg_depend d WHERE d.objid = pg_proc.oid AND d.deptype = 'e')`,
    views: `SELECT viewname || ' ' || definition AS v FROM pg_views WHERE schemaname = 'public'`,
    extensions: `SELECT extname AS v FROM pg_extension`,
    invalid: `SELECT c.relname AS v FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisvalid OR NOT i.indisready`
  };
  for (const [key, text] of Object.entries(lists)) {
    // O PostgreSQL reimprime CHECK com AND aninhado sem os parênteses redundantes após dump/restore; ignora-se só parênteses.
    out.catalog[key] = (await client.query(text)).rows.map(row => key === 'constraints' ? row.v.replaceAll(/[()]/g, '') : row.v).sort();
  }
  return out;
}

function compare(label, a, b, failures) {
  const diff = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue;
    if (Array.isArray(a[key])) {
      const left = new Set(a[key]);
      const right = new Set(b[key]);
      const only = [...a[key].filter(item => !right.has(item)).map(item => '-' + item), ...b[key].filter(item => !left.has(item)).map(item => '+' + item)];
      diff.push(`${key} [${only.slice(0, 3).map(item => item.slice(0, 160)).join(' | ')}]`);
    } else diff.push(key);
  }
  if (diff.length) failures.push(`${label}: diferem ${diff.slice(0, 5).join(', ')}${diff.length > 5 ? '…' : ''}`);
  return diff.length === 0;
}

async function checkSequences(client, failures) {
  const { rows } = await client.query(`SELECT table_name AS t, column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND is_identity = 'YES' ORDER BY 1`);
  let checked = 0;
  for (const { t, c } of rows) {
    if (!/^[a-z][a-z0-9_]*$/.test(t) || !/^[a-z][a-z0-9_]*$/.test(c)) throw new Error('Nome inesperado.');
    const { rows: [seq] } = await client.query(`SELECT pg_get_serial_sequence('public.' || $1, $2) AS name`, [t, c]);
    const { rows: [state] } = await client.query(`SELECT last_value::text AS last FROM pg_sequences WHERE schemaname || '.' || sequencename = $1`, [seq.name]);
    const { rows: [max] } = await client.query(`SELECT COALESCE(max("${c}"), 0)::text AS m FROM public."${t}"`);
    if (BigInt(max.m) > BigInt(state?.last ?? 0)) failures.push(`sequência de ${t}.${c} atrás do máximo (${state?.last} < ${max.m})`);
    checked++;
  }
  return checked;
}

async function load(db, users, tokens, volume, say) {
  process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '200';
  const { rows: names } = await db.query("SELECT name FROM community ORDER BY id LIMIT 50");
  const ops = {
    'enviar mensagem em canal': async (u, i) => {
      if (!await sendChannelMessage(db, u.workspace, u.account, tokens.get(u.account), u.channel, `carga ${i}`)) throw new Error('envio recusado');
    },
    'ler histórico do canal': async u => {
      const { rows } = await db.query(`SELECT recent.id::text AS id, account.name AS author, recent.body, recent.created_at
        FROM (SELECT message.* FROM message JOIN channel ON channel.id = message.channel_id
          JOIN workspace_access ON workspace_access.workspace_id = channel.workspace_id
          WHERE channel_id = $1 AND account_id = $2 ORDER BY message.id DESC LIMIT 100) AS recent
        JOIN account ON account.id = recent.author_id ORDER BY recent.id`, [u.channel, u.account]);
      if (!rows.length) throw new Error('histórico vazio');
    },
    'abrir DM': async u => {
      if (!await startDirect(db, u.workspace, u.account, tokens.get(u.account), u.peer)) throw new Error('DM recusada');
    },
    'postar no Feed': async (u, i) => {
      await createPost(db, u.account, tokens.get(u.account), { topic: 'ia', body: `post de carga ${i}` });
    },
    'ler Feed recente': async u => { await listPosts(db, u.account, 'recentes'); },
    'buscar comunidades': async (u, i) => {
      const word = names[i % names.length].name.split(' ')[2] ?? 'ia';
      await listCommunities(db, u.account, { q: i % 2 ? word : 'Comunidade ' + word, topic: '', language: '', locale: '', page: 1 });
    }
  };
  const labels = Object.keys(ops);
  const samples = Object.fromEntries(labels.map(label => [label, { times: [], errors: 0, shed: 0, first: '' }]));
  const deadline = performance.now() + volume.seconds * 1000;
  const started = performance.now();
  let counter = 0;
  await Promise.all(Array.from({ length: volume.concurrency }, async (_, worker) => {
    for (let i = worker; performance.now() < deadline; i++) {
      const label = labels[i % labels.length];
      const user = users[(worker * 7919 + i) % users.length];
      const at = performance.now();
      try {
        await ops[label](user, ++counter);
        samples[label].times.push(performance.now() - at);
      } catch (error) {
        if (error?.constructor?.name === 'DatabaseUnavailable') samples[label].shed++;
        else { samples[label].errors++; samples[label].first ||= String(error?.message ?? error).slice(0, 120); }
      }
    }
  }));
  const elapsed = (performance.now() - started) / 1000;
  say(`carga: ${volume.concurrency} trabalhadores, ${elapsed.toFixed(1)} s, pool de 4 conexões`);
  let total = 0;
  const problems = [];
  for (const label of labels) {
    const { times, errors, shed, first } = samples[label];
    times.sort((a, b) => a - b);
    total += times.length;
    say(`  ${label.padEnd(26)} n=${String(times.length).padStart(6)} p50=${ms(quantile(times, .5)).padStart(7)} ms p95=${ms(quantile(times, .95)).padStart(7)} ms max=${ms(times.at(-1) ?? 0).padStart(7)} ms erros=${errors} descartadas=${shed}`);
    if (errors) problems.push(`${label}: ${errors} erros (${first})`);
  }
  say(`  total ${total} operações, ${(total / elapsed).toFixed(1)} ops/s, ${JSON.stringify(db.stats())}`);
  return problems;
}

export async function main(env = process.env) {
  const { profile, volume, load: withLoad } = configure(env);
  const socket = env.TALKBYTE_TEST_SOCKET;
  if (!socket || !socket.startsWith('/') || /[\0\s]/.test(socket)) throw new Error('Defina TALKBYTE_TEST_SOCKET com o diretório absoluto do socket.');
  const dump = findBinary('pg_dump', env);
  const restore = findBinary('pg_restore', env);
  if (!dump || !restore) throw new Error('pg_dump e pg_restore não encontrados (use TALKBYTE_PG_BIN).');
  const suffix = randomBytes(4).toString('hex');
  const source = `drill_src_${suffix}`;
  const target = `drill_rst_${suffix}`;
  if (!identifier.test(source) || !identifier.test(target)) throw new Error('Nome de banco inválido.');
  const connection = database => ({ host: socket, port: 5432, user: 'postgres', database, ssl: false });
  const admin = new pg.Client(connection('postgres'));
  const failures = [];
  const open = [];
  let directory;
  const created = [];
  const started = performance.now();
  say(`ensaio de restauração: perfil ${profile}, ${JSON.stringify(volume)}`);
  try {
    await admin.connect();
    directory = await mkdtemp('/var/tmp/talkbyte-drill-');
    for (const name of [source, target]) { await admin.query(`CREATE DATABASE ${name}`); created.push(name); }

    let step = performance.now();
    const db = await openPostgres(socket, source, 'postgres');
    open.push(db);
    const writer = new pg.Client(connection(source));
    await writer.connect();
    open.push({ close: () => writer.end() });
    const { rows: applied } = await writer.query('SELECT version FROM talkbyte_migration ORDER BY version');
    if (applied.length !== orderedMigrations.length) failures.push('origem sem todas as migrações');
    say(`1. migrações aplicadas na origem: ${applied.length} (${applied[0]?.version}..${applied.at(-1)?.version}) em ${seconds(step)}`);

    step = performance.now();
    await generate(writer, volume);
    await writer.query('ANALYZE');
    const users = await loadUsers(writer, Math.min(200, volume.accounts));
    if (!users.length) throw new Error('Sem usuários de carga.');
    const tokens = new Map();
    for (const user of users) tokens.set(user.account, await createSession(db, user.account));
    const sourcePrint = await fingerprint(writer);
    const rowTotal = Object.values(sourcePrint.tables).reduce((sum, item) => sum + Number(item.split(':')[0]), 0);
    say(`2. dados sintéticos: ${Object.keys(sourcePrint.tables).length} tabelas, ${rowTotal} linhas, ${users.length} sessões em ${seconds(step)}`);
    for (const key of ['message', 'direct_message', 'community_message', 'post', 'post_like', 'skill_file', 'account']) {
      say(`   ${key}: ${sourcePrint.tables[key].split(':')[0]}`);
    }
    await db.close();
    open.splice(open.indexOf(db), 1);

    const file = `${directory}/backup.dump`;
    step = performance.now();
    await run(dump, ['-h', socket, '-p', '5432', '-U', 'postgres', '-Fc', '-f', file, source], { maxBuffer: 1 << 20 });
    say(`3. pg_dump -Fc: ${((await stat(file)).size / 1048576).toFixed(1)} MiB em ${seconds(step)}`);

    step = performance.now();
    try {
      await run(restore, ['-h', socket, '-p', '5432', '-U', 'postgres', '-d', target, '--exit-on-error', '--no-owner', file], { maxBuffer: 1 << 20 });
    } catch (error) {
      failures.push('pg_restore falhou: ' + String(error.stderr ?? error.message).slice(0, 600));
      throw new Error('restauração falhou');
    }
    say(`4. pg_restore: ${seconds(step)}`);

    const check = new pg.Client(connection(target));
    await check.connect();
    open.push({ close: () => check.end() });
    await check.query('ANALYZE');
    const before = (await check.query('SELECT version, applied_at::text AS at FROM talkbyte_migration ORDER BY version')).rows;
    const restoredPrint = await fingerprint(check);
    const same = [
      compare('tabelas (contagem e checksum)', sourcePrint.tables, restoredPrint.tables, failures),
      compare('sequências', sourcePrint.sequences, restoredPrint.sequences, failures),
      compare('catálogo (índices, restrições, gatilhos, funções, views, extensões)', sourcePrint.catalog, restoredPrint.catalog, failures)
    ].every(Boolean);
    const sequences = await checkSequences(check, failures);
    if (restoredPrint.catalog.invalid.length) failures.push('índices inválidos: ' + restoredPrint.catalog.invalid.join(','));
    say(`5. conferência: ${same ? 'idêntico' : 'DIFERENÇAS'} (${Object.keys(restoredPrint.tables).length} tabelas, ${restoredPrint.catalog.indexes.length} índices, ${restoredPrint.catalog.constraints.length} restrições, ${restoredPrint.catalog.triggers.length} gatilhos, ${sequences} sequências)`);

    step = performance.now();
    const restored = await openPostgres(socket, target, 'postgres');
    open.push(restored);
    const after = (await check.query('SELECT version, applied_at::text AS at FROM talkbyte_migration ORDER BY version')).rows;
    if (JSON.stringify(before) !== JSON.stringify(after) || after.length !== orderedMigrations.length) failures.push('migrações reaplicadas ou ausentes após a restauração');
    say(`6. app aberto sobre a restauração: ${after.length} migrações reconhecidas, nenhuma reaplicada (${seconds(step)})`);

    // Leitura via HTTP com a sessão restaurada e escritas que usam sequências (id novo maior que o máximo).
    const probe = users[0];
    const server = createTalkByteServer(restored);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/?workspace=${probe.workspace}&channel=${probe.channel}`, {
        headers: { cookie: `tb_session=${tokens.get(probe.account)}` }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
      const page = await response.text();
      if (response.status !== 200 || !page.includes('mensagem sintética')) failures.push(`leitura HTTP da sala restaurada falhou (${response.status})`);
      else say('7. leitura HTTP autenticada com a sessão restaurada: 200 e histórico presente');
    } finally { server.close(); }
    const maxima = async table => BigInt((await check.query(`SELECT COALESCE(max(id),0)::text AS m FROM public.${table}`)).rows[0].m);
    const writes = {
      message: maxima('message'), direct_message: maxima('direct_message'), post: maxima('post')
    };
    const marks = Object.fromEntries(await Promise.all(Object.entries(writes).map(async ([key, value]) => [key, await value])));
    const token = tokens.get(probe.account);
    if (!await sendChannelMessage(restored, probe.workspace, probe.account, token, probe.channel, 'pós-restauração')) failures.push('escrita de mensagem recusada');
    const conversation = await startDirect(restored, probe.workspace, probe.account, token, probe.peer);
    if (!conversation) failures.push('abertura de DM recusada');
    else {
      const { sendDirect } = await import('../apps/web/src/direct.ts');
      if (!await sendDirect(restored, probe.workspace, probe.account, token, conversation, 'pós-restauração')) failures.push('envio de DM recusado');
    }
    process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '200';
    await createPost(restored, probe.account, token, { topic: 'ia', body: 'pós-restauração' });
    for (const table of Object.keys(marks)) {
      const now = await maxima(table);
      if (now <= marks[table]) failures.push(`INSERT novo em ${table} não avançou a sequência`);
    }
    say('8. escritas pós-restauração (mensagem, DM, post): ids novos sem colisão');

    if (withLoad) {
      const problems = await load(restored, users, tokens, volume, say);
      failures.push(...problems);
    }
  } catch (error) {
    if (!failures.length || !String(error?.message).includes('restauração falhou')) failures.push(String(error?.stack ?? error).slice(0, 800));
  } finally {
    for (const item of open.reverse()) await item.close().catch(() => {});
    for (const name of created) {
      if (identifier.test(name)) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(error => failures.push('limpeza: ' + error.message));
    }
    await admin.end().catch(() => {});
    if (directory) await rm(directory, { recursive: true, force: true });
  }
  say(failures.length ? `FALHA (${seconds(started)}):\n- ${failures.join('\n- ')}` : `RESULTADO ok (${seconds(started)}); bancos e dump apagados`);
  return failures.length === 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main().catch(error => { say('FALHA: ' + error.message); return false; }) ? 0 : 1;
}
