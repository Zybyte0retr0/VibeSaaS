// Backup local do banco PGlite (docs/BACKUP.md). Pare o servidor antes. Com PostgreSQL use pg_dump.
// Uso: node scripts/backup.mjs list
//      node scripts/backup.mjs create
//      node scripts/backup.mjs verify NOME
//      node scripts/backup.mjs restore NOME [--confirm "RESTAURAR NOME"]     (sem --confirm só mostra o que faria)
//   Banco: TALKBYTE_DATA, como o servidor. Pasta dos backups: TALKBYTE_BACKUP_DIR (padrão: "backups" ao lado do banco).
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { BackupError, backupSettings, createBackup, listBackups, pruneLocalBackups } from '../apps/web/src/backup.ts';
import { dumpDatabase } from '../apps/web/src/database.ts';
import { serverData } from '../apps/web/src/desktop.ts';
import { syncLedgerFile } from '../apps/web/src/lifecycle.ts';
import { ProfileBusy, reserveProfile } from '../apps/web/src/profile-lock.ts';
import { previewRestore, restoreBackup, resumeRestore, verifyBackup } from '../apps/web/src/restore.ts';

const [command, ...args] = process.argv.slice(2);
const usage = 'Uso: node scripts/backup.mjs list | create | verify NOME | restore NOME [--confirm "RESTAURAR NOME"]';
const fail = message => { console.error(message); process.exit(2); };
if (!['list', 'create', 'verify', 'restore'].includes(command)) fail(usage);
if (process.env.TALKBYTE_PG_SOCKET !== undefined) fail('Este comando só trata o banco local (PGlite). Com PostgreSQL faça o backup e a restauração com pg_dump e pg_restore.');
const id = args[0];
if (['verify', 'restore'].includes(command) && (!id || id.startsWith('--'))) fail(usage);

const reasons = { daily: 'diário', manual: 'manual', 'pre-migration': 'antes de atualizar', 'before-restore': 'antes de restaurar' };
const line = entry => `${entry.id}  ${entry.manifest.createdAt}  ${reasons[entry.manifest.reason]}  esquema ${entry.manifest.schema}  ${(entry.manifest.size / 1048576).toFixed(1)} MB`;
const keyNotice = 'ATENÇÃO: a chave atual (server-secret.key) não abre os segredos deste backup. A verificação em duas etapas ficará indisponível até a chave original voltar.';

let code = 0;
try {
  const settings = backupSettings(resolve(serverData(process.env, process.platform, homedir())));
  const database = existsSync(join(settings.data, 'PG_VERSION'));
  // Um caminho errado criaria pastas vazias e o comando responderia como se tivesse tratado o banco de verdade.
  if (!database && (command === 'create' || !(await listBackups(settings)).length)) {
    fail(`Não há banco nem backup do TalkByte em ${settings.data}. Defina TALKBYTE_DATA com o mesmo caminho usado pelo servidor.`);
  }
  if (command === 'restore') {
    if (args[1] === '--confirm' && args[2] === `RESTAURAR ${id}`) {
      const done = await restoreBackup(settings, id);
      console.log('Restauração concluída. Todas as sessões, celulares, computadores e convites foram desconectados; senhas e 2FA são as da data do backup.');
      if (done.previous) console.log(`O banco anterior foi guardado como ${done.previous}.`);
      if (!done.previousReadable) console.log('O banco anterior não abriu: exclusões feitas depois do último registro podem ter voltado.');
      if (done.missingImages) console.log(`Publicações que ficaram sem o print (apagado depois do backup): ${done.missingImages}.`);
      if (done.resurrectedAccounts) console.log(`ATENÇÃO: ${done.resurrectedAccounts} conta(s) excluída(s) não puderam ser apagadas de novo.`);
      if (done.keyWarning) console.log(keyNotice);
    } else {
      if (args.length > 1) fail(`Confirmação errada. Use --confirm "RESTAURAR ${id}".`);
      const plan = await previewRestore(settings, id);
      console.log('SIMULAÇÃO (nada foi alterado).');
      console.log(line(plan.entry));
      console.log('O banco atual seria renomeado e guardado; o backup entraria no lugar; exclusões posteriores seriam reaplicadas; todos os acessos seriam desconectados.');
      console.log('Tudo que foi escrito depois dessa data deixa de aparecer, e quem foi removido de um workspace depois dela volta a ter acesso.');
      if (plan.keyWarning) console.log(keyNotice);
      console.log(`Para restaurar: node scripts/backup.mjs restore ${id} --confirm "RESTAURAR ${id}"`);
    }
  } else if (command === 'list') {
    const entries = await listBackups(settings);
    for (const entry of entries) console.log(line(entry));
    if (!entries.length) console.log('Nenhum backup.');
  } else {
    const release = await reserveProfile(settings.data);
    try {
      await resumeRestore(settings);
      if (command === 'verify') {
        const checked = await verifyBackup(settings, id);
        console.log(`Íntegro e abre normalmente: ${line(checked.entry)}`);
        if (checked.keyWarning) console.log(keyNotice);
      } else {
        // Sem openDatabase: ele aplicaria as migrações antes de copiar.
        const db = new PGlite(settings.data, { extensions: { pg_trgm } });
        try {
          const query = db.query.bind(db);
          if ((await query("SELECT to_regclass('deletion_ledger') IS NOT NULL AS found")).rows[0].found) {
            const known = { query, transaction: db.transaction.bind(db), exec: db.exec.bind(db) };
            await syncLedgerFile(known, settings.ledger);
          }
          const entry = await createBackup(settings, { query, dump: () => dumpDatabase(db) }, 'manual');
          await pruneLocalBackups(settings);
          console.log(`Backup criado: ${line(entry)}`);
        } finally {
          await db.close();
        }
      }
    } finally {
      await release?.();
    }
  }
} catch (error) {
  console.error(error instanceof BackupError || error instanceof ProfileBusy ? error.message : 'Falha no comando de backup: ' + (error instanceof Error ? error.message : 'erro desconhecido'));
  code = 1;
}
process.exitCode = code;
