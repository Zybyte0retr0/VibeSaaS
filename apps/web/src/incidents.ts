import { restrictRows, scopedRead } from './row-security.ts';
import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import {
  incidentCategories, incidentDataCategories, incidentSeverities
} from './incident-migration.ts';
import { incidentEventActionsV2 } from './emergency-migration.ts';
import { lockRate } from './limits.ts';
import { requireActiveFactor } from './privileged.ts';
import { isOfficer, PrivacyError } from './privacy.ts';

// Registro de incidentes de segurança e de dados (LGPD, seção 13). Só para responsáveis de privacidade (TALKBYTE_PRIVACY_OFFICERS) com 2FA
// ativa, checada no servidor em cada operação. O registro guarda categorias de dados e CONTAGENS de titulares, nunca pessoas, e a linha do
// tempo é imutável (incident-migration.ts). Ordem de travas: sessão -> incidente (FOR UPDATE). Nada aqui lê mensagens, prompts ou arquivos.
// PENDENTE_DE_VALIDACAO (jurídico): o texto exato da Resolução CD/ANPD nº 15/2024 (critérios de risco relevante, prazo de 3 dias úteis,
// conteúdo mínimo da comunicação e guarda de 5 anos) precisa ser conferido; os valores abaixo são referências configuráveis, não parecer.

export type Category = typeof incidentCategories[number];
export type DataCategory = typeof incidentDataCategories[number];
export type Severity = typeof incidentSeverities[number];
export type Notice = 'anpd' | 'holders';

export const categoryLabels: Record<Category, string> = {
  unauthorized_access: 'Acesso não autorizado', data_exposure: 'Exposição ou vazamento de dados', credential_compromise: 'Credenciais comprometidas',
  loss_or_destruction: 'Perda ou destruição de dados', alteration: 'Alteração indevida de dados', availability: 'Indisponibilidade do serviço',
  third_party: 'Incidente em fornecedor ou operador', other: 'Outro'
};
export const dataCategoryLabels: Record<DataCategory, string> = {
  identity: 'Identificação (nome, apelido, usuário, código público)', contact: 'Contato (e-mail)', credentials: 'Autenticação (hash de senha, sessões, 2FA)',
  content: 'Conteúdo (mensagens, posts, arquivos)', usage: 'Uso (sessões, aparelhos, endereços de rede)', workspace: 'Workspace (membros e papéis)',
  remote_control: 'Remote Control (dispositivos e agentes)', privacy_requests: 'Solicitações LGPD', other: 'Outro'
};
export const severityLabels: Record<Severity, string> = { low: 'Baixa', medium: 'Média', high: 'Alta', critical: 'Crítica' };
export const containmentLabels = { none: 'Sem contenção', in_progress: 'Contenção em andamento', contained: 'Contido' } as const;
export type Containment = keyof typeof containmentLabels;
// Critérios de referência da avaliação de risco (descritos sem números; texto normativo a validar contra a Resolução CD/ANPD nº 15/2024).
export const riskCriteria = {
  crit_sensitive: 'Dados pessoais sensíveis', crit_vulnerable: 'Dados de crianças, adolescentes ou idosos', crit_financial: 'Dados financeiros',
  crit_authentication: 'Dados de autenticação em sistemas', crit_confidentiality: 'Dados protegidos por sigilo legal, judicial ou profissional',
  crit_large_scale: 'Tratamento em larga escala'
} as const;
export type Criterion = keyof typeof riskCriteria;
export const eventLabels: Record<typeof incidentEventActionsV2[number], string> = {
  opened: 'Incidente aberto', classified: 'Classificação', impact: 'Dados e titulares afetados', risk: 'Avaliação de risco', containment: 'Contenção',
  decision: 'Decisão de comunicação', communicated: 'Comunicação realizada', note: 'Anotação', lessons: 'Lições', closed: 'Incidente encerrado', exported: 'Registro exportado', revocation: 'Revogação emergencial'
};

// ---- Prazos ---------------------------------------------------------------------------------------------------------------

