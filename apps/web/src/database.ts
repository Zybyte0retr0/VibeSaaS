import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { backupSettings, BackupError, createBackup, type BackupSettings } from './backup.ts';
import { reserveProfile } from './profile-lock.ts';
import { markerFile, resumeRestore, stagingFolder } from './restore.ts';
import { orderedMigrations, prepareMigration } from './migration-plan.ts';
import { interruptAgentJobs } from './agent-sessions.ts';
import type { SecretBox } from './secret-box.ts';
import { prepareSecrets } from './secrets-migration.ts';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

export class DatabaseUnavailable extends Error {
  constructor() { super("Banco temporariamente indisponível. Confira o resultado antes de repetir a operação."); }
}

type Result<T> = { rows: T[]; affectedRows?: number };
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Result<T>>;
  exec(sql: string): Promise<unknown>;
}
export interface Database extends Queryable {
  // Pressão do pool (só PostgreSQL). O agendador de SSE pula o tick quando não há vaga sobrando.
  pressure?(): { busy: number; waiting: number; capacity: number };
  // Identidade da instância (lease dos jobs de agente). Só PostgreSQL compartilhado; PGlite é processo único.
  instance?: string;
  watchAccess?(receive: (version: string) => void): Promise<void>;
  // Despertador do SSE (ver live-wake.ts): o payload só sinaliza, nunca é entregue ao cliente.
  watchLive?(receive: (payload: string) => void): Promise<void>;
  // Cofre dos segredos do servidor (secret-box.ts). Ausente só em dublês de teste.
  secrets?: SecretBox;
  // Diretório de dados do servidor (chaves locais fora do Git). Ausente em bancos só de memória.
  keyDir?: string;
  // Backup local (backup.ts): só PGlite em disco. `dump` devolve o tar da pasta do banco, consistente.
  backup?: BackupSettings;
  dump?(): Promise<Buffer>;
  transaction<T>(operation: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function migrate(db: Database) {
  await db.transaction(async tx => {
    await tx.exec(prepareMigration);
    const { rows } = await tx.query<{ version: number }>('SELECT version FROM talkbyte_migration');
    const applied = new Set(rows.map(row => row.version));
    for (const { version, sql } of orderedMigrations) {
      if (applied.has(version)) continue;
      await tx.exec(sql);
      await tx.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [version]);
    }
  });
}

export type OpenOptions = {
  /** Cofre pronto (testes). */
  secrets?: SecretBox;
  /** Diretório da chave `server-secret.key`. Sem ele (e sem `secrets`) a chave só existe na memória: nunca em produção. */
  keyDir?: string;
  /** Padrão: ligado quando o banco está em disco ao lado de `keyDir` (servidor, app e comandos). false = nunca. */
  backup?: BackupSettings | false;
  /** A trava do perfil e a retomada de restauração já são do chamador (restore.ts). */
  holdsLock?: boolean;
  /** Avisa que a abertura vai demorar um pouco mais (cópia antes de atualizar). */
  onPreMigrationBackup?: () => void;
};

// Pelo mutex das transações: a cópia nunca cai no meio de uma (sozinho, o dumpDataDir só espera a consulta em curso).
export async function dumpDatabase(db: PGlite) {
  const tar = await db._runExclusiveTransaction(() => db.dumpDataDir('none'));
  return Buffer.from(await tar.arrayBuffer());
}

// "Atualizei e estragou": com migrações pendentes num banco que já existe, guarda a versão antiga antes. Sem a cópia, não migra.
async function backupBeforeMigration(db: PGlite, settings: BackupSettings, notify?: () => void) {
  const query = db.query.bind(db) as Queryable['query'];
  const { rows: [table] } = await query<{ found: boolean }>("SELECT to_regclass('talkbyte_migration') IS NOT NULL AS found");
  if (!table.found) return;
  const applied = new Set((await query<{ version: number }>('SELECT version FROM talkbyte_migration')).rows.map(row => row.version));
  if (!applied.size || orderedMigrations.every(item => applied.has(item.version))) return;
  notify?.();
  try {
    await createBackup(settings, { dump: () => dumpDatabase(db), query }, 'pre-migration');
  } catch (error) {
    throw new PreMigrationBackupFailed(error);
  }
}

export class PreMigrationBackupFailed extends BackupError {
  constructor(cause: unknown) {
    super('Não foi possível guardar a cópia de segurança antes de atualizar o banco. Nada foi alterado. Confira o espaço livre e as permissões da pasta de backups.', { cause });
  }
}

export async function openDatabase(path = 'memory://', options: OpenOptions = {}): Promise<Database> {
  const disk = path !== 'memory://';
  const beside = disk && options.keyDir !== undefined && resolve(options.keyDir) === dirname(resolve(path));
  const backup = !disk || options.backup === false ? undefined : options.backup ?? (beside ? backupSettings(path) : undefined);
  const release = options.holdsLock ? undefined : await reserveProfile(path);
  let db: PGlite | undefined;
  try {
    // Restauração interrompida por uma queda: termina antes de abrir (senão nasceria um banco vazio no lugar).
    if (!options.holdsLock && disk && options.backup !== false && (existsSync(markerFile(resolve(path))) || existsSync(stagingFolder(resolve(path))))) {
      await resumeRestore(backup ?? backupSettings(path, {}));
    }
    db = new PGlite(path, { extensions: { pg_trgm } });
    if (backup?.auto) await backupBeforeMigration(db, backup, options.onPreMigrationBackup);
    await migrate(db);
    const secrets = await prepareSecrets({ transaction: db.transaction.bind(db), query: db.query.bind(db), exec: db.exec.bind(db) }, options);
    await interruptAgentJobs(db, undefined);

    const client = db;
    let closing: Promise<void> | undefined;
    return {
      secrets,
      keyDir: options.keyDir,
      backup,
      dump: disk ? () => dumpDatabase(client) : undefined,
      async watchAccess(receive) { await client.listen('talkbyte_access', receive); },
      async watchLive(receive) { await client.listen('talkbyte_live', receive); },
      query: client.query.bind(client),
      exec: client.exec.bind(client),
      transaction: client.transaction.bind(client),
      // Fail closed if closing the database fails. The OS releases the name on exit.
      close: () => closing ??= client.close().then(() => release?.())
    };
  } catch (error) {
    await db?.close();
    await release?.();
    throw error;
  }
}
