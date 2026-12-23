import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Mascaramento dos logs de processo (LGPD, seção 12): nenhum console.* do servidor imprime e-mail, token, senha nem IP completo.
// Parte 1 (estática): todo console.* de apps/web/src imprime texto fixo, salvo as exceções listadas aqui, cada uma com a razão.
// Parte 2 (dinâmica): falhas forçadas com dados sensíveis nas mensagens de erro; a saída capturada não pode conter nenhum deles.
const root = new URL('../apps/web/src/', import.meta.url);

function sources(dir: URL): string[] {
  return readdirSync(dir).flatMap(name => {
    const url = new URL(name + (statSync(new URL(name, dir)).isDirectory() ? '/' : ''), dir);
    return name.endsWith('.ts') ? [url.pathname] : statSync(url).isDirectory() ? sources(url) : [];
  });
}

// Chamadas com argumento dinâmico, aceitas porque o conteúdo é de configuração ou erro do próprio sistema, nunca dado de titular.
const allowed: { file: string; pattern: RegExp; why: string }[] = [
  { file: 'retention.ts', pattern: /Falha na tarefa de retenção \$\{name\}\./, why: 'name é o nome fixo da tarefa de retenção' },
  { file: 'secrets-migration.ts', pattern: /AVISO ao administrador: segredos do servidor indisponíveis \(\$\{detail\}\)/, why: 'detail só lista identificadores de chave (keyId), nunca o segredo' },
  { file: 'server.ts', pattern: /console\.error\(error\.message\);\n\s*res\.writeHead\(500/, why: 'SecretKeyError: mensagens fixas de configuração da chave, sem segredo' },
  { file: 'main.ts', pattern: /Registro de exclusões: \$\{synced\.imported\}/, why: 'contagens' },
  { file: 'main.ts', pattern: /console\.error\(error instanceof Error \? error\.message : 'Falha ao sincronizar o registro de exclusões\.'\)/, why: 'erro de arquivo/caminho de configuração do operador' },
  { file: 'main.ts', pattern: /console\.error\(error\.message\);\n  process\.exitCode = 1;/, why: 'erro de listen (porta em uso), configuração do operador' },
  { file: 'main.ts', pattern: /TalkByte escutando em \$\{host\}:\$\{port\}/, why: 'endereço em que o servidor escuta (configuração), não é cliente' },
  { file: 'main.ts', pattern: /console\.error\(`TalkByte: \$\{error instanceof Error \? error\.message/, why: 'erro de configuração de rede do operador na partida (host-guard.ts), antes de qualquer cliente' },
  { file: 'main.ts', pattern: /console\.warn\(warning\);/, why: 'aviso de texto fixo devolvido por checkExposure' }
];

test('estático: todo console.* do servidor imprime texto fixo ou está na lista de exceções justificadas', () => {
  const found: string[] = [];
  for (const path of sources(root)) {
    const text = readFileSync(path, 'utf8');
    for (const match of text.matchAll(/console\.(?:log|error|warn|info|debug)\(/g)) {
      const start = match.index ?? 0;
      const call = text.slice(start, text.indexOf(';', start) + 1);
      const literal = /^console\.\w+\((?:'[^'$\\]*'|"[^"$\\]*"|`[^`$\\]*`)\)/.test(call);
      const file = path.split('/').pop() ?? path;
      const exception = allowed.some(item => item.file === file && item.pattern.test(text.slice(start, start + 400)));
      if (!literal && !exception) found.push(`${file}: ${call.slice(0, 120)}`);
    }
  }
  assert.deepEqual(found, [], 'console.* com argumento dinâmico sem exceção justificada em tests/log-masking.test.ts');
  assert(allowed.every(item => item.why.length > 5));
});

test('dinâmico: falhas com e-mail, token, senha e IP completo nas mensagens de erro não chegam ao console', { timeout: 60000 }, async () => {
  const captured: string[] = [];
  const names = ['log', 'error', 'warn', 'info', 'debug'] as const;
  const originals = Object.fromEntries(names.map(name => [name, console[name]]));
  for (const name of names) console[name] = (...args: unknown[]) => { captured.push(args.map(item => item instanceof Error ? `${item.name}: ${item.message}\n${item.stack}` : String(item)).join(' ')); };
  const email = 'titular-sigiloso@example.test';
  const password = 'SENHA-SINTETICA-LOG-77';
  const address = '198.51.100.77';
  const secrets = [email, password, address, '198.51.100'];
  const real = await openDatabase();
  let trap = false;
  const db = new Proxy(real, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (property === 'query') return async (sql: string, params?: unknown[]) => {
        if (trap && /audit_event|SELECT 1$/.test(sql)) throw new Error(`falha simulada ${email} ${password} ${address} ${JSON.stringify(params)}`);
        return target.query(sql, params);
      };
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  const server = createTalkByteServer(db, undefined, undefined, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bound = server.address();
  assert(bound && typeof bound !== 'string');
  const origin = `http://127.0.0.1:${bound.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, 'X-Forwarded-For': address, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  let token = '';
  try {
    const registered = await send('POST', '/register', { name: 'Ana', email, age: '1', password, username: 'ana-dev' });
    token = registered.headers.getSetCookie().map(item => item.split(';')[0]).find(item => item.startsWith('tb_session=')) ?? '';
    secrets.push(token.split('=')[1]);
    await send('POST', '/login', { email, password: 'errada-errada-errada' });
    await send('POST', '/login', { email: 'outro@example.test', password });
    trap = true;
    const health = await send('GET', '/health');
    assert.equal(health.status, 500, 'falha forçada vira 500 genérico');
    await send('POST', '/login', { email, password: 'errada-errada-errada' });
    await send('POST', '/login/passkey/options');
    trap = false;
    await send('GET', '/settings', {}, token);
  } finally {
    for (const name of names) console[name] = originals[name] as never;
    server.closeAllConnections(); server.close(); await real.close();
  }
  assert(captured.length > 0, 'a falha forçada precisa ter gerado alguma linha de log');
  const output = captured.join('\n');
  for (const secret of secrets) assert.equal(output.includes(secret), false, `o log contém ${secret.slice(0, 6)}...`);
  assert.doesNotMatch(output, /[\w.-]+@[\w.-]+\.\w+/, 'nenhum e-mail');
  assert.doesNotMatch(output, /\b\d{1,3}(?:\.\d{1,3}){3}\b/, 'nenhum IPv4 completo');
  assert.match(output, /Falha ao registrar evento de auditoria\./);
  assert.match(output, /Falha interna ao processar requisição\./);
});