// Referência: 3 dias úteis (Resolução CD/ANPD nº 15/2024, PENDENTE_DE_VALIDACAO). Configurável de 1 a 30 por TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS.
export function noticeBusinessDays(env: NodeJS.ProcessEnv = process.env) {
  const raw = (env.TALKBYTE_INCIDENT_NOTICE_BUSINESS_DAYS ?? '').trim();
  if (!/^\d{1,2}$/.test(raw)) return 3;
  const value = Number(raw);
  return value >= 1 && value <= 30 ? value : 3;
}
// Só sábado e domingo (UTC) ficam de fora; feriados não são modelados e o responsável deve conferir o calendário. O horário é preservado.
export function addBusinessDays(from: Date, days: number) {
  const date = new Date(from.getTime());
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) left--;
  }
  return date;
}

export type Attention = 'done' | 'overdue' | 'soon' | 'pending';
const soonMs = 86_400_000;
export function noticeAttention(row: IncidentRow, which: Notice, now = Date.now()): Attention {
  if (row.status === 'closed') return 'done';
  const decision = row[`${which}_decision`];
  if (decision === 'dont_notify' || (decision === 'notify' && row[`${which}_communicated_at`])) return 'done';
  const left = row[`${which}_due_at`].getTime() - now;
  return left < 0 ? 'overdue' : left <= soonMs ? 'soon' : 'pending';
}

// ---- Texto sem dados pessoais ---------------------------------------------------------------------------------------------

