import { orderedMigrations, prepareMigration } from './migration-plan.ts';
import { interruptAgentJobs } from './agent-sessions.ts';
import { PGlite } from '@electric-sql/pglite';

export class DatabaseUnavailable extends Error {
  constructor() { super("Banco temporariamente indisponível. Confira o resultado antes de repetir a operação."); }
}

type Result<T> = { rows: T[]; affectedRows?: number };
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Result<T>>;
  exec(sql: string): Promise<unknown>;
}
export interface Database extends Queryable {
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

export async function openDatabase(path = 'memory://'): Promise<Database> {
  const db = new PGlite(path);
  try {
    await migrate(db);
    await interruptAgentJobs(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
