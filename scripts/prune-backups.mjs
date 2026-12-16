// Expurga backups antigos do banco (LGPD, seção 10). Simula por padrão; só apaga com --apply.
// Uso: node scripts/prune-backups.mjs --dir CAMINHO_ABSOLUTO [--days 35] [--keep 3] [--prefix talkbyte] [--apply]
//   --days    apaga backups mais velhos que N dias (mínimo 7, padrão 35; o prazo definitivo é PENDENTE_DE_VALIDACAO).
//   --keep    nunca apaga os N backups mais recentes, mesmo vencidos (padrão 3).
// Depois de RESTAURAR qualquer backup: node scripts/reapply-deletions.mjs --all (ou abra o servidor com TALKBYTE_DELETION_LEDGER_FILE).
import { pruneBackups, PruneError } from '../apps/web/src/backup-prune.ts';

const args = process.argv.slice(2);
const value = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const number = (name, fallback) => value(name) === undefined ? fallback : Number(value(name));
const dir = value('--dir');
if (!dir) { console.error('Informe --dir com o caminho absoluto do diretório de backups.'); process.exit(2); }
try {
  const result = await pruneBackups({ dir, days: number('--days', undefined), keep: number('--keep', undefined), prefix: value('--prefix'),
    apply: args.includes('--apply'), ledgerFile: process.env.TALKBYTE_DELETION_LEDGER_FILE });
  console.log(`${result.dryRun ? 'SIMULAÇÃO (nada foi apagado). ' : ''}Backups examinados: ${result.examined}; mantidos: ${result.kept}; vencidos: ${result.expired.length}; apagados: ${result.removed.length}.`);
  for (const name of result.expired) console.log(`${result.dryRun ? 'apagaria' : 'apagado'}: ${name}`);
  if (result.dryRun && result.expired.length) console.log('Use --apply para apagar.');
} catch (error) {
  console.error(error instanceof PruneError ? error.message : 'Falha ao expurgar os backups.');
  process.exitCode = 1;
}
