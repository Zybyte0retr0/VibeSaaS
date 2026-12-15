import { spawnSync } from 'node:child_process';

// Mesmo comando em Node 24 e 26: o código só usa sintaxe TypeScript apagável (tsconfig erasableSyntaxOnly),
// então nenhuma flag experimental é necessária. Argumentos extras viram arquivos ou opções do node --test.
if (!process.env.TALKBYTE_TEST_SOCKET) {
  console.log('Aviso: os testes marcados "PostgreSQL" são pulados sem TALKBYTE_TEST_SOCKET (cluster PostgreSQL descartável); '
    + 'o resultado "skipped" é esperado. Veja docs/POSTGRES_COMPATIBILITY.md.');
}
const args = process.argv.slice(2);
const result = spawnSync(process.execPath, ['--test', ...(args.length ? args : ['tests/*.test.ts'])], { stdio: 'inherit' });
process.exitCode = result.status ?? 1;
