import { PGlite } from '@electric-sql/pglite';
import { migrations } from './migrations.ts';
import { dmMigration } from './dm-migration.ts';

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
    await tx.exec(`CREATE TABLE IF NOT EXISTS talkbyte_migration (
      version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    await tx.exec('LOCK TABLE talkbyte_migration IN EXCLUSIVE MODE');
    const { rows } = await tx.query<{ version: number }>('SELECT version FROM talkbyte_migration');
    const applied = new Set(rows.map(row => row.version));
    for (const [index, sql] of migrations.entries()) {
      const version = index + 1;
      if (applied.has(version)) continue;
      await tx.exec(sql);
      await tx.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [version]);
    }
    if (!applied.has(dmMigration.version)) {
      await tx.exec(dmMigration.sql);
      await tx.query('INSERT INTO talkbyte_migration (version) VALUES ($1)', [dmMigration.version]);
    }
  });
}

export async function openDatabase(path = 'memory://'): Promise<Database> {
  const db = new PGlite(path);
  try {
    await migrate(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
