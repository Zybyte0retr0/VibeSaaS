import { createHash } from 'node:crypto';
import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { isModerator, reportReasons } from './posts.ts';
import { skillLicenses, skillTargets, skillVisibilities } from './skill-migration.ts';
import { requireActiveFactor } from './privileged.ts';

// Repertório de skills. Uma skill é uma pasta com SKILL.md (frontmatter com `name` e `description`) mais
// arquivos de texto de apoio. Este módulo só guarda e entrega texto: não executa, não instala e não grava
// em disco (sem módulos de processo nem de arquivos aqui). Ordem de travas: sessão → taxa (advisory) → skill → o resto.
//
// Claude Code (confirmado na documentação oficial): `.claude/skills/<nome>/SKILL.md` (projeto) ou
// `~/.claude/skills/<nome>/SKILL.md` (pessoal). Codex: `.agents/skills/<nome>/` (repositório) ou
// `~/.agents/skills/<nome>/` segundo a documentação da OpenAI vista por busca; CAMINHO A CONFIRMAR NO TESTE DO DONO.

export { skillLicenses, skillTargets, skillVisibilities };
export type SkillTarget = typeof skillTargets[number];
export type SkillVisibility = typeof skillVisibilities[number];
export const visibilityLabels: Record<SkillVisibility, string> = {
  private: 'Privada (só você)', link: 'Por link (contas autenticadas com o endereço)', public: 'Pública no catálogo'
};
export const targetLabels: Record<SkillTarget, string> = { claude: 'Claude Code', codex: 'Codex' };
export { reportReasons };

export const limits = { files: 20, fileBytes: 65_536, totalBytes: 262_144, depth: 4, pathLength: 120, segmentLength: 64 } as const;
export const textExtensions = ['.md', '.txt', '.json', '.yaml', '.yml', '.toml'] as const;

export class SkillError extends Error {
  status: number;
  retryAfter?: number;
  constructor(status: number, message: string, retryAfter?: number) { super(message); this.status = status; this.retryAfter = retryAfter; }
}

const conflict = Symbol('conflict');
async function run<T>(db: Database, operation: (tx: Queryable) => Promise<T>): Promise<T> {
  const result = await db.transaction(operation).catch(denyConflict<typeof conflict>(conflict));
  if (result === conflict) throw new SkillError(409, 'O acesso mudou durante a operação. Tente novamente.');
  return result;
}
const unavailable = () => new SkillError(404, 'Skill indisponível.');
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function session(tx: Queryable, account: string, token: string) {
  if (!await lockSession(tx, account, hashToken(token))) throw new SkillError(403, 'Sessão inválida.');
}

export function publishLimit() {
  const value = Number(process.env.TALKBYTE_SKILLS_PER_HOUR ?? 10);
  return Number.isInteger(value) && value >= 1 && value <= 200 ? value : 10;
}
const maxSkillsPerOwner = 100;

// ---------------------------------------------------------------- validação de arquivos

export type SkillFileInput = { path: string; content: string | Uint8Array };
export type SkillFile = { path: string; content: string; size: number; sha256: string };

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const decoder = new TextDecoder('utf-8', { fatal: true });

function reject(message: string): never { throw new SkillError(400, message); }

// Caminho relativo seguro: segmentos [A-Za-z0-9._-], sem segmento oculto (começa com ponto), sem '..',
// sem barra invertida, sem caminho absoluto, profundidade e tamanho limitados e extensão de texto.
export function checkPath(path: string) {
  if (path.length < 1 || path.length > limits.pathLength) reject(`Caminho inválido: use de 1 a ${limits.pathLength} caracteres.`);
  if (path.includes('\\') || path.startsWith('/')) reject(`Caminho inválido: ${path.slice(0, 40)}`);
  const parts = path.split('/');
  if (parts.length > limits.depth) reject(`Caminho profundo demais (máximo ${limits.depth} níveis).`);
  for (const part of parts) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(part) || part === '..') reject(`Nome de caminho inválido: ${part.slice(0, 40)}`);
    if (part.endsWith('.')) reject(`Nome de caminho inválido: ${part.slice(0, 40)}`);
  }
  const name = parts[parts.length - 1].toLowerCase();
  if (!textExtensions.some(extension => name.endsWith(extension) && name.length > extension.length)) {
    reject(`Extensão não permitida em ${path.slice(0, 40)}. Permitidas: ${textExtensions.join(' ')}.`);
  }
}

