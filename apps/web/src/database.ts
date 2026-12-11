import { agentAuditMigration } from './agent-migration.ts';
import { interruptAgentJobs } from './agent-sessions.ts';
import { PGlite } from '@electric-sql/pglite';
import { migrations } from './migrations.ts';
import { dmMigration } from './dm-migration.ts';
import { projectMigration } from './project-migration.ts';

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
    // Earlier previews used slot 6 for agent audit, which the Feed also uses.
    await tx.query(`
      UPDATE talkbyte_migration SET version = $1
      WHERE version = 6 AND to_regclass('public.agent_job') IS NOT NULL
        AND to_regclass('public.feed_source') IS NULL
        AND NOT EXISTS (SELECT 1 FROM talkbyte_migration WHERE version = $1)
    `, [agentAuditMigration.version]);
    const { rows } = await tx.query<{ version: number }>('SELECT version FROM talkbyte_migration');
    const applied = new Set(rows.map(row => row.version));
    const ordered = [...migrations.map((sql, index) => ({ version: index + 1, sql })), agentAuditMigration, dmMigration, projectMigration];
    for (const { version, sql } of ordered) {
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
