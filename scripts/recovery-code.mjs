// Código de recuperação emitido pelo responsável do servidor, para conta SEM chave de recuperação. Não existe tela nem rota para isto.
// ANTES de rodar, confirme a identidade da pessoa: docs/RECUPERACAO_DE_CONTA.md.
// Uso: node scripts/recovery-code.mjs (--account ID | --user USUARIO) --reason senha-esquecida|2fa-de-terceiro|aparelho-perdido|outro
//        --confirm "RECUPERAR <8 primeiros do id>" [--wait-hours 72] [--valid-hours 48]
//   Sem --confirm, o comando só mostra a conta e a frase esperada; nada é gravado.
//   Banco: TALKBYTE_DATA (PGlite) ou TALKBYTE_PG_SOCKET + PGDATABASE + PGUSER (PostgreSQL), como o servidor. Pare o servidor antes (PGlite).
//   O código aparece UMA vez, só vale depois da espera e a pessoa (ou quem estiver na conta) pode cancelar pelo aviso "Não fui eu".
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { openDatabase } from '../apps/web/src/database.ts';
import { serverData } from '../apps/web/src/desktop.ts';
import { issueOperatorCode, OperatorError } from '../apps/web/src/recovery.ts';

const args = process.argv.slice(2);
const value = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const id = value('--account')?.trim().toLowerCase();
const user = value('--user')?.trim().toLowerCase();
const fail = message => { console.error(message); process.exit(2); };
if (Boolean(id) === Boolean(user)) fail('Informe exatamente um: --account ID ou --user USUARIO.');
if (id && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) fail('Id de conta inválido (use o id inteiro).');
const hours = name => value(name) === undefined ? undefined : Number(value(name));

const path = resolve(serverData(process.env, process.platform, homedir()));
const socket = process.env.TALKBYTE_PG_SOCKET;
// Um caminho errado criaria um banco vazio em vez de abrir o do servidor.
if (socket === undefined && !existsSync(join(path, 'PG_VERSION'))) fail(`Não há banco do TalkByte em ${path}. Defina TALKBYTE_DATA com o mesmo caminho usado pelo servidor.`);
const db = socket === undefined ? await openDatabase(path, { keyDir: dirname(path) })
  : await (await import('../apps/web/src/postgres.ts')).openPostgres(socket, process.env.PGDATABASE ?? '', process.env.PGUSER ?? '', { keyDir: dirname(path) });
let code = 0;
try {
  const { rows: [account] } = await db.query(`SELECT id::text, username FROM account WHERE ${id ? 'id = $1::uuid' : 'username = $1'} AND removed_at IS NULL`, [id ?? user]);
  if (!account) throw new OperatorError('Conta não encontrada.');
  const phrase = `RECUPERAR ${account.id.slice(0, 8)}`;
  if (value('--confirm') !== phrase) throw new OperatorError(`Conta ${account.username} (${account.id}). Nada foi gravado. Para emitir, repita com --confirm "${phrase}".`);
  const issued = await issueOperatorCode(db, { account: account.id, reason: value('--reason') ?? '', waitHours: hours('--wait-hours'), validHours: hours('--valid-hours') });
  console.log(`Código (mostrado só agora): ${issued.code}`);
  console.log(`Passa a valer em ${issued.ready.toISOString()} e vence em ${issued.expires.toISOString()} (horários em UTC).`);
} catch (error) {
  console.error(error instanceof OperatorError ? error.message : 'Falha ao emitir o código.');
  code = 1;
} finally {
  await db.close();
}
process.exitCode = code;
