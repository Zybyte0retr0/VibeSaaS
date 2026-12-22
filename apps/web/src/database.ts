import { reserveProfile } from './profile-lock.ts';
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
};

export async function openDatabase(path = 'memory://', options: OpenOptions = {}): Promise<Database> {
  const release = await reserveProfile(path);
  let db: PGlite | undefined;
  try {
    db = new PGlite(path, { extensions: { pg_trgm } });
    await migrate(db);
    const secrets = await prepareSecrets({ transaction: db.transaction.bind(db), query: db.query.bind(db), exec: db.exec.bind(db) }, options);
    await interruptAgentJobs(db, undefined);

    const client = db;
    let closing: Promise<void> | undefined;
    return {
      secrets,
      keyDir: options.keyDir,
      async watchAccess(receive) { await client.listen('talkbyte_access', receive); },
      async watchLive(receive) { await client.listen('talkbyte_live', receive); },
      query: client.query.bind(client),
      exec: client.exec.bind(client),
      transaction: client.transaction.bind(client),
      // Fail closed if closing the database fails. The OS releases the name on exit.
      close: () => closing ??= client.close().then(release)
    };
  } catch (error) {
    await db?.close();
    await release?.();
    throw error;
  }
}
