import type { Queryable } from './database.ts';

// Crianças e adolescentes (LGPD art. 14, fase 5). O TalkByte NÃO coleta data de nascimento nem documento: só uma DECLARAÇÃO de idade mínima,
// gravada no registro imutável de consentimentos (consent_record, finalidade age_declaration, versão "min-N" com a idade vigente, origem
// signup ou login). Cadastro novo exige a declaração. Conta anterior à regra não é bloqueada: a declaração é pedida no próximo login e na
// central de privacidade, com "agora não". PENDENTE_DE_VALIDACAO (jurídico): o valor da idade mínima (padrão 18) e a adequação ao ECA Digital
// (Lei 15.211/2025) e ao art. 14 da LGPD. A declaração não é verificação de idade e não prova nada além do que a pessoa afirmou.

export const defaultMinAge = 18;
// TALKBYTE_MIN_AGE: inteiro de 10 a 21; qualquer outro valor volta ao padrão.
export function minAge(env: NodeJS.ProcessEnv = process.env) {
  const raw = (env.TALKBYTE_MIN_AGE ?? '').trim();
  if (!/^\d{2}$/.test(raw)) return defaultMinAge;
  const value = Number(raw);
  return value >= 10 && value <= 21 ? value : defaultMinAge;
}
export const ageVersion = (age: number) => `min-${age}`;
export const ageStatement = (age = minAge()) => `Declaro ter pelo menos ${age} anos de idade.`;

export async function recordAgeDeclaration(tx: Queryable, account: string, source: 'signup' | 'login', env: NodeJS.ProcessEnv = process.env) {
  await tx.query("INSERT INTO consent_record (account_id, purpose, version, granted, source) VALUES ($1,'age_declaration',$2,true,$3)", [account, ageVersion(minAge(env)), source]);
}

// Precisa declarar quando não há declaração para a idade mínima vigente (ou maior). Subir a idade mínima pede de novo; baixar, não.
export async function needsAgeDeclaration(db: Queryable, account: string, env: NodeJS.ProcessEnv = process.env) {
  const { rows } = await db.query<{ version: string }>("SELECT version FROM consent_record WHERE account_id = $1 AND purpose = 'age_declaration' AND granted ORDER BY id DESC LIMIT 20", [account]);
  const need = minAge(env);
  return !rows.some(row => /^min-\d{2}$/.test(row.version) && Number(row.version.slice(4)) >= need);
}
