// Detecção local de segredos e dados pessoais em texto que seguiria para um agente de IA (LGPD-102 e LGPD-103).
// Só padrões lineares, sem retrocesso. Nada aqui guarda nem registra o texto: o resultado leva só categoria e posição.
// Credenciais bloqueiam o envio; dados pessoais são mascarados por padrão. A máscara troca o trecho por um marcador (anonimização do
// trecho); o restante do texto ainda pode identificar alguém, então isso reduz risco e não torna o texto anônimo.

export type FindingClass = 'secret' | 'personal';
export type Finding = { kind: string; label: string; class: FindingClass; start: number; end: number };

const secretRules: [string, string, RegExp][] = [
  ['private_key', 'chave privada', /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/g],
  ['aws_key', 'chave de acesso da AWS', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['github_token', 'token do GitHub', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g],
  ['slack_token', 'token do Slack', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['api_key', 'chave de API', /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}\b|\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['jwt', 'token JWT', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['bearer', 'cabeçalho de autorização', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi],
  ['url_password', 'senha em endereço', /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/]{1,64}:[^\s@/]{1,128}@/gi],
  ['assigned_secret', 'senha ou token atribuído', /\b(?:password|passwd|senha|secret|segredo|token|api[_-]?key|chave)\s*[:=]\s*["']?[^\s"']{6,}/gi]
];

const digitsOf = (text: string) => text.replace(/\D/g, '');
function cpfValid(raw: string) {
  const d = digitsOf(raw);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  for (const size of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(d[i]) * (size + 1 - i);
    if ((sum * 10) % 11 % 10 !== Number(d[size])) return false;
  }
  return true;
}
function cnpjValid(raw: string) {
  const d = digitsOf(raw);
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  for (const size of [12, 13]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(d[i]) * weights[i + 13 - size];
    if ((sum % 11 < 2 ? 0 : 11 - sum % 11) !== Number(d[size])) return false;
  }
  return true;
}
function luhnValid(raw: string) {
  const d = digitsOf(raw);
  if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let digit = Number(d[d.length - 1 - i]);
    if (i % 2 === 1 && (digit *= 2) > 9) digit -= 9;
    sum += digit;
  }
  return sum % 10 === 0;
}

const personalRules: [string, string, RegExp, ((match: string) => boolean)?][] = [
  ['cnpj', 'CNPJ', /(?<![\d.-])\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?![\d-])/g, cnpjValid],
  ['cpf', 'CPF', /(?<![\d.-])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d-])/g, cpfValid],
  ['card', 'número de cartão', /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g, luhnValid],
  ['email', 'e-mail', /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,4}/g],
  ['phone', 'telefone', /(?:\+55\s?)?\(\d{2}\)\s?9?\d{4}-?\d{4}(?!\d)|\+55\s?\d{2}\s?9?\d{4}-?\d{4}(?!\d)/g]
];

// `accept` descarta achados antes de resolver sobreposições: um achado recusado não pode esconder outro que começa dentro dele.
export function scanText(text: string, accept: (item: Finding) => boolean = () => true): Finding[] {
  const found: Finding[] = [];
  const add = (kind: string, label: string, cls: FindingClass, start: number, end: number) => found.push({ kind, label, class: cls, start, end });
  for (const [kind, label, rule] of secretRules) for (const m of text.matchAll(rule)) add(kind, label, 'secret', m.index, m.index + m[0].length);
  for (const [kind, label, rule, check] of personalRules) {
    for (const m of text.matchAll(rule)) if (!check || check(m[0])) add(kind, label, 'personal', m.index, m.index + m[0].length);
  }
  const accepted = found.filter(accept);
  accepted.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Finding[] = [];
  for (const item of accepted) {
    const last = kept[kept.length - 1];
    if (last && item.start < last.end) continue;
    kept.push(item);
  }
  return kept;
}

// Máscara do Feed: tudo aqui fica visível a outras contas, então segredos e dados pessoais óbvios saem do texto antes de gravar.
// Para não estragar código (`token: string`), a atribuição só conta quando o valor está entre aspas ou tem algum número; número de cartão
// só com 15 ou 16 dígitos iniciados em 3 a 6 (carimbos de tempo em log passam).
export function maskForFeed(text: string) {
  const findings = scanText(text, item => {
    const raw = text.slice(item.start, item.end);
    if (item.kind === 'assigned_secret') return /[:=]\s*(?:["']|\S*\d)/.test(raw);
    if (item.kind === 'card') return /^[3-6]\d{14,15}$/.test(digitsOf(raw));
    return true;
  });
  let out = '', last = 0;
  for (const item of findings) {
    out += text.slice(last, item.start) + `[oculto: ${item.label}]`;
    last = item.end;
  }
  return { text: out + text.slice(last), masked: findings.length };
}

export const hasSecret = (findings: Finding[]) => findings.some(item => item.class === 'secret');
export const labelsOf = (findings: Finding[], cls?: FindingClass) =>
  [...new Set(findings.filter(item => !cls || item.class === cls).map(item => item.label))];

// Troca cada trecho pessoal por [mascarado: tipo]. Credenciais nunca chegam aqui: elas bloqueiam o envio.
export function maskPersonal(text: string, findings: Finding[]) {
  let out = '';
  let at = 0;
  for (const item of findings) {
    if (item.class !== 'personal') continue;
    out += text.slice(at, item.start) + `[mascarado: ${item.label}]`;
    at = item.end;
  }
  return out + text.slice(at);
}
