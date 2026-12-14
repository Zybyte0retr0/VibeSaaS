import type { ServerResponse } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import type { Database } from './database.ts';

// Chave curta de agrupamento. Nomes iguais não podem juntar autores diferentes.
const groupingKey = randomBytes(32);
export function authorGroup(id?: string) {
  return id ? createHmac('sha256', groupingKey).update(id).digest('hex').slice(0, 20) : '';
}

// Agendador central das conexões ao vivo (SSE) de canal, thread, conversa direta e sala de comunidade.
// A cada tick (1 s) faz, por processo e não por conexão: uma consulta de novidades por tipo de alvo
// (com todos os alvos abertos, a partir do menor cursor de cada alvo) e uma consulta de revalidação por tipo
// (sessão e associação atuais de todas as conexões). Nenhuma consulta usa mais de uma vaga do pool por vez.
export type Row = { id: string; author: string; author_id: string; body: string; created_at: Date; removed?: boolean };
type Base = { res: ServerResponse; tokenHash: string; validatedAt: number };
export type WorkspaceConn = Base & {
  kind: 'channel' | 'thread' | 'direct'; workspace: string; target: string; parent: string | null;
  after: string; scope: string | null; version: string | null; peer: string | null;
};
export type CommunityConn = Base & {
  kind: 'community'; account: string; community: string; room: string; version: string;
  after: string; cursor: string; since: string; sinceId: string;
};
export type Conn = WorkspaceConn | CommunityConn;

export type HubStats = {
  connections: number; ticks: number; skipped: number; failed: number; queries: number; deliveries: number;
  maxTickMs: number; closedStale: number; wakes: number;
};

const tickMs = 1000;
const wakeGapMs = 100; // intervalo mínimo entre inícios de tick quando acordado por NOTIFY
const staleMs = 15_000;
const targetsPerQuery = 200;
const connectionsPerQuery = 500;
const maxRounds = 4;
const pageSize = 100;

function chunks<T>(items: T[], size: number) {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}
const bigger = (a: string, b: string) => BigInt(a) > BigInt(b);
// Cursor composto (instante com microssegundos em UTC de largura fixa, id): comparável como texto e sem perder empates.
const after = (at: string, id: string, since: string, sinceId: string) => at > since || (at === since && bigger(id, sinceId));
function open(res: ServerResponse) { return !res.destroyed && !res.writableEnded; }

export class LiveHub {
  readonly stats: HubStats = { connections: 0, ticks: 0, skipped: 0, failed: 0, queries: 0, deliveries: 0, maxTickMs: 0, closedStale: 0, wakes: 0 };
  private readonly conns = new Set<Conn>();
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private nextAt = 0;
  private lastStart = 0;
  private rerun = false;
  private watching = false;
  private readonly db: Database;

  constructor(db: Database) { this.db = db; }

  add(conn: Conn) {
    if (!open(conn.res)) return;
    conn.validatedAt = Date.now();
    this.conns.add(conn);
    this.watch();
    this.stats.connections = this.conns.size;
    conn.res.once('close', () => {
      this.conns.delete(conn);
      this.stats.connections = this.conns.size;
    });
    this.schedule(tickMs);
  }

  // Despertador (LISTEN/NOTIFY ou eventos em processo): só antecipa o próximo tick, no máximo um a cada 100 ms.
  // Nunca entrega o payload; a entrega segue pelas consultas em lote com revalidação. Sem despertador, vale o tick de 1 s.
  private watch() {
    if (this.watching || !this.db.watchLive) return;
    this.watching = true;
    this.db.watchLive(() => this.wake()).catch(() => { this.watching = false; });
  }