function textOf(path: string, content: string | Uint8Array) {
  let value: string;
  if (typeof content === 'string') {
    if (!content.isWellFormed()) reject(`Arquivo ${path} não é UTF-8 válido.`);
    value = content;
  } else {
    try { value = decoder.decode(content); } catch { reject(`Arquivo ${path} não é UTF-8 válido.`); }
  }
  // Binário: NUL ou controles C0 (exceto tab, LF e CR), DEL e U+FFFD (sinal de bytes inválidos já substituídos).
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]/.test(value)) reject(`Arquivo ${path} parece binário. Só texto é aceito.`);
  return value;
}

// A ordem do manifesto deve coincidir com a do hash em qualquer locale do banco.
function comparePath(a: { path: string }, b: { path: string }) {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function checkFiles(inputs: SkillFileInput[]): SkillFile[] {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > limits.files) reject(`Envie de 1 a ${limits.files} arquivos.`);
  const seen = new Set<string>();
  let total = 0;
  const files = inputs.map(input => {
    checkPath(input.path);
    const key = input.path.toLowerCase();
    if (seen.has(key)) reject(`Caminho repetido (sem distinguir maiúsculas): ${input.path.slice(0, 40)}`);
    seen.add(key);
    const content = textOf(input.path, input.content);
    const size = Buffer.byteLength(content, 'utf8');
    if (size > limits.fileBytes) reject(`Arquivo ${input.path} passa de ${limits.fileBytes / 1024} KiB.`);
    total += size;
    return { path: input.path, content, size, sha256: sha256(content) };
  });
  if (total < 1 || total > limits.totalBytes) reject(`O pacote deve ter até ${limits.totalBytes / 1024} KiB no total.`);
  if (!files.some(file => file.path === 'SKILL.md')) reject('O pacote precisa do arquivo SKILL.md na raiz.');
  if (files.some(file => file.path !== 'SKILL.md' && file.path.toLowerCase() === 'skill.md')) reject('Use exatamente SKILL.md.');
  return files.sort(comparePath);
}

// Hash do pacote: sha256 do texto "<sha256> <bytes> <caminho>\n" por arquivo, em ordem de caminho.
export function packageHash(files: { path: string; size: number; sha256: string }[]) {
  return sha256([...files].sort(comparePath).map(file => `${file.sha256} ${file.size} ${file.path}\n`).join(''));
}

