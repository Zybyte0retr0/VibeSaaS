import assert from 'node:assert/strict';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

// Banco dos ensaios de desempenho. Padrão: PGlite em memória.
// Com TALKBYTE_PERF_SOCKET (diretório do socket Unix) e TALKBYTE_PERF_DATABASE (perf_<número>, próprio e descartável),
// usa PostgreSQL. Nunca aponte para os bancos fixos de teste: o ensaio cria contas, mensagens e posts sintéticos.
export async function openTarget(requireEmpty: boolean): Promise<Database> {
  const socket = process.env.TALKBYTE_PERF_SOCKET;
  if (!socket) return openDatabase();
  const name = process.env.TALKBYTE_PERF_DATABASE ?? '';
  assert.match(name, /^perf_\d+$/, 'Use um banco descartável chamado perf_<número>.');
  const db = await openPostgres(socket, name, process.env.TALKBYTE_PERF_USER ?? 'postgres');
  if (requireEmpty) {
    const { rows } = await db.query('SELECT 1 FROM account LIMIT 1').catch(() => ({ rows: [] }));
    assert.equal(rows.length, 0, 'O banco de desempenho precisa estar vazio.');
  }
  return db;
}
