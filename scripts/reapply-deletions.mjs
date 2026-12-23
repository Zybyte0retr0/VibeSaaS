// Reaplica as exclusões depois de restaurar um backup (LGPD, seção 10). Não aceita senha na linha de comando.
// Uso: node scripts/reapply-deletions.mjs [--all] [--file CAMINHO] [--export CAMINHO]
//   Banco: TALKBYTE_DATA (PGlite) ou TALKBYTE_PG_SOCKET + PGDATABASE + PGUSER (PostgreSQL), como o servidor.
//   --file     importa o registro externo (JSON por linha com tipo e identificador) e reaplica o que o banco não conhecia;
//              o arquivo é regravado com a união. Padrão: TALKBYTE_DELETION_LEDGER_FILE.
//   --all      reconfere todas as entradas do registro, não só as novas.
//   --export   só grava o registro atual do banco no arquivo indicado (sem reaplicar).
// Pare o servidor antes: o comando abre o banco como o servidor abriria.
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { openDatabase } from '../apps/web/src/database.ts';
import { serverData } from '../apps/web/src/desktop.ts';
import { exportLedger, reapplyDeletions, syncLedgerFile } from '../apps/web/src/lifecycle.ts';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const file = value('--file') ?? process.env.TALKBYTE_DELETION_LEDGER_FILE;
const target = value('--export');
for (const path of [file, target]) if (path && !isAbsolute(path)) { console.error('Use caminhos absolutos.'); process.exit(2); }

const path = resolve(serverData(process.env, process.platform, homedir()));
const socket = process.env.TALKBYTE_PG_SOCKET;
// Um caminho errado criaria um banco vazio e o comando responderia como se tivesse tratado o banco de verdade.
if (socket === undefined && !existsSync(join(path, 'PG_VERSION'))) {
  console.error(`Não há banco do TalkByte em ${path}. Defina TALKBYTE_DATA com o mesmo caminho usado pelo servidor.`);
  process.exit(2);
}
const db = socket === undefined ? await openDatabase(path, { keyDir: dirname(path) })
  : await (await import('../apps/web/src/postgres.ts')).openPostgres(socket, process.env.PGDATABASE ?? '', process.env.PGUSER ?? '', { keyDir: dirname(path) });
let code = 0;
try {
  if (target) {
    const { text } = await exportLedger(db);
    await writeFile(target, text, { mode: 0o600 });
    console.log(`Registro gravado: ${text ? text.split('\n').length - 1 : 0} entradas.`);
  } else if (file) {
    const result = await syncLedgerFile(db, file);
    console.log(`Importadas ${result.imported} entradas novas; reaplicadas: ${JSON.stringify(result.reapplied)}; arquivo com ${result.exported} entradas.`);
    if (flag('--all')) console.log('Reconferência completa:', JSON.stringify(await reapplyDeletions(db, { all: true })));
  } else {
    console.log('Reaplicadas:', JSON.stringify(await reapplyDeletions(db, { all: flag('--all') })));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Falha ao reaplicar as exclusões.');
  code = 1;
} finally {
  await db.close();
}
process.exitCode = code;