// Frontmatter mínimo e estrito, sem biblioteca de YAML. Aceita `name`, `description`, `license` e `compatibility`
// (uma linha cada, valor simples ou entre aspas). `allowed-tools` é recusado porque pré-aprova ferramentas na
// máquina de quem baixa; `metadata` é um mapa aninhado que este parser não aceita. Qualquer outra chave também.
export function parseFrontmatter(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  if (lines[0] !== '---') reject('SKILL.md precisa começar com um frontmatter entre linhas "---".');
  const end = lines.indexOf('---', 1);
  if (end < 0) reject('O frontmatter do SKILL.md não foi fechado com "---".');
  const found: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    if (!line.trim()) continue;
    const match = line.match(/^([a-z][a-z-]*):(?:[ \t]+(.*))?$/);
    if (match?.[1] === 'allowed-tools') {
      reject('A chave allowed-tools é recusada: ela pré-aprova ferramentas na máquina de quem baixa a skill.');
    }
    if (match?.[1] === 'metadata') reject('A chave metadata é recusada: é um mapa aninhado e o TalkByte só aceita linhas "chave: valor" simples.');
    if (!match || !['name', 'description', 'license', 'compatibility'].includes(match[1]) || match[2] === undefined) {
      reject('O frontmatter aceita apenas as linhas "name", "description", "license" e "compatibility", cada uma como "chave: valor" em uma linha.');
    }
    if (match[1] in found) reject(`Chave repetida no frontmatter: ${match[1]}.`);
    let value = match[2].trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      if (value.length < 2 || value[value.length - 1] !== quote || value.slice(1, -1).includes(quote)) reject('Valor entre aspas inválido no frontmatter.');
      value = value.slice(1, -1);
    } else if (/^[|>\[{&*!%@`#]/.test(value) || / #/.test(value)) {
      reject('Valores do frontmatter devem ser texto simples em uma linha.');
    }
    found[match[1]] = value;
  }
  const { name, description, license, compatibility } = found;
  if (!name || !/^[a-z0-9-]{1,64}$/.test(name)) reject('name deve ter de 1 a 64 caracteres entre a-z, 0-9 e hífen.');
  if (!description || description.length > 1024) reject('description deve ter de 1 a 1024 caracteres.');
  if ('license' in found && (!license || license.length > 100)) reject('license do frontmatter deve ter de 1 a 100 caracteres.');
  if ('compatibility' in found && (!compatibility || compatibility.length > 500)) reject('compatibility deve ter de 1 a 500 caracteres.');
  return { name, description, license, compatibility };
}

export type SkillInput = {
  files: SkillFileInput[]; license: string; targets: string[]; visibility?: string;
};

function validate(input: SkillInput) {
  if (!(skillLicenses as readonly string[]).includes(input.license)) reject('Escolha uma licença da lista. Ela é obrigatória.');
  const targets = [...new Set(input.targets)].filter((item): item is SkillTarget => (skillTargets as readonly string[]).includes(item));
  if (!targets.length || targets.length !== new Set(input.targets).size) reject('Escolha ao menos uma ferramenta: Claude Code ou Codex.');
  const files = checkFiles(input.files);
  const { name, description, license } = parseFrontmatter(files.find(file => file.path === 'SKILL.md')!.content);
  if (license !== undefined && license !== input.license) reject('A license do frontmatter deve ser igual à licença escolhida no formulário.');
  return { files, name, description, targets: skillTargets.filter(item => targets.includes(item)) };
}

// ---------------------------------------------------------------- escrita

async function hourly(tx: Queryable, account: string, limit: number) {
  const { rows: [rate] } = await tx.query<{ total: number; wait: number }>(`
    SELECT count(*)::int AS total,
      ceil(extract(epoch FROM min(created_at) + interval '1 hour' - clock_timestamp()))::int AS wait
    FROM (SELECT created_at FROM skill_version WHERE author_id=$1 AND created_at > clock_timestamp() - interval '1 hour'
      ORDER BY created_at DESC LIMIT $2) recent`, [account, limit]);
  if (Number(rate.total) >= limit) {
    const wait = Math.max(1, Number(rate.wait));
    throw new SkillError(429, `Limite de ${limit} publicações de skills por hora atingido. Aguarde ${wait} s.`, wait);
  }
}

async function insertVersion(tx: Queryable, skill: string, version: number, account: string, checked: ReturnType<typeof validate>, license: string) {
  const hash = packageHash(checked.files);
  const total = checked.files.reduce((sum, file) => sum + file.size, 0);
  const { rows: [row] } = await tx.query<{ id: string }>(`
    INSERT INTO skill_version (skill_id, version, author_id, description, license, targets, sha256, total_bytes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
  [skill, version, account, checked.description, license, checked.targets, hash, total]);
  for (const file of checked.files) {
    await tx.query('INSERT INTO skill_file (version_id, path, content, size, sha256) VALUES ($1,$2,$3,$4,$5)',
      [row.id, file.path, file.content, file.size, file.sha256]);
  }
  return hash;
}

export async function createSkill(db: Database, account: string, token: string, input: SkillInput) {
  const checked = validate(input);
  const visibility = input.visibility ?? 'private';
  if (!(skillVisibilities as readonly string[]).includes(visibility)) reject('Visibilidade inválida.');
  const limit = publishLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.skill.rate'), hashtext($1))", [account]);
    await hourly(tx, account, limit);
    const { rows: [count] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM skill WHERE owner_id=$1 AND removed_at IS NULL', [account]);
    if (Number(count.total) >= maxSkillsPerOwner) throw new SkillError(429, `Limite de ${maxSkillsPerOwner} skills por conta.`);
    const { rows: [taken] } = await tx.query('SELECT 1 FROM skill WHERE owner_id=$1 AND slug=$2 AND removed_at IS NULL', [account, checked.name]);
    if (taken) throw new SkillError(409, 'Você já tem uma skill com esse nome. Publique uma nova versão dela.');
    const { rows: [row] } = await tx.query<{ id: string }>(`
      INSERT INTO skill (owner_id, slug, description, license, targets, visibility) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [account, checked.name, checked.description, input.license, checked.targets, visibility]);
    await insertVersion(tx, row.id, 1, account, checked, input.license);
    return row.id;
  });
}

// Nova versão nunca altera as anteriores: só acrescenta e atualiza o resumo da skill.
export async function addVersion(db: Database, account: string, token: string, skill: string, input: SkillInput) {
  if (!uuidPattern.test(skill)) throw unavailable();
  const checked = validate(input);
  const limit = publishLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.skill.rate'), hashtext($1))", [account]);
    await hourly(tx, account, limit);
    const { rows: [row] } = await tx.query<{ slug: string; latest_version: number }>(
      'SELECT slug, latest_version FROM skill WHERE id=$1 AND owner_id=$2 AND removed_at IS NULL FOR UPDATE', [skill, account]).catch(accessLockError);
    if (!row) throw unavailable();
    if (row.slug !== checked.name) throw new SkillError(400, `O name do SKILL.md deve continuar "${row.slug}".`);
    const version = row.latest_version + 1;
    await insertVersion(tx, skill, version, account, checked, input.license);
    await tx.query(`UPDATE skill SET latest_version=$2, description=$3, license=$4, targets=$5, updated_at=clock_timestamp() WHERE id=$1`,
      [skill, version, checked.description, input.license, checked.targets]);
    return version;
  });
}

export async function setVisibility(db: Database, account: string, token: string, skill: string, visibility: string) {
  if (!(skillVisibilities as readonly string[]).includes(visibility)) throw new SkillError(400, 'Visibilidade inválida.');
  if (!uuidPattern.test(skill)) throw unavailable();
  return run(db, async tx => {
    await session(tx, account, token);
    const { rows } = await tx.query('UPDATE skill SET visibility=$3 WHERE id=$1 AND owner_id=$2 AND removed_at IS NULL RETURNING id', [skill, account, visibility]);
    if (!rows.length) throw unavailable();
    return true;
  });
}

// O autor ou a moderação (mesma lista do Feed) retira a skill. Versões e arquivos permanecem no banco, inacessíveis.
export async function removeSkill(db: Database, actor: string, token: string, skill: string) {
  if (!uuidPattern.test(skill)) throw unavailable();
  return run(db, async tx => {
    await session(tx, actor, token);
    const { rows: [row] } = await tx.query<{ owner_id: string }>(
      'SELECT owner_id FROM skill WHERE id=$1 AND removed_at IS NULL FOR UPDATE', [skill]).catch(accessLockError);
    if (!row || (row.owner_id !== actor && !isModerator(actor))) throw unavailable();
    if (row.owner_id !== actor) await requireActiveFactor(tx, actor, 'moderator', token);
    await tx.query('UPDATE skill SET removed_at=clock_timestamp(), removed_by=$2 WHERE id=$1', [skill, actor]);
    await tx.query("UPDATE skill_report SET state='actioned', handled_by=$2, decided_at=clock_timestamp() WHERE skill_id=$1 AND state='open'", [skill, actor]);
    return true;
  });
}

// ---------------------------------------------------------------- leitura

export type SkillItem = {
  id: string; owner_id: string; owner: string; slug: string; description: string; license: string; targets: SkillTarget[];
  visibility: SkillVisibility; latest_version: number; updated_at: Date; created_at: Date;
};
const columns = `s.id, s.owner_id, a.name AS owner, s.slug, s.description, s.license, s.targets, s.visibility, s.latest_version, s.updated_at, s.created_at`;
// $1 é quem lê: o dono vê a própria; os outros só link e pública. Removidas nunca.
const readable = `s.removed_at IS NULL AND (s.owner_id=$1 OR s.visibility IN ('link','public'))`;

export async function listCatalog(db: Queryable, viewer: string, options: { query?: string; tool?: string; mine?: boolean } = {}) {
  const params: unknown[] = [viewer];
  const where = [options.mine ? 's.removed_at IS NULL AND s.owner_id=$1' : "s.removed_at IS NULL AND s.visibility='public' AND $1::uuid IS NOT NULL"];
  const query = (options.query ?? '').trim().slice(0, 60);
  if (query) {
    params.push(query.replace(/[\\%_]/g, character => '\\' + character));
    where.push(`(s.slug ILIKE '%' || $${params.length} || '%' ESCAPE '\\' OR s.description ILIKE '%' || $${params.length} || '%' ESCAPE '\\')`);
  }
  if (options.tool && (skillTargets as readonly string[]).includes(options.tool)) {
    params.push(options.tool);
    where.push(`$${params.length} = ANY(s.targets)`);
  }
  const { rows } = await db.query<SkillItem>(
    'SELECT ' + columns + ' FROM skill s JOIN account a ON a.id=s.owner_id WHERE ' + where.join(' AND ') +
    ' ORDER BY s.updated_at DESC, s.id DESC LIMIT 50', params);
  return rows;
}

export type VersionSummary = { version: number; sha256: string; total_bytes: number; created_at: Date; license: string; author: string };
export async function getSkill(db: Queryable, viewer: string, id: string) {
  if (!uuidPattern.test(id)) return;
  const { rows: [skill] } = await db.query<SkillItem>(
    'SELECT ' + columns + ' FROM skill s JOIN account a ON a.id=s.owner_id WHERE s.id=$2 AND ' + readable, [viewer, id]);
  if (!skill) return;
  const { rows: versions } = await db.query<VersionSummary>(`
    SELECT v.version, v.sha256, v.total_bytes, v.created_at, v.license, a.name AS author FROM skill_version v
    JOIN account a ON a.id=v.author_id WHERE v.skill_id=$1 ORDER BY v.version DESC LIMIT 200`, [id]);
  return { skill, versions };
}

export type VersionDetail = VersionSummary & { skill: SkillItem; description: string; targets: SkillTarget[]; files: SkillFile[] };
export async function getVersion(db: Queryable, viewer: string, id: string, version: string): Promise<VersionDetail | undefined> {
  if (!/^\d{1,6}$/.test(version)) return;
  const found = await getSkill(db, viewer, id);
  const summary = found?.versions.find(item => item.version === Number(version));
  if (!found || !summary) return;
  const { rows: [row] } = await db.query<{ id: string; description: string; targets: SkillTarget[] }>(
    'SELECT id, description, targets FROM skill_version WHERE skill_id=$1 AND version=$2', [id, summary.version]);
  const { rows: files } = await db.query<SkillFile>(
    'SELECT path, content, size, sha256 FROM skill_file WHERE version_id=$1', [row.id]);
  files.sort(comparePath);
  return { ...summary, skill: found.skill, description: row.description, targets: row.targets, files };
}

// Manifesto da versão exportada: caminho, tamanho e sha256 de cada arquivo, mais o hash do pacote.
export function manifestOf(detail: VersionDetail) {
  return JSON.stringify({
    name: detail.skill.slug, version: detail.version, license: detail.license, targets: detail.targets, sha256: detail.sha256,
    files: detail.files.map(file => ({ path: file.path, size: file.size, sha256: file.sha256 }))
  }, null, 2) + '\n';
}

// ---------------------------------------------------------------- diferença entre versões

export type DiffLine = { kind: ' ' | '+' | '-'; text: string };
export type FileDiff = { path: string; status: 'novo' | 'removido' | 'alterado' | 'igual'; lines: DiffLine[]; tooLarge: boolean };

// Orçamento de células da tabela por comparação inteira (todos os arquivos): 20 arquivos de 4M células
// travavam o servidor por quase 1 s por requisição. Passado o orçamento, o arquivo vira "grande demais".
const diffBudget = 8_000_000;
function lineDiff(before: string[], after: string[], budget: { cells: number }): DiffLine[] | undefined {
  const cells = before.length * after.length;
  if (cells > 4_000_000 || cells > budget.cells) return;
  budget.cells -= cells;
  const table: number[][] = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) {
    table[i][j] = before[i] === after[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const lines: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) { lines.push({ kind: ' ', text: before[i] }); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) lines.push({ kind: '-', text: before[i++] });
    else lines.push({ kind: '+', text: after[j++] });
  }
  while (i < before.length) lines.push({ kind: '-', text: before[i++] });
  while (j < after.length) lines.push({ kind: '+', text: after[j++] });
  return lines;
}

export function diffVersions(from: SkillFile[], to: SkillFile[]): FileDiff[] {
  const paths = [...new Set([...from, ...to].map(file => file.path))].sort();
  const budget = { cells: diffBudget };
  return paths.map(path => {
    const a = from.find(file => file.path === path);
    const b = to.find(file => file.path === path);
    if (a && b && a.sha256 === b.sha256) return { path, status: 'igual', lines: [], tooLarge: false };
    const lines = lineDiff(a ? a.content.split('\n') : [], b ? b.content.split('\n') : [], budget);
    return { path, status: !a ? 'novo' : !b ? 'removido' : 'alterado', lines: lines ?? [], tooLarge: !lines };
  });
}

// ---------------------------------------------------------------- denúncia e moderação

export async function reportSkill(db: Database, reporter: string, token: string, skill: string, reason: string) {
  if (!Object.hasOwn(reportReasons, reason)) throw new SkillError(400, 'Motivo inválido.');
  if (!uuidPattern.test(skill)) throw unavailable();
  return run(db, async tx => {
    await session(tx, reporter, token);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.skill.report'), hashtext($1))", [reporter]);
    const { rows: [row] } = await tx.query<{ owner_id: string }>(
      "SELECT owner_id FROM skill WHERE id=$1 AND removed_at IS NULL AND visibility IN ('link','public') FOR SHARE", [skill]).catch(accessLockError);
    if (!row) throw unavailable();
    if (row.owner_id === reporter) throw new SkillError(400, 'Você não pode denunciar a própria skill.');
    const { rows: [open] } = await tx.query<{ total: number }>("SELECT count(*)::int AS total FROM skill_report WHERE reporter_id=$1 AND state='open'", [reporter]);
    if (Number(open.total) >= 30) throw new SkillError(429, 'Muitas denúncias em análise. Aguarde a moderação.');
    await tx.query(`INSERT INTO skill_report (skill_id, reporter_id, target_id, reason) VALUES ($1,$2,$3,$4)
      ON CONFLICT (reporter_id, skill_id) WHERE state='open' DO NOTHING`, [skill, reporter, row.owner_id, reason]);
    return true;
  });
}

// A fila nunca mostra quem denunciou nem casos contra o próprio moderador.
export async function skillReports(db: Queryable, viewer: string, token: string) {
  if (!isModerator(viewer)) return;
  await requireActiveFactor(db, viewer, 'moderator', token);
  const { rows } = await db.query<{ id: string; skill_id: string; slug: string; owner: string; reason: keyof typeof reportReasons; created_at: Date }>(`
    SELECT r.id, r.skill_id, s.slug, a.name AS owner, r.reason, r.created_at FROM skill_report r
    JOIN skill s ON s.id=r.skill_id JOIN account a ON a.id=r.target_id
    WHERE r.state='open' AND r.target_id<>$1 AND s.removed_at IS NULL ORDER BY r.created_at, r.id LIMIT 100`, [viewer]);
  return rows;
}

export async function decideSkillReport(db: Database, actor: string, token: string, report: string, decision: string) {
  if (!isModerator(actor)) throw new SkillError(403, 'Apenas a moderação decide denúncias.');
  if ((decision !== 'dismiss' && decision !== 'remove') || !uuidPattern.test(report)) throw new SkillError(400, 'Decisão inválida.');
  return run(db, async tx => {
    await session(tx, actor, token);
    await requireActiveFactor(tx, actor, 'moderator', token);
    const { rows: [row] } = await tx.query<{ skill_id: string }>(
      "SELECT skill_id FROM skill_report WHERE id=$1 AND state='open' AND target_id<>$2 FOR UPDATE", [report, actor]).catch(accessLockError);
    if (!row) throw new SkillError(409, 'Denúncia inexistente ou já decidida.');
    if (decision === 'dismiss') {
      await tx.query("UPDATE skill_report SET state='dismissed', handled_by=$2, decided_at=clock_timestamp() WHERE id=$1", [report, actor]);
    } else {
      await tx.query('UPDATE skill SET removed_at=clock_timestamp(), removed_by=$2 WHERE id=$1 AND removed_at IS NULL', [row.skill_id, actor]);
      await tx.query("UPDATE skill_report SET state='actioned', handled_by=$2, decided_at=clock_timestamp() WHERE skill_id=$1 AND state='open'", [row.skill_id, actor]);
    }
    return true;
  });
}