  wake() {
    if (!this.conns.size) return;
    this.stats.wakes++;
    if (this.running) { this.rerun = true; return; }
    const at = Math.max(Date.now(), this.lastStart + wakeGapMs);
    if (this.timer) {
      if (this.nextAt <= at) return;
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.schedule(at - Date.now());
  }

  private schedule(delay: number) {
    if (this.timer || !this.conns.size) return;
    this.nextAt = Date.now() + delay;
    this.timer = setTimeout(() => void this.run(), delay);
    this.timer.unref();
  }

  private async query<T>(sql: string, params: unknown[]) {
    this.stats.queries++;
    return (await this.db.query<T>(sql, params)).rows;
  }

  // Um tick. Se o pool estiver ocupado, pula (as conexões abertas seguem, sem 503) e conta a métrica.
  async run() {
    this.timer = undefined;
    if (this.running || !this.conns.size) return;
    this.running = true;
    this.lastStart = Date.now();
    const started = performance.now();
    try {
      const pressure = this.db.pressure?.();
      if (pressure && (pressure.waiting > 0 || pressure.busy >= pressure.capacity - 1)) this.stats.skipped++;
      else {
        this.stats.ticks++;
        await this.cycle();
      }
    } catch {
      this.stats.failed++;
    } finally {
      this.running = false;
      this.sweep();
      const elapsed = performance.now() - started;
      this.stats.maxTickMs = Math.max(this.stats.maxTickMs, elapsed);
      const again = this.rerun;
      this.rerun = false;
      this.schedule(again ? Math.max(0, this.lastStart + wakeGapMs - Date.now()) : Math.max(50, tickMs - elapsed));
    }
  }

  // Falha fechada: conexão que não é revalidada há muito tempo (banco fora, ticks pulados) é encerrada.
  private sweep() {
    const limit = Date.now() - staleMs;
    for (const conn of [...this.conns]) {
      if (!open(conn.res)) { this.conns.delete(conn); continue; }
      if (conn.validatedAt < limit) {
        this.stats.closedStale++;
        conn.res.end();
      }
    }
    this.stats.connections = this.conns.size;
  }

  private async cycle() {
    const all = [...this.conns].filter(conn => open(conn.res));
    const workspace = all.filter((conn): conn is WorkspaceConn => conn.kind !== 'community');
    const community = all.filter((conn): conn is CommunityConn => conn.kind === 'community');
    for (const kind of ['channel', 'thread', 'direct'] as const) {
      const group = workspace.filter(conn => conn.kind === kind);
      if (group.length) await this.workspaceCycle(kind, group);
    }
    if (community.length) await this.communityCycle(community);
  }

  // ---- Canal, thread e conversa direta ----
  private async workspaceCycle(kind: WorkspaceConn['kind'], conns: WorkspaceConn[]) {
    // Novidades primeiro, revalidação depois: nada é entregue a quem perdeu o acesso (mesma ordem de antes).
    const news = await this.fetchRounds(conns, conn => kind === 'thread' ? conn.parent! : conn.target,
      (keys, afters) => this.workspaceNews(kind, keys, afters));
    const valid = await this.validateWorkspace(conns);
    for (const conn of conns) {
      if (!open(conn.res)) continue;
      if (!valid.has(conn)) { this.revoke(conn); continue; }
      conn.validatedAt = Date.now();
      const rows = news.get(conn) ?? [];
      if (!rows.length) { this.write(conn, ': heartbeat\n\n'); continue; }
      for (const row of rows) {
        const data = JSON.stringify({ ...row, group: authorGroup(row.author_id), author_id: undefined });
        if (!this.write(conn, `id: ${row.id}\nevent: message\ndata: ${data}\n\n`)) break;
        conn.after = row.id;
        this.stats.deliveries++;
      }
    }
  }

  private async workspaceNews(kind: WorkspaceConn['kind'], keys: string[], afters: string[]) {
    const sql = {
      channel: `
        SELECT g.target::text AS target, m.id::text AS id, m.body, m.created_at, m.author_id, account.name AS author
        FROM unnest($1::uuid[], $2::bigint[]) AS g(target, after)
        CROSS JOIN LATERAL (
          SELECT id, body, created_at, author_id FROM message
          WHERE channel_id = g.target AND id > g.after ORDER BY id LIMIT 100
        ) m JOIN account ON account.id = m.author_id
        ORDER BY g.target, m.id`,
      thread: `
        SELECT g.target::text AS target, r.id::text AS id, r.body, r.created_at, r.author_id, account.name AS author
        FROM unnest($1::bigint[], $2::bigint[]) AS g(target, after)
        CROSS JOIN LATERAL (
          SELECT id, body, created_at, author_id FROM channel_reply
          WHERE parent_id = g.target AND id > g.after ORDER BY id LIMIT 100
        ) r JOIN account ON account.id = r.author_id
        ORDER BY g.target, r.id`,
      direct: `
        SELECT g.target::text AS target, m.id::text AS id, m.body, m.created_at, m.author_id, account.name AS author
        FROM unnest($1::uuid[], $2::bigint[]) AS g(target, after)
        CROSS JOIN LATERAL (
          SELECT id, body, created_at, author_id FROM direct_message
          WHERE conversation_id = g.target AND id > g.after ORDER BY id LIMIT 100
        ) m JOIN account ON account.id = m.author_id
        ORDER BY g.target, m.id`
    }[kind];
    const rows = await this.query<Row & { target: string }>(sql, [keys, afters]);
    const out = new Map<string, Row[]>(keys.map(key => [key, []]));
    for (const row of rows) out.get(row.target)?.push(row);
    return out;
  }

  // Sessão válida + associação atual + alvo ainda existente, para todas as conexões em poucas consultas.
  private async validateWorkspace(conns: WorkspaceConn[]) {
    const valid = new Set<WorkspaceConn>();
    for (const part of chunks(conns, connectionsPerQuery)) {
      const rows = await this.query<{ n: number }>(`
        SELECT t.n::int AS n
        FROM unnest($1::text[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::uuid[], $7::uuid[], $8::uuid[])
          WITH ORDINALITY AS t(token_hash, workspace, kind, target, parent, scope, version, peer, n)
        JOIN session s ON s.token_hash = t.token_hash AND s.expires_at > clock_timestamp()
          AND (t.scope IS NULL OR (s.active_workspace = t.workspace AND s.scope_version = t.scope))
        JOIN workspace_access a ON a.account_id = s.account_id AND a.workspace_id = t.workspace
          AND (t.version IS NULL OR a.access_version = t.version)
        WHERE (t.peer IS NULL OR EXISTS (SELECT 1 FROM workspace_access p
            WHERE p.workspace_id = t.workspace AND p.access_version = t.peer))
          AND CASE t.kind
            WHEN 'channel' THEN EXISTS (SELECT 1 FROM channel c WHERE c.workspace_id = t.workspace AND c.id = t.target::uuid)
            WHEN 'thread' THEN EXISTS (SELECT 1 FROM message m JOIN channel c ON c.id = m.channel_id
              WHERE c.workspace_id = t.workspace AND c.id = t.target::uuid AND m.id = t.parent::bigint)
            WHEN 'direct' THEN EXISTS (SELECT 1 FROM direct_access d
              WHERE d.workspace_id = t.workspace AND d.account_id = s.account_id AND d.id = t.target::uuid)
            ELSE false END`, [
        part.map(conn => conn.tokenHash), part.map(conn => conn.workspace), part.map(conn => conn.kind),
        part.map(conn => conn.target), part.map(conn => conn.parent), part.map(conn => conn.scope),
        part.map(conn => conn.version), part.map(conn => conn.peer)
      ]);
      for (const { n } of rows) valid.add(part[n - 1]);
    }
    return valid;
  }

  // ---- Salas de comunidade ----
  private async communityCycle(conns: CommunityConn[]) {
    const valid = new Set<CommunityConn>();
    for (const part of chunks(conns, connectionsPerQuery)) {
      const rows = await this.query<{ n: number }>(`
        SELECT t.n::int AS n
        FROM unnest($1::text[], $2::uuid[], $3::uuid[]) WITH ORDINALITY AS t(token_hash, community, version, n)
        JOIN session s ON s.token_hash = t.token_hash AND s.expires_at > clock_timestamp()
        JOIN community_member m ON m.account_id = s.account_id AND m.community_id = t.community
          AND m.state = 'active' AND m.access_version = t.version`,
      [part.map(conn => conn.tokenHash), part.map(conn => conn.community), part.map(conn => conn.version)]);
      for (const { n } of rows) valid.add(part[n - 1]);
    }
    const alive = conns.filter(conn => open(conn.res) && valid.has(conn));
    for (const conn of conns) if (open(conn.res) && !valid.has(conn)) this.revoke(conn);
    if (!alive.length) return;
    const accounts = [...new Set(alive.map(conn => conn.account))];
    const blocks = new Map<string, Set<string>>();
    for (const part of chunks(accounts, connectionsPerQuery)) {
      const rows = await this.query<{ blocker_id: string; blocked_id: string }>(
        'SELECT blocker_id::text, blocked_id::text FROM account_block WHERE blocker_id = ANY($1::uuid[])', [part]);
      for (const row of rows) {
        const set = blocks.get(row.blocker_id) ?? new Set<string>();
        set.add(row.blocked_id);
        blocks.set(row.blocker_id, set);
      }
    }
    const news = await this.fetchRounds(alive, conn => conn.room, async (keys, afters) => {
      const rows = await this.query<Row & { room: string }>(`
        SELECT g.room::text AS room, msg.id::text AS id, a.name AS author, msg.author_id, msg.body, msg.created_at,
          msg.removed_at IS NOT NULL AS removed
        FROM unnest($1::uuid[], $2::bigint[]) AS g(room, after)
        CROSS JOIN LATERAL (
          SELECT id, author_id, body, created_at, removed_at FROM community_message
          WHERE room_id = g.room AND id > g.after ORDER BY id LIMIT 100
        ) msg JOIN account a ON a.id = msg.author_id
        ORDER BY g.room, msg.id`, [keys, afters]);
      const out = new Map<string, Row[]>(keys.map(key => [key, []]));
      for (const row of rows) out.get(row.room)?.push(row);
      return out;
    }, true);
    // Remoções: uma consulta por tick para todas as salas, a partir do menor cursor composto (removed_at, id) e do maior cursor de mensagens.
    const rooms = new Map<string, { since: string; sinceId: string; cursor: string }>();
    for (const conn of alive) {
      const current = rooms.get(conn.room);
      const older = !current || !after(conn.since, conn.sinceId, current.since, current.sinceId);
      rooms.set(conn.room, {
        since: older ? conn.since : current.since,
        sinceId: older ? conn.sinceId : current.sinceId,
        cursor: !current || bigger(conn.cursor, current.cursor) ? conn.cursor : current.cursor
      });
    }
    const removals = new Map<string, { id: string; removed_at: string }[]>();
    const roomIds = [...rooms.keys()];
    for (const part of chunks(roomIds, targetsPerQuery)) {
      const rows = await this.query<{ room: string; id: string; removed_at: string }>(`
        SELECT g.room::text AS room, r.id::text AS id,
          to_char(r.removed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS removed_at
        FROM unnest($1::uuid[], $2::timestamptz[], $3::bigint[], $4::bigint[]) AS g(room, since, since_id, cursor)
        CROSS JOIN LATERAL (
          SELECT id, removed_at FROM community_message
          WHERE room_id = g.room AND (removed_at, id) > (g.since, g.since_id) AND id <= g.cursor
          ORDER BY removed_at, id LIMIT 100
        ) r ORDER BY g.room, r.removed_at, r.id`,
      [part, part.map(room => rooms.get(room)!.since), part.map(room => rooms.get(room)!.sinceId), part.map(room => rooms.get(room)!.cursor)]);
      for (const row of rows) {
        const list = removals.get(row.room) ?? [];
        list.push(row);
        removals.set(row.room, list);
      }
    }
    for (const conn of alive) {
      if (!open(conn.res)) continue;
      conn.validatedAt = Date.now();
      const hidden = blocks.get(conn.account);
      for (const row of news.get(conn) ?? []) {
        conn.after = row.id;
        if (hidden?.has(row.author_id)) continue;
        const { author_id, ...rest } = row;
        if (!this.write(conn, `id: ${row.id}\nevent: message\ndata: ${JSON.stringify({ ...rest, group: authorGroup(author_id), author_id })}\n\n`)) break;
        conn.cursor = row.id;
        this.stats.deliveries++;
      }
      let count = 0;
      for (const row of removals.get(conn.room) ?? []) {
        if (count >= pageSize) break;
        if (!after(row.removed_at, row.id, conn.since, conn.sinceId) || bigger(row.id, conn.cursor)) continue;
        count++;
        this.write(conn, `event: removed\ndata: ${JSON.stringify({ id: row.id })}\n\n`);
        conn.since = row.removed_at;
        conn.sinceId = row.id;
      }
      this.write(conn, ': heartbeat\n\n');
    }
  }

  // Entrega imediata de uma conexão recém-aberta (sala de comunidade), pelo mesmo caminho do tick.
  async deliverNow(conn: CommunityConn) {
    await this.communityCycle([conn]);
  }

  // ---- Auxiliares ----
  // Agrupa por alvo, busca a partir do menor cursor do grupo e entrega a cada conexão só o que vem depois do cursor dela.
  // Se o lote cheio de um alvo (100) termina antes do cursor de uma conexão adiantada, ela é refeita em nova rodada.
  private async fetchRounds<S extends { after: string }>(
    conns: S[], key: (conn: S) => string,
    query: (keys: string[], afters: string[]) => Promise<Map<string, Row[]>>, advanceScan = false
  ) {
    const out = new Map<S, Row[]>();
    let pending = conns;
    for (let round = 0; round < maxRounds && pending.length; round++) {
      const groups = new Map<string, S[]>();
      for (const conn of pending) {
        const list = groups.get(key(conn));
        if (list) list.push(conn); else groups.set(key(conn), [conn]);
      }
      const keys = [...groups.keys()];
      const starved: S[] = [];
      for (const part of chunks(keys, targetsPerQuery)) {
        const afters = part.map(item => groups.get(item)!.reduce((low, conn) => bigger(low, conn.after) ? conn.after : low, groups.get(item)![0].after));
        const result = await query(part, afters);
        for (const item of part) {
          const all = result.get(item) ?? [];
          for (const conn of groups.get(item)!) {
            const rows = all.filter(row => bigger(row.id, conn.after));
            if (rows.length) { out.set(conn, rows); continue; }
            if (all.length >= pageSize && !bigger(all[all.length - 1].id, conn.after)) {
              // Só avança a leitura (não o cursor entregue) quando há filtros por conta (salas).
              if (advanceScan) conn.after = all[all.length - 1].id;
              starved.push(conn);
            }
          }
        }
      }
      pending = starved;
    }
    return out;
  }

  private write(conn: Conn, data: string) {
    if (!open(conn.res)) return false;
    if (conn.res.write(data)) return true;
    conn.res.end();
    return false;
  }

  private revoke(conn: Conn) {
    this.conns.delete(conn);
    if (open(conn.res)) conn.res.end('event: revoked\ndata: {}\n\n');
  }
}

const hubs = new WeakMap<Database, LiveHub>();
export function liveHub(db: Database) {
  let hub = hubs.get(db);
  if (!hub) hubs.set(db, hub = new LiveHub(db));
  return hub;
}
export function liveStats(db: Database) { return liveHub(db).stats; }

// Porta de entrada das aberturas de stream: poucas por vez, as demais esperam na fila (sem 503 do pool).
export function createGate(limit: number, queueLimit: number, waitMs: number) {
  let active = 0;
  const queue: { go: () => void; timer: NodeJS.Timeout }[] = [];
  return async function acquire() {
    if (active >= limit) {
      if (queue.length >= queueLimit) return undefined;
      const granted = await new Promise<boolean>(resolve => {
        const entry = {
          go: () => { clearTimeout(entry.timer); resolve(true); },
          timer: setTimeout(() => { queue.splice(queue.indexOf(entry), 1); resolve(false); }, waitMs)
        };
        queue.push(entry);
      });
      if (!granted) return undefined;
    } else active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = queue.shift();
      if (next) next.go(); else active--;
    };
  };
}