// Barreira simples contra o hábito de colar dados de titulares no registro: e-mail, CPF e telefone com DDD são recusados.
const personalPatterns = [/[^\s@]+@[^\s@]+\.[^\s@]+/, /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/, /(?:\+?55\s?)?\(?\b\d{2}\)?\s?9?\d{4}-?\d{4}\b/];
export function clean(value: unknown, min: number, max: number, label: string, optional = false) {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
  if (!text && optional) return null;
  if (text.length < min || text.length > max) throw new PrivacyError(400, `${label}: de ${min} a ${max} caracteres.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new PrivacyError(400, `${label}: caracteres inválidos.`);
  if (personalPatterns.some(pattern => pattern.test(text))) throw new PrivacyError(400, `${label}: não registre dados pessoais (e-mail, CPF, telefone). Use categorias e contagens.`);
  return text;
}
const oneOf = <T extends string>(list: readonly T[], value: unknown, label: string): T => {
  if (typeof value !== 'string' || !(list as readonly string[]).includes(value)) throw new PrivacyError(400, `${label} inválido.`);
  return value as T;
};

// ---- Dados ----------------------------------------------------------------------------------------------------------------

export type IncidentRow = {
  id: string; code: string; title: string; summary: string; category: Category; severity: Severity; status: 'open' | 'closed';
  detected_at: Date; occurred_at: Date | null; opened_at: Date; data_categories: DataCategory[]; holders_count: number | null; holders_basis: 'exact' | 'estimate' | 'unknown';
  crit_sensitive: boolean; crit_vulnerable: boolean; crit_financial: boolean; crit_authentication: boolean; crit_confidentiality: boolean; crit_large_scale: boolean;
  risk_relevant: boolean | null; risk_assessed_at: Date | null; containment: Containment;
  anpd_decision: 'notify' | 'dont_notify' | null; anpd_reason: string | null; anpd_decided_at: Date | null; anpd_communicated_at: Date | null; anpd_reference: string | null; anpd_due_at: Date;
  holders_decision: 'notify' | 'dont_notify' | null; holders_reason: string | null; holders_decided_at: Date | null; holders_communicated_at: Date | null; holders_reference: string | null; holders_due_at: Date;
  lessons: string | null; closed_at: Date | null; workspace_id: string | null;
};
export type IncidentEvent = { id: string; actor_id: string; action: typeof incidentEventActionsV2[number]; value: string | null; detail: string | null; at: Date };

const columns = `id::text, code, title, summary, category, severity, status, detected_at, occurred_at, opened_at, data_categories, holders_count, holders_basis,
  crit_sensitive, crit_vulnerable, crit_financial, crit_authentication, crit_confidentiality, crit_large_scale, risk_relevant, risk_assessed_at, containment,
  anpd_decision, anpd_reason, anpd_decided_at, anpd_communicated_at, anpd_reference, anpd_due_at,
  holders_decision, holders_reason, holders_decided_at, holders_communicated_at, holders_reference, holders_due_at, lessons, closed_at, workspace_id::text`;
// SQL montado só com constantes (sem interpolar valores nem nomes de coluna dentro das consultas).
const selectIncident = 'SELECT ' + columns + ' FROM incident';
export const codePattern = /^INC-[0-9]{4}-[A-Z0-9]{8}$/;
export const isIncidentCode = (value: string) => codePattern.test(value);
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => `INC-${new Date().getUTCFullYear()}-${Array.from(randomBytes(8), byte => alphabet[byte % alphabet.length]).join('')}`;

// Escopo do registro. Sem workspace = plataforma (responsáveis de privacidade da CEZBYTE, com 2FA). Com workspace = incidentes do próprio
// workspace, só para o DONO dele (controlador; modelo B). Cada consulta filtra por workspace_id, então um escopo nunca enxerga o outro.
export type Scope = { workspace?: string };
export const maxOpenWorkspaceIncidents = 100;
export async function authorize(tx: Queryable, actor: string, token: string, scope: Scope = {}) {
  if (!scope.workspace) {
    if (!await lockSession(tx, actor, hashToken(token))) throw new PrivacyError(403, 'Sessão inválida.');
    if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.');
    await requireActiveFactor(tx, actor, 'officer', token);
    return;
  }
  // Sessão -> taxa por workspace -> associação (workspace FOR SHARE, dono conferido no SQL) -> incidente.
  if (!await lockSession(tx, actor, hashToken(token), scope.workspace)) throw new PrivacyError(403, 'Sessão inválida.');
  await lockRate(tx, 'incident.workspace', scope.workspace);
  const { rows } = await tx.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2 FOR SHARE', [scope.workspace, actor]).catch(accessLockError);
  if (!rows.length) throw new PrivacyError(404, 'Página indisponível.');
}
// Leitura (sem trava): o mesmo critério de acesso. Plataforma exige responsável com 2FA; workspace exige o dono, conferido no banco.
async function authorizeRead(db: Queryable, actor: string, token: string, scope: Scope) {
  if (!scope.workspace) {
    if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.');
    await requireActiveFactor(db, actor, 'officer', token);
    return;
  }
  const { rows } = await db.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2', [scope.workspace, actor]);
  if (!rows.length) throw new PrivacyError(404, 'Página indisponível.');
}
export async function addEvent(tx: Queryable, incident: string, actor: string, action: typeof incidentEventActionsV2[number], value?: string | null, detail?: string | null) {
  await tx.query('INSERT INTO incident_event (incident_id, actor_id, action, value, detail) VALUES ($1,$2,$3,$4,$5)', [incident, actor, action, value ?? null, detail ?? null]);
}

// Hora de Brasília (UTC-3, sem horário de verão desde 2019) no formato "AAAA-MM-DD HH:MM", ou vazio para "agora".
function moment(value: unknown, label: string, optional: boolean): Date | null {
  const text = typeof value === 'string' ? value.trim().replace('T', ' ') : '';
  if (!text) { if (optional) return null; return new Date(); }
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(text);
  const [year, month, day, hour, minute] = match ? match.slice(1).map(Number) : [];
  const date = match ? new Date(Date.UTC(year, month - 1, day, hour + 3, minute)) : undefined;
  // Datas inexistentes (31/02, 25h) rolariam para outro dia: confere os componentes de volta.
  const back = date ? new Date(date.getTime() - 3 * 3_600_000) : undefined;
  if (!date || !back || back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day || back.getUTCHours() !== hour || back.getUTCMinutes() !== minute) {
    throw new PrivacyError(400, `${label}: use AAAA-MM-DD HH:MM (horário de Brasília).`);
  }
  const now = Date.now();
  if (date.getTime() > now + 60_000) throw new PrivacyError(400, `${label}: não pode estar no futuro.`);
  if (date.getTime() < now - 5 * 366 * 86_400_000) throw new PrivacyError(400, `${label}: data antiga demais.`);
  return date;
}

export type OpenInput = { title?: string; summary?: string; category?: string; severity?: string; detected?: string; occurred?: string };
export function openIncident(db: Database, actor: string, token: string, input: OpenInput, env: NodeJS.ProcessEnv = process.env, scope: Scope = {}) {
  return db.transaction(async tx => {
    await authorize(tx, actor, token, scope);
    if (scope.workspace) await restrictRows(db, tx, 'controller', actor, scope.workspace);
    if (scope.workspace) {
      const { rows: [open] } = await tx.query<{ total: number }>("SELECT count(*)::int AS total FROM incident WHERE workspace_id = $1 AND status = 'open'", [scope.workspace]);
      if (open.total >= maxOpenWorkspaceIncidents) throw new PrivacyError(409, `Limite de ${maxOpenWorkspaceIncidents} incidentes abertos neste workspace. Encerre algum antes de abrir outro.`);
    }
    const title = clean(input.title, 3, 120, 'Título') as string;
    const summary = clean(input.summary, 10, 2000, 'Resumo') as string;
    const category = oneOf(incidentCategories, input.category, 'Categoria');
    const severity = oneOf(incidentSeverities, input.severity, 'Gravidade');
    const detected = moment(input.detected, 'Data da ciência', false) as Date;
    const occurred = moment(input.occurred, 'Data da ocorrência', true);
    if (occurred && occurred.getTime() > detected.getTime()) throw new PrivacyError(400, 'A ocorrência não pode ser depois da ciência.');
    const due = addBusinessDays(detected, noticeBusinessDays(env));
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      const { rows: [row] } = await tx.query<{ id: string }>(`INSERT INTO incident (code, title, summary, category, severity, detected_at, occurred_at, opened_by, anpd_due_at, holders_due_at, workspace_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10) ON CONFLICT (code) DO NOTHING RETURNING id::text`, [code, title, summary, category, severity, detected, occurred, actor, due, scope.workspace ?? null]);
      if (!row) continue;
      await addEvent(tx, row.id, actor, 'opened', `${category}/${severity}`, `Prazos de referência para as comunicações: ${noticeBusinessDays(env)} dias úteis a partir da ciência (PENDENTE_DE_VALIDACAO).`);
      return code;
    }
    throw new PrivacyError(503, 'Não foi possível gerar o código agora. Tente de novo.');
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); return result; });
}

// Núcleo comum: autoriza, trava o incidente, recusa o que já foi encerrado e executa a mudança, que deve gravar o evento correspondente.
async function change(db: Database, actor: string, token: string, code: string, scope: Scope, work: (tx: Queryable, row: IncidentRow) => Promise<void>) {
  if (!codePattern.test(code)) throw new PrivacyError(404, 'Incidente indisponível.');
  await db.transaction(async tx => {
    await authorize(tx, actor, token, scope);
    if (scope.workspace) await restrictRows(db, tx, 'controller', actor, scope.workspace);
    const { rows: [row] } = await tx.query<IncidentRow>(selectIncident + ` WHERE code = $1 AND workspace_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE`, [code, scope.workspace ?? null]);
    if (!row) throw new PrivacyError(404, 'Incidente indisponível.');
    if (row.status === 'closed') throw new PrivacyError(409, 'O incidente está encerrado e não aceita mudanças.');
    await work(tx, row);
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); });
}

export function classifyIncident(db: Database, actor: string, token: string, code: string, input: { severity?: string; category?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const severity = oneOf(incidentSeverities, input.severity, 'Gravidade');
    const category = oneOf(incidentCategories, input.category, 'Categoria');
    await tx.query('UPDATE incident SET severity = $2, category = $3 WHERE id = $1', [row.id, severity, category]);
    await addEvent(tx, row.id, actor, 'classified', `${category}/${severity}`);
  });
}

export function setImpact(db: Database, actor: string, token: string, code: string, input: { categories?: string[]; count?: string; basis?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const categories = [...new Set((input.categories ?? []).map(item => oneOf(incidentDataCategories, item, 'Categoria de dados')))];
    if (!categories.length) throw new PrivacyError(400, 'Indique ao menos uma categoria de dados afetada.');
    const basis = oneOf(['exact', 'estimate', 'unknown'] as const, input.basis || 'unknown', 'Base da contagem');
    const rawCount = (input.count ?? '').trim();
    if (basis === 'unknown' && rawCount) throw new PrivacyError(400, 'Com contagem desconhecida, deixe o número em branco.');
    if (basis !== 'unknown' && !/^\d{1,9}$/.test(rawCount)) throw new PrivacyError(400, 'Informe a quantidade de titulares (número inteiro).');
    const count = basis === 'unknown' ? null : Number(rawCount);
    await tx.query('UPDATE incident SET data_categories = $2, holders_count = $3, holders_basis = $4 WHERE id = $1', [row.id, categories, count, basis]);
    await addEvent(tx, row.id, actor, 'impact', count === null ? 'titulares: desconhecido' : `titulares: ${count} (${basis})`, `Categorias: ${categories.join(', ')}`);
  });
}

export function assessRisk(db: Database, actor: string, token: string, code: string, input: { criteria?: string[]; relevant?: string; notes?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const chosen = new Set((input.criteria ?? []).map(item => oneOf(Object.keys(riskCriteria) as Criterion[], item, 'Critério')));
    const relevant = oneOf(['yes', 'no'] as const, input.relevant, 'Conclusão do risco') === 'yes';
    const notes = clean(input.notes, 10, 1500, 'Fundamentação do risco') as string;
    await tx.query(`UPDATE incident SET crit_sensitive = $2, crit_vulnerable = $3, crit_financial = $4, crit_authentication = $5, crit_confidentiality = $6,
      crit_large_scale = $7, risk_relevant = $8, risk_assessed_at = clock_timestamp(), risk_assessed_by = $9 WHERE id = $1`,
    [row.id, ...(Object.keys(riskCriteria) as Criterion[]).map(key => chosen.has(key)), relevant, actor]);
    await addEvent(tx, row.id, actor, 'risk', relevant ? 'risco relevante' : 'risco não relevante', `Critérios: ${[...chosen].map(key => riskCriteria[key]).join('; ') || 'nenhum'}. ${notes}`);
  });
}

export function setContainment(db: Database, actor: string, token: string, code: string, input: { state?: string; note?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const state = oneOf(Object.keys(containmentLabels) as Containment[], input.state, 'Situação da contenção');
    const note = clean(input.note, 10, 1500, 'Descrição da contenção') as string;
    await tx.query('UPDATE incident SET containment = $2 WHERE id = $1', [row.id, state]);
    await addEvent(tx, row.id, actor, 'containment', state, note);
  });
}

export function decideNotice(db: Database, actor: string, token: string, code: string, input: { notice?: string; decision?: string; reason?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const notice = oneOf(['anpd', 'holders'] as const, input.notice, 'Destinatário');
    const decision = oneOf(['notify', 'dont_notify'] as const, input.decision, 'Decisão');
    if (row.risk_relevant === null) throw new PrivacyError(409, 'Avalie o risco antes de decidir sobre a comunicação.');
    if (row[`${notice}_communicated_at`]) throw new PrivacyError(409, 'A comunicação já foi realizada; a decisão não muda.');
    const reason = decision === 'dont_notify' ? clean(input.reason, 10, 1500, 'Justificativa') : clean(input.reason, 10, 1500, 'Justificativa', true);
    await tx.query(`UPDATE incident SET
      anpd_decision = CASE WHEN $4 = 'anpd' THEN $2 ELSE anpd_decision END, anpd_reason = CASE WHEN $4 = 'anpd' THEN $3 ELSE anpd_reason END,
      anpd_decided_at = CASE WHEN $4 = 'anpd' THEN clock_timestamp() ELSE anpd_decided_at END,
      holders_decision = CASE WHEN $4 = 'holders' THEN $2 ELSE holders_decision END, holders_reason = CASE WHEN $4 = 'holders' THEN $3 ELSE holders_reason END,
      holders_decided_at = CASE WHEN $4 = 'holders' THEN clock_timestamp() ELSE holders_decided_at END WHERE id = $1`, [row.id, decision, reason, notice]);
    await addEvent(tx, row.id, actor, 'decision', `${notice === 'anpd' ? 'ANPD' : 'titulares'}: ${decision === 'notify' ? 'comunicar' : 'não comunicar'}`, reason);
  });
}

export function markCommunicated(db: Database, actor: string, token: string, code: string, input: { notice?: string; reference?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const notice = oneOf(['anpd', 'holders'] as const, input.notice, 'Destinatário');
    if (row[`${notice}_decision`] !== 'notify') throw new PrivacyError(409, 'Registre antes a decisão de comunicar.');
    if (row[`${notice}_communicated_at`]) throw new PrivacyError(409, 'A comunicação já foi registrada.');
    const reference = clean(input.reference, 1, 80, 'Referência do envio', true);
    await tx.query(`UPDATE incident SET
      anpd_communicated_at = CASE WHEN $3 = 'anpd' THEN clock_timestamp() ELSE anpd_communicated_at END, anpd_reference = CASE WHEN $3 = 'anpd' THEN $2 ELSE anpd_reference END,
      holders_communicated_at = CASE WHEN $3 = 'holders' THEN clock_timestamp() ELSE holders_communicated_at END, holders_reference = CASE WHEN $3 = 'holders' THEN $2 ELSE holders_reference END
      WHERE id = $1`, [row.id, reference, notice]);
    await addEvent(tx, row.id, actor, 'communicated', notice === 'anpd' ? 'ANPD' : 'titulares', reference);
  });
}

export function addNote(db: Database, actor: string, token: string, code: string, input: { note?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    await addEvent(tx, row.id, actor, 'note', null, clean(input.note, 3, 1500, 'Anotação'));
  });
}

export function closeIncident(db: Database, actor: string, token: string, code: string, input: { lessons?: string }, scope: Scope = {}) {
  return change(db, actor, token, code, scope, async (tx, row) => {
    const lessons = clean(input.lessons, 10, 2000, 'Lições aprendidas') as string;
    const missing: string[] = [];
    if (row.risk_relevant === null) missing.push('avaliação de risco');
    if (row.containment !== 'contained') missing.push('contenção concluída');
    for (const notice of ['anpd', 'holders'] as const) {
      const name = notice === 'anpd' ? 'ANPD' : 'titulares';
      if (!row[`${notice}_decision`]) missing.push(`decisão sobre comunicar ${notice === 'anpd' ? 'a ANPD' : 'os titulares'}`);
      else if (row[`${notice}_decision`] === 'notify' && !row[`${notice}_communicated_at`]) missing.push(`comunicação realizada (${name})`);
    }
    if (missing.length) throw new PrivacyError(409, `Para encerrar falta: ${missing.join('; ')}.`);
    await tx.query("UPDATE incident SET status = 'closed', closed_at = clock_timestamp(), closed_by = $2, lessons = $3 WHERE id = $1", [row.id, actor, lessons]);
    await addEvent(tx, row.id, actor, 'closed', null, lessons);
  });
}

// ---- Consulta e exportação -----------------------------------------------------------------------------------------------

export async function listIncidents(db: Database, actor: string, token: string, filter: 'open' | 'all' = 'open', scope: Scope = {}) {
  await authorizeRead(db, actor, token, scope);
  return scopedRead(db, 'controller', actor, scope.workspace, async tx => {
    const { rows } = await tx.query<IncidentRow>(selectIncident + ` WHERE ($1 = 'all' OR status = 'open') AND workspace_id IS NOT DISTINCT FROM $2::uuid
      ORDER BY (status = 'closed'), opened_at DESC LIMIT 200`, [filter, scope.workspace ?? null]);
    return rows;
  });
}
export async function getIncident(db: Database, actor: string, token: string, code: string, scope: Scope = {}) {
  await authorizeRead(db, actor, token, scope);
  if (!codePattern.test(code)) return undefined;
  return scopedRead(db, 'controller', actor, scope.workspace, async tx => {
    const { rows: [row] } = await tx.query<IncidentRow>(selectIncident + ` WHERE code = $1 AND workspace_id IS NOT DISTINCT FROM $2::uuid`, [code, scope.workspace ?? null]);
    if (!row) return undefined;
    const { rows: events } = await tx.query<IncidentEvent>('SELECT e.id::text, e.actor_id::text, e.action, e.value, e.detail, e.at FROM incident_event e WHERE e.incident_id = $1 ORDER BY e.id', [row.id]);
    return { incident: row, events };
  });
}
// Painel da central de privacidade: contagens simples para o responsável (sem exigir a 2FA para mostrar o número).
export async function incidentCounts(db: Database, actor: string, scope: Scope = {}) {
  if (scope.workspace ? !(await db.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2', [scope.workspace, actor])).rows.length : !isOfficer(actor)) return undefined;
  return scopedRead(db, 'controller', actor, scope.workspace, async tx => {
    const rows = await tx.query<IncidentRow>(selectIncident + ` WHERE status = 'open' AND workspace_id IS NOT DISTINCT FROM $1::uuid LIMIT 500`, [scope.workspace ?? null]).then(result => result.rows);
    const states = rows.flatMap(row => [noticeAttention(row, 'anpd'), noticeAttention(row, 'holders')]);
    return { open: rows.length, overdue: states.filter(item => item === 'overdue').length, soon: states.filter(item => item === 'soon').length };
  });
}

export const exportSchema = 'talkbyte.incident.v1';
// Exportação em JSON para envio manual (à ANPD, ao controlador ou ao jurídico). Registra o evento "exported" na linha do tempo.
export function exportIncident(db: Database, actor: string, token: string, code: string, scope: Scope = {}) {
  if (!codePattern.test(code)) return Promise.resolve(undefined);
  return db.transaction(async tx => {
    await authorize(tx, actor, token, scope);
    if (scope.workspace) await restrictRows(db, tx, 'controller', actor, scope.workspace);
    const { rows: [row] } = await tx.query<IncidentRow>(selectIncident + ` WHERE code = $1 AND workspace_id IS NOT DISTINCT FROM $2::uuid FOR UPDATE`, [code, scope.workspace ?? null]);
    if (!row) return undefined;
    await addEvent(tx, row.id, actor, 'exported');
    const { rows: events } = await tx.query<IncidentEvent>('SELECT e.id::text, e.actor_id::text, e.action, e.value, e.detail, e.at FROM incident_event e WHERE e.incident_id = $1 ORDER BY e.id', [row.id]);
    const iso = (date: Date | null) => date ? date.toISOString() : null;
    return {
      schema: exportSchema, exported_at: new Date().toISOString(),
      notice: scope.workspace ? 'Registro do controlador (dono do workspace) no TalkByte. Não contém dados pessoais de titulares, apenas categorias e contagens. Prazos e critérios são referências PENDENTE_DE_VALIDACAO pelo jurídico.' : 'Registro interno do TalkByte. Não contém dados pessoais de titulares, apenas categorias e contagens. Prazos e critérios são referências PENDENTE_DE_VALIDACAO pelo jurídico.',
      incident: {
        code: row.code, title: row.title, summary: row.summary, category: row.category, severity: row.severity, status: row.status,
        detected_at: iso(row.detected_at), occurred_at: iso(row.occurred_at), opened_at: iso(row.opened_at), closed_at: iso(row.closed_at),
        data_categories: row.data_categories, holders_count: row.holders_count, holders_basis: row.holders_basis,
        risk: { relevant: row.risk_relevant, assessed_at: iso(row.risk_assessed_at), criteria: Object.fromEntries((Object.keys(riskCriteria) as Criterion[]).map(key => [key, row[key]])) },
        containment: row.containment,
        anpd: { due_at: iso(row.anpd_due_at), decision: row.anpd_decision, reason: row.anpd_reason, decided_at: iso(row.anpd_decided_at), communicated_at: iso(row.anpd_communicated_at), reference: row.anpd_reference },
        holders: { due_at: iso(row.holders_due_at), decision: row.holders_decision, reason: row.holders_reason, decided_at: iso(row.holders_decided_at), communicated_at: iso(row.holders_communicated_at), reference: row.holders_reference },
        lessons: row.lessons
      },
      timeline: events.map(event => ({ id: event.id, at: event.at.toISOString(), action: event.action, value: event.value, detail: event.detail }))
    };
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); return result; });
}
