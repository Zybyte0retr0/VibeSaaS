import { Pool, type PoolClient } from 'pg';
import { DatabaseUnavailable, migrate, type Database, type Queryable } from './database.ts';
import { interruptAgentJobs } from './agent-sessions.ts';

const capacity = 4;
const queueLimit = 16;
const acquireMs = 1500;

function unavailable(error: unknown) {
  const code = (error as { code?: string } | null)?.code ?? '';
  return /^(08|57P0[1235]|25P03|57014|53300|55P03|ECONN|EPIPE|ETIMEDOUT)/.test(code)
    || (error instanceof Error && /^(Connection terminated|Client was closed|Client has encountered|Query read timeout)/.test(error.message));
}

// Only a local Unix socket is supported. Never fall back to TCP or replay a write.
export async function openPostgres(socket: string, database: string, user: string) {
  if (!socket.startsWith('/') || !database || !user) throw new Error('Configure socket, banco e usuário locais.');
  const pool = new Pool({
    host: socket, database, user, port: 5432, ssl: false, application_name: 'talkbyte',
    max: capacity, connectionTimeoutMillis: acquireMs, idleTimeoutMillis: 30000,
    lock_timeout: 2000, statement_timeout: 5000, query_timeout: 6500,
    idle_in_transaction_session_timeout: 10000
  });
  // pg-pool already evicts the idle client. Its error event must have a listener.
  pool.on('error', () => console.warn('Conexão ociosa descartada.'));
  let peak = 0;
  let maxWaitMs = 0;
  async function use<T>(operation: (client: PoolClient) => Promise<T>) {
    if (pool.waitingCount >= queueLimit) throw new DatabaseUnavailable();
    const start = performance.now();
    const client = await pool.connect().catch(() => { throw new DatabaseUnavailable(); });
    maxWaitMs = Math.max(maxWaitMs, performance.now() - start);
    peak = Math.max(peak, pool.totalCount);
    let discard = false;
    const lost = () => { discard = true; };
    client.on('error', lost);
    try {
      return await operation(client);
    } catch (error) {
      // Drop any failed transaction, including uncertain COMMIT and client timeouts.
      discard = true;
      if (unavailable(error)) throw new DatabaseUnavailable();
      throw error;
    } finally {
      client.off('error', lost);
      client.release(discard);
    }
  }

  function connection(client: PoolClient): Queryable {
    return {
      async query<T>(sql: string, params?: unknown[]) {
        const result = await client.query(sql, params);
        return { rows: result.rows as T[], affectedRows: result.rowCount ?? 0 };
      },
      exec: sql => client.query(sql)
    };
  }

  const db: Database & { stats(): { peak: number; waiting: number; maxWaitMs: number } } = {
    stats: () => ({ peak, waiting: pool.waitingCount, maxWaitMs }),
    query: <T>(sql: string, params?: unknown[]) => use(client => connection(client).query<T>(sql, params)),
    exec: sql => use(client => connection(client).exec(sql)),
    transaction: operation => use(async client => {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const result = await operation(connection(client));
      const commit = await client.query('COMMIT');
      if (commit.command !== 'COMMIT') throw new DatabaseUnavailable();
      return result;
    }),
    close: () => pool.end()
  };
  try {
    await migrate(db);
    await interruptAgentJobs(db);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
