import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Database, Queryable } from '../apps/web/src/database.ts';

// Real PostgreSQL connection for opt-in tests, without adding a driver dependency.
// Each instance owns one psql process, so two instances are two independent backends.
// Requires psql 16+ (\bind). Values come back as text; NULL comes back as null.
// Limitation: result values must not contain line breaks (synthetic fixtures only).

type Pending = {
  marker: string;
  lines: string[];
  errors: string[];
  out: boolean;
  err: boolean;
  resolve: (value: { lines: string[]; errors: string[] }) => void;
  reject: (error: Error) => void;
};

const nullText = '\\N';
const tag = /^(INSERT \d+|UPDATE|DELETE|MERGE|SELECT|BEGIN|COMMIT|ROLLBACK|SET|LOCK|CREATE|DO)( \d+)?$/;

function literal(value: unknown) {
  if (value === null || value === undefined) throw new Error('psql \\bind não aceita NULL neste adaptador.');
  // Listas (= ANY($1::uuid[])) viram literal de array do PostgreSQL; o `pg` faz o mesmo sozinho.
  const text = Array.isArray(value) ? `{${value.map(item => `"${String(item).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',')}}`
    : value instanceof Date ? value.toISOString() : String(value);
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}

function parseCsvLine(line: string) {
  const cells: (string | null)[] = [];
  let cell = '';
  let quoted = false;
  let wasQuoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') { quoted = true; wasQuoted = true; }
    else if (char === ',') { cells.push(!wasQuoted && cell === nullText ? null : cell); cell = ''; wasQuoted = false; }
    else cell += char;
  }
  cells.push(!wasQuoted && cell === nullText ? null : cell);
  return cells;
}

export class PsqlConnection implements Database {
  private child: ChildProcessWithoutNullStreams;
  private current?: Pending;
  private chain: Promise<unknown> = Promise.resolve();
  private counter = 0;
  private buffers = { out: '', err: '' };
  private exited: Promise<void>;
  /** Test hook: awaited inside transaction() right before COMMIT. */
  beforeCommit?: () => Promise<void>;
  pid = 0;

  private constructor(command: string[]) {
    const [program, ...args] = command;
    this.child = spawn(program, [...args, '-X', '--csv', '-v', 'ON_ERROR_STOP=0', '-P', 'pager=off', '-P', `null=${nullText}`], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.child.stdout.setEncoding('utf8').on('data', chunk => this.receive('out', chunk));
    this.child.stderr.setEncoding('utf8').on('data', chunk => this.receive('err', chunk));
    this.exited = new Promise(resolve => this.child.once('exit', () => {
      this.current?.reject(new Error(`psql encerrou: ${this.current.errors.join('\n')}`));
      this.current = undefined;
      resolve();
    }));
  }

  static async open(command: string[]) {
    const connection = new PsqlConnection(command);
    const { rows: [row] } = await connection.query<{ pid: string }>('SELECT pg_backend_pid()::text AS pid');
    connection.pid = Number(row.pid);
    return connection;
  }

  private receive(stream: 'out' | 'err', chunk: string) {
    this.buffers[stream] += chunk;
    let end;
    while ((end = this.buffers[stream].indexOf('\n')) >= 0) {
      const line = this.buffers[stream].slice(0, end);
      this.buffers[stream] = this.buffers[stream].slice(end + 1);
      const pending = this.current;
      if (!pending) continue;
      if (line === pending.marker) pending[stream] = true;
      else if (stream === 'out') pending.lines.push(line);
      else pending.errors.push(line);
      if (pending.out && pending.err) {
        this.current = undefined;
        pending.resolve({ lines: pending.lines, errors: pending.errors });
      }
    }
  }

  private run(text: string) {
    const marker = `__talkbyte_psql_${process.pid}_${++this.counter}__`;
    const result = this.chain.then(() => new Promise<{ lines: string[]; errors: string[] }>((resolve, reject) => {
      this.current = { marker, lines: [], errors: [], out: false, err: false, resolve, reject };
      this.child.stdin.write(`${text}\n\\warn :SQLSTATE\n\\echo ${marker}\n\\warn ${marker}\n`);
    }));
    this.chain = result.catch(() => undefined);
    return result.then(({ lines, errors }) => {
      const code = errors.pop();
      const failure = errors.filter(line => /^(ERROR|FATAL|psql:)/.test(line));
      if (failure.length) throw Object.assign(new Error(errors.join('\n')), { code });
      return lines;
    });
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
    if (sql.includes(';')) throw new Error('Use exec() para SQL com ponto e vírgula.');
    const lines = await this.run(`${sql.trim()}\n\\bind ${params.map(literal).join(' ')} \\g`);
    let affectedRows: number | undefined;
    const status = lines.at(-1)?.match(tag);
    if (status) {
      lines.pop();
      if (/^(INSERT|UPDATE|DELETE|MERGE)/.test(status[1])) affectedRows = Number(status[0].split(' ').at(-1));
    }
    const [header, ...data] = lines;
    const columns = header ? parseCsvLine(header) as string[] : [];
    const rows = data.map(line => {
      const cells = parseCsvLine(line);
      return Object.fromEntries(columns.map((name, index) => [name, cells[index]])) as T;
    });
    return { rows, affectedRows };
  }

  async exec(sql: string) {
    await this.run(`${sql}\n;`);
  }

  async transaction<T>(operation: (tx: Queryable) => Promise<T>) {
    await this.query('BEGIN');
    try {
      const result = await operation(this);
      if (this.beforeCommit) await this.beforeCommit();
      await this.query('COMMIT');
      return result;
    } catch (error) {
      await this.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }

  async close() {
    this.child.stdin.end('\\q\n');
    await this.exited;
  }
}
