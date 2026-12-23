// Verifica o encadeamento por hash da trilha de auditoria (LGPD, seção 12) e aponta o PRIMEIRO elo quebrado.
// Uso: node scripts/verify-audit-chain.mjs [--head HASH]
//   Banco: TALKBYTE_DATA (PGlite) ou TALKBYTE_PG_SOCKET + PGDATABASE + PGUSER (PostgreSQL), como o servidor. Pare o servidor antes (PGlite).
//   --head compara o hash da ponta com uma cópia guardada fora do banco (detecta corte do final e recomposição completa).
//   Com TALKBYTE_AUDIT_HEAD_FILE (arquivo mantido pelo agendador do servidor) também confere o arquivo inteiro contra o banco.
//   Saída 0 = íntegra; 1 = quebrada ou ponta diferente; 2 = uso incorreto.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { openDatabase } from '../apps/web/src/database.ts';
import { serverData } from '../apps/web/src/desktop.ts';
import { breakLabels, checkHeadFile, headStateLabels, verifyChain } from '../apps/web/src/audit-chain.ts';

const args = process.argv.slice(2);
const at = args.indexOf('--head');
const expected = at >= 0 ? args[at + 1] : undefined;
if (expected !== undefined && !/^[0-9a-f]{64}$/.test(expected)) { console.error('--head pede o hash de 64 caracteres hexadecimais.'); process.exit(2); }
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
  const report = await verifyChain(db);
  if (!report.ok) {
    console.error(`CADEIA QUEBRADA: ${report.broken.seq === null ? 'evento' : `sequência ${report.broken.seq}, evento`} ${report.broken.id}: ${breakLabels[report.broken.reason]}. Eventos anteriores íntegros: ${report.checked}.`);
    code = 1;
  } else {
    console.log(`Cadeia íntegra: ${report.checked} eventos verificados; ${report.before} anteriores ao encadeamento (sem hash).`);
    console.log(`Hash da ponta (sequência ${report.last ?? '-'}): ${report.head ?? '-'}`);
    const copy = await checkHeadFile(db, process.env.TALKBYTE_AUDIT_HEAD_FILE);
    if (copy.state !== 'off') console.log(headStateLabels[copy.state]);
    if (copy.state === 'cut' || copy.state === 'altered' || copy.state === 'unreadable') code = 1;
    if (expected !== undefined && expected !== report.head) { console.error('A ponta NÃO confere com o hash informado: eventos podem ter sido cortados ou a cadeia refeita.'); code = 1; }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Falha na verificação.');
  code = 1;
} finally {
  await db.close();
}
process.exitCode = code;
