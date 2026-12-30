import { livePhotos, photoFields } from './photos.ts';
import type { ServerResponse } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { scoped, scopedRead } from './row-security.ts';
import type { Database, Queryable } from './database.ts';
import { permits } from './auth.ts';
import { settleRemote } from './remote-sessions.ts';
import { Presence, type PresenceConn } from './presence.ts';

// Chave curta de agrupamento. Nomes iguais não podem juntar autores diferentes.
const groupingKey = randomBytes(32);
export function authorGroup(id?: string) {
  return id ? createHmac('sha256', groupingKey).update(id).digest('hex').slice(0, 20) : '';
}

// Agendador central das conexões ao vivo (SSE) de canal, thread, conversa direta, sala de comunidade, sessão de agente e sessão remota.
// A cada tick (1 s) faz uma consulta de novidades por tipo de alvo (com RLS, também por conta e workspace)
// (com todos os alvos abertos, a partir do menor cursor de cada alvo) e uma consulta de revalidação por tipo
// (sessão e associação atuais de todas as conexões). Nenhuma consulta usa mais de uma vaga do pool por vez.
export type Row = { id: string; author: string; author_id: string; body: string; created_at: Date; removed?: boolean; edited?: boolean; deleted?: boolean };
type Base = { res: ServerResponse; tokenHash: string; validatedAt: number };
export type WorkspaceConn = Base & {
  kind: 'channel' | 'thread' | 'direct'; workspace: string; target: string; parent: string | null;
  after: string; scope: string | null; version: string | null; peer: string | null;
  // Presença e digitação (canal, thread e conversa direta): conta, nome de exibição e preferência de ocultar.
  account?: string; name?: string; hidden?: boolean;
  // Edições e exclusões: cursor composto (instante UTC com microssegundos, id) das alterações já entregues. Sem `since`, a conexão não recebe alterações.
  // `rootSince` (thread): mesma ideia para a mensagem raiz, que mora em outra tabela.
  since?: string; sinceId?: string; rootSince?: string;
};
// `reactions`: texto JSON com [{code, count}] (só contagens, nunca quem reagiu); vazio quando a mensagem foi apagada.
export function parseCounts(text: string | undefined) {
  try {
    const list: unknown = JSON.parse(text ?? '[]');
    return Array.isArray(list) ? list.slice(0, 12) : [];
  } catch { return []; }
}
export type Change = { id: string; body: string; edited: boolean; deleted: boolean; changed_at: string; root?: boolean; reactions: string; pinned?: boolean; author?: string };
export type CommunityConn = Base & {
  kind: 'community'; account: string; community: string; room: string; version: string;
  after: string; cursor: string; since: string; sinceId: string;
  // Presença e digitação da sala: nome, preferência de ocultar e contas bloqueadas nos dois sentidos (renovadas a cada tick).
  name?: string; hidden?: boolean; hides?: Set<string>;
  // Cursor composto (changed_at, id) das respostas de thread da sala, só para contagens (evento `replies`).
  rsince?: string; rsinceId?: string;
  // Cursor composto (pin_changed_at, id) das fixações da sala (evento `pins` com a lista atual).
  psince?: string; psinceId?: string;
  // Cursor composto (reaction_changed_at, id) das reações da sala (evento `reactions`, só contagens).
  xsince?: string; xsinceId?: string;
};
// Fio de uma mensagem da sala: respostas novas por id e alterações (edição, remoção) pelo cursor composto (changed_at, id).
export type CommunityThreadConn = Base & {
  kind: 'cthread'; account: string; community: string; room: string; parent: string; version: string;
  after: string; cursor: string; since: string; sinceId: string;
  name?: string; hidden?: boolean; hides?: Set<string>;
  xsince?: string; xsinceId?: string;
};
// Sessão de agente (/agent/events): só o dono do workspace (ação manage). O texto vem da memória do processo (nunca do banco).
export type AgentConn = Base & {
  kind: 'agent'; account: string; workspace: string; job: string; cursor: number;
  text: (state: string, sequence: number) => string | undefined;
};
// Sessão de Remote Control (/remote/events): diagnóstico, protocolo v2 intacto.
export type RemoteConn = Base & { kind: 'remote'; workspace: string; job: string; cursor: number };
// Avisos de limite da conta (/agent/limits/events): cursor = seq do último aviso entregue; unread = última contagem enviada.
export type NoticeConn = Base & { kind: 'notices'; account: string; cursor: number; unread: number };
export type Conn = WorkspaceConn | CommunityConn | CommunityThreadConn | AgentConn | RemoteConn | NoticeConn;
type Held = AgentConn | RemoteConn;
const manageRoles = (['owner', 'administrator', 'member', 'guest'] as const).filter(role => permits(role, 'manage'));
const activeAgent = new Set(['pending', 'running', 'cancelling']);
const activeRemote = new Set(['pending', 'running']);

export type HubStats = {
  connections: number; ticks: number; skipped: number; failed: number; queries: number; deliveries: number;
  maxTickMs: number; closedStale: number; wakes: number;
};

const tickMs = 1000;
const wakeGapMs = 100; // intervalo mínimo entre inícios de tick quando acordado por NOTIFY
// Texto do agente chega em partes: tick próprio (só roda com conexões de agente), uma consulta por tick para todas.
const agentTickMs = 250;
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
  private agentTimer: NodeJS.Timeout | undefined;
  private running = false;
  private nextAt = 0;
  private lastStart = 0;
  private rerun = false;
  private watching = false;
  private agentRunning = false;
  private readonly db: Database;
  readonly presence = new Presence(() => this.conns as unknown as Iterable<PresenceConn>);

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
      this.presence.left(conn as PresenceConn);
    });
    this.presence.joined(conn as PresenceConn);
    if (conn.kind === 'agent') this.scheduleAgent(agentTickMs); else this.schedule(tickMs);
  }

  // Mudança da própria conta (silenciar, salvar, não lida): vai às outras abas e aparelhos que têm uma conversa aberta. O processo é único.
  personal(account: string, data: Record<string, unknown>) {
    const frame = `event: personal\ndata: ${JSON.stringify(data)}\n\n`;
    for (const conn of this.conns) if ('account' in conn && conn.account === account && conn.kind !== 'notices' && conn.kind !== 'agent') this.write(conn, frame);
  }

  private count(agent: boolean) {
    let total = 0;
    for (const conn of this.conns) if ((conn.kind === 'agent') === agent) total++;
    return total;
  }

  // Despertador (LISTEN/NOTIFY ou eventos em processo): só antecipa o próximo tick, no máximo um a cada 100 ms.
  // Nunca entrega o payload; a entrega segue pelas consultas em lote com revalidação. Sem despertador, vale o tick de 1 s.
  private watch() {
    if (this.watching || !this.db.watchLive) return;
    this.watching = true;
    this.db.watchLive(() => this.wake()).catch(() => { this.watching = false; });
  }

  wake() {
    if (!this.count(false)) return;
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
    if (this.timer || !this.count(false)) return;
    this.nextAt = Date.now() + delay;
    this.timer = setTimeout(() => void this.run(), delay);
    this.timer.unref();
  }

  private scheduleAgent(delay: number) {
    if (this.agentTimer || !this.count(true)) return;
    this.agentTimer = setTimeout(() => void this.runAgents(), delay);
    this.agentTimer.unref();
  }

  // Tick das sessões de agente (250 ms): mesmas regras de pool cheio, falha e varredura de conexão sem revalidação.
  async runAgents() {
    this.agentTimer = undefined;
    if (this.agentRunning || !this.count(true)) return;
    this.agentRunning = true;
    const started = performance.now();
    try {
      const pressure = this.db.pressure?.();
      if (pressure && (pressure.waiting > 0 || pressure.busy >= pressure.capacity - 1)) this.stats.skipped++;
      else {
        this.stats.ticks++;
        const agent = [...this.conns].filter((conn): conn is AgentConn => conn.kind === 'agent' && open(conn.res));
        if (agent.length) await this.agentCycle(agent);
      }
    } catch {
      this.stats.failed++;
    } finally {
      this.agentRunning = false;
      this.sweep();
      const elapsed = performance.now() - started;
      this.stats.maxTickMs = Math.max(this.stats.maxTickMs, elapsed);
      this.scheduleAgent(Math.max(50, agentTickMs - elapsed));
    }
  }

  private async query<T>(sql: string, params: unknown[], tx: Queryable = this.db) {
    this.stats.queries++;
    return (await tx.query<T>(sql, params)).rows;
  }

  // Um tick. Se o pool estiver ocupado, pula (as conexões abertas seguem, sem 503) e conta a métrica.
  async run() {
    this.timer = undefined;
    if (this.running || !this.count(false)) return;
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
    const workspace = all.filter((conn): conn is WorkspaceConn => conn.kind === 'channel' || conn.kind === 'thread' || conn.kind === 'direct');
    const community = all.filter((conn): conn is CommunityConn | CommunityThreadConn => conn.kind === 'community' || conn.kind === 'cthread');
    const remote = all.filter((conn): conn is RemoteConn => conn.kind === 'remote');
    for (const kind of ['channel', 'thread', 'direct'] as const) {
      const group = workspace.filter(conn => conn.kind === kind);
      if (group.length) await this.workspaceCycle(kind, group);
    }
    if (community.length) await this.communityCycle(community);
    if (remote.length) await this.remoteCycle(remote);
    const notices = all.filter((conn): conn is NoticeConn => conn.kind === 'notices');
    if (notices.length) await this.noticeCycle(notices);
  }

  // ---- Avisos de limite ----
  // Uma consulta por lote: revalida a sessão de cada conexão e traz só os avisos da própria conta. Sem linha, encerra sem evento
  // (a reconexão do navegador passa de novo pela autenticação, o que também cobre a rotação do token).
  private async noticeCycle(conns: NoticeConn[]) {
    for (const part of chunks(conns, connectionsPerQuery)) {
      const rows = await this.query<{ n: number; total: number; seq: number | null; id: string; kind: string; device: string; provider: string;
        model: string; window: string; reset: Date | null; at: Date; alert: boolean }>(`
        SELECT t.n::int AS n, c.total, e.*
        FROM unnest($1::text[], $2::uuid[], $3::bigint[]) WITH ORDINALITY AS t(token_hash, account, after, n)
        JOIN session s ON s.token_hash = t.token_hash AND s.expires_at > clock_timestamp() AND s.account_id = t.account
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS total FROM limit_notice x JOIN device d ON d.id = x.device_id AND d.revoked_at IS NULL
          WHERE x.owner_id = t.account AND x.read_at IS NULL AND talkbyte_phone_sees(s.family, x.device_id)
        ) c
        LEFT JOIN LATERAL (
          SELECT x.seq::float8 AS seq, x.id, x.kind, d.name AS device, x.provider, x.model, x.window_kind AS window, x.reset_at AS reset,
            x.created_at AS at,
            CASE WHEN x.kind = 'restored' THEN COALESCE(p.limit_restored, true) ELSE COALESCE(p.limit_estimated, false) END AS alert
          FROM limit_notice x JOIN device d ON d.id = x.device_id AND d.revoked_at IS NULL
          LEFT JOIN notification_pref p ON p.account_id = x.owner_id
          WHERE x.owner_id = t.account AND x.seq > t.after AND talkbyte_phone_sees(s.family, x.device_id) ORDER BY x.seq LIMIT ${pageSize}
        ) e ON true
        ORDER BY t.n, e.seq`, [part.map(conn => conn.tokenHash), part.map(conn => conn.account), part.map(conn => conn.cursor)]);
      part.forEach((conn, index) => {
        if (!open(conn.res)) return;
        const own = rows.filter(row => row.n === index + 1);
        if (!own.length) { this.conns.delete(conn); conn.res.end(); return; }
        conn.validatedAt = Date.now();
        const total = own[0].total;
        let sent = 0;
        for (const { seq, reset, at, id, kind, device, provider, model, window, alert } of own) {
          if (seq === null) continue;
          const data = JSON.stringify({ id, kind, device, provider, model, window, alert, seq, at: at.getTime(), resetAt: reset?.getTime() ?? null, unread: total });
          if (!this.write(conn, `id: ${seq}\nevent: notice\ndata: ${data}\n\n`)) return;
          conn.cursor = seq;
          sent++;
          this.stats.deliveries++;
        }
        if (!sent) this.write(conn, total === conn.unread ? ': heartbeat\n\n' : `event: state\ndata: {"unread":${total}}\n\n`);
        conn.unread = total;
      });
    }
  }

  // ---- Sessões de agente e remotas ----
  // Uma consulta por tick valida (sessão, dono, papel, sessão de agente do dono) e traz os eventos novos.
  // Sem linha = acesso perdido: "closed" (mesmo contrato de antes).
  private async agentCycle(conns: AgentConn[]) {
    for (const part of chunks(conns, connectionsPerQuery)) {
      const rows = await this.query<{ n: number; job_state: string; sequence: number | null; state: string; kind: string; reason: string | null }>(`
        SELECT t.n::int AS n, j.state AS job_state, e.sequence, e.state, e.kind, e.reason
        FROM unnest($1::text[], $2::uuid[], $3::uuid[], $4::uuid[], $5::int[])
          WITH ORDINALITY AS t(token_hash, account, workspace, job, after, n)
        JOIN session s ON s.token_hash = t.token_hash AND s.expires_at > clock_timestamp() AND s.account_id = t.account
        JOIN workspace_access a ON a.account_id = s.account_id AND a.workspace_id = t.workspace AND a.role::text = ANY($6::text[])
        JOIN agent_job j ON j.id = t.job AND j.owner_id = t.account AND j.workspace_id = t.workspace
        LEFT JOIN LATERAL (
          SELECT sequence, state, kind, reason FROM agent_job_event
          WHERE session_id = j.id AND sequence > t.after ORDER BY sequence LIMIT ${pageSize}
        ) e ON true
        ORDER BY t.n, e.sequence`, [
        part.map(conn => conn.tokenHash), part.map(conn => conn.account), part.map(conn => conn.workspace),
        part.map(conn => conn.job), part.map(conn => conn.cursor), manageRoles
      ]);
      this.deliverHeld(part, rows, activeAgent, (conn, row) => {
        const event = { sequence: row.sequence, state: row.state, kind: row.kind, reason: row.reason,
          ...(row.kind === 'text' && conn.text(row.job_state, row.sequence!) !== undefined ? { text: conn.text(row.job_state, row.sequence!) } : {}) };
        return `id: ${row.sequence}\nevent: output\ndata: ${JSON.stringify(event)}\n\n`;
      }, true);
    }
  }

  private async remoteCycle(conns: RemoteConn[]) {
    // Expira sessões remotas vencidas ou de dispositivos revogados dos workspaces abertos (uma escrita por tick).
    await settleRemote(this.db, [...new Set(conns.map(conn => conn.workspace))], null);
    for (const part of chunks(conns, connectionsPerQuery)) {
      const rows = await this.query<{ n: number; session_state: string; sequence: number | null; state: string; created_at: Date; job_state?: string }>(`
        SELECT t.n::int AS n, rs.state AS session_state, ev.sequence, ev.state, ev.created_at
        FROM unnest($1::text[], $2::uuid[], $3::uuid[], $4::int[]) WITH ORDINALITY AS t(token_hash, workspace, job, after, n)
        JOIN session s ON s.token_hash = t.token_hash AND s.expires_at > now()
        JOIN workspace w ON w.owner_id = s.account_id AND w.id = t.workspace
        JOIN device d ON d.workspace_id = w.id
        JOIN remote_session rs ON rs.device_id = d.id AND rs.id = t.job
        LEFT JOIN remote_session_event ev ON ev.session_id = rs.id AND ev.sequence > t.after
        ORDER BY t.n, ev.sequence`, [
        part.map(conn => conn.tokenHash), part.map(conn => conn.workspace), part.map(conn => conn.job), part.map(conn => conn.cursor)
      ]);
      for (const row of rows) row.job_state = row.session_state;
      this.deliverHeld(part, rows, activeRemote, (_conn, row) =>
        `id: ${row.sequence}\nevent: stage\ndata: ${JSON.stringify({ session_state: row.session_state, sequence: row.sequence, state: row.state, created_at: row.created_at })}\n\n`, false);
    }
  }

  private deliverHeld<C extends Held, R extends { n: number; job_state?: string; sequence: number | null }>(
    part: C[], rows: R[], activeStates: Set<string>, frame: (conn: C, row: R & { job_state: string }) => string, paged: boolean
  ) {
    const byConn = new Map<number, R[]>();
    for (const row of rows) {
      const list = byConn.get(row.n);
      if (list) list.push(row); else byConn.set(row.n, [row]);
    }
    part.forEach((conn, index) => {
      if (!open(conn.res)) return;
      const own = byConn.get(index + 1);
      if (!own) { this.conns.delete(conn); conn.res.end('event: closed\ndata: {}\n\n'); return; }
      conn.validatedAt = Date.now();
      let sent = 0;
      for (const row of own) {
        if (row.sequence === null) continue;
        if (!this.write(conn, frame(conn, row as R & { job_state: string }))) return;
        conn.cursor = row.sequence;
        sent++;
        this.stats.deliveries++;
      }
      // Termina só depois de entregar tudo (lote cheio continua no próximo tick).
      if (!activeStates.has(own[0].job_state!) && !(paged && sent >= pageSize)) {
        this.conns.delete(conn);
        conn.res.end('event: closed\ndata: {}\n\n');
      } else if (!sent) this.write(conn, ': heartbeat\n\n');
    });
  }

  // ---- Canal, thread e conversa direta ----
  private async workspaceCycle(kind: WorkspaceConn['kind'], conns: WorkspaceConn[]) {
    if (!scoped(this.db, 'chat')) return this.workspaceBatch(kind, conns, read => read(this.db));
    // Só forma lotes após conferir a conta da sessão. Nunca mistura contextos na transação.
    const valid = await this.validateWorkspace(conns);
    const groups = new Map<string, WorkspaceConn[]>();
    for (const conn of conns) {
      if (!open(conn.res)) continue;
      if (!conn.account || !valid.has(conn)) { this.revoke(conn); continue; }
      const key = conn.account + '/' + conn.workspace;
      const group = groups.get(key);
      if (group) group.push(conn); else groups.set(key, [conn]);
    }
    for (const group of groups.values()) {
      const { account, workspace } = group[0];
      await this.workspaceBatch(kind, group, read => scopedRead(this.db, 'chat', account!, workspace, read));
    }
  }

  private async workspaceBatch(kind: WorkspaceConn['kind'], conns: WorkspaceConn[],
    read: <T>(operation: (tx: Queryable) => Promise<T>) => Promise<T>) {
    // Libera a conexão do pool antes de revalidar e escrever no transporte.
    const news = await read(tx => this.fetchRounds(conns, conn => kind === 'thread' ? conn.parent! : conn.target,
      (keys, afters) => this.workspaceNews(tx, kind, keys, afters)));
    const valid = await this.validateWorkspace(conns);
    const photos = await livePhotos(this.db, [...news.values()].flat());
    for (const conn of conns) {
      if (!open(conn.res)) continue;
      if (!valid.has(conn)) { this.revoke(conn); continue; }
      conn.validatedAt = Date.now();
      const rows = news.get(conn) ?? [];
      if (!rows.length) { this.write(conn, ': heartbeat\n\n'); continue; }
      for (const row of rows) {
        // `mine` só diz à própria conexão se ela é a autora (para mostrar "Opções"); o id da conta nunca sai.
        const data = JSON.stringify({ ...row, group: authorGroup(row.author_id), ...photoFields(photos, row.author_id), mine: conn.account !== undefined && conn.account === row.author_id });
        if (!this.write(conn, `id: ${row.id}\nevent: message\ndata: ${data}\n\n`)) break;
        conn.after = row.id;
        this.stats.deliveries++;
      }
    }
    // Alterações depois das novidades: o cursor de ids já avançou, então nada que acabou de chegar escapa de uma edição seguinte.
    const active = conns.filter(conn => valid.has(conn) && open(conn.res) && conn.since !== undefined && conn.sinceId !== undefined);
    if (!active.length) return;
    const changes = await read(tx => this.workspaceChanges(tx, kind, active));
    if (!changes.size) return;
    const current = await this.validateWorkspace([...changes.keys()]);
    for (const [conn, list] of changes) {
      if (!open(conn.res)) continue;
      if (!current.has(conn)) { this.revoke(conn); continue; }
      for (const change of list) {
        if (!this.write(conn, `event: updated\ndata: ${JSON.stringify({ id: change.id, body: change.body, edited: change.edited, deleted: change.deleted, root: change.root, reactions: parseCounts(change.reactions), pinned: change.pinned, author: change.pinned ? change.author : undefined })}\n\n`)) break;
        if (change.root) conn.rootSince = change.changed_at;
        else { conn.since = change.changed_at; conn.sinceId = change.id; }
        this.stats.deliveries++;
      }
    }
  }

  // Edições e exclusões de mensagens já entregues (id <= cursor da conexão), a partir do cursor composto de cada conexão.
  // Uma consulta por lote de alvos. A página de cada alvo parte do menor cursor do grupo.
  private async workspaceChanges(tx: Queryable, kind: WorkspaceConn['kind'], live: WorkspaceConn[]) {
    const out = new Map<WorkspaceConn, Change[]>();
    const groups = new Map<string, WorkspaceConn[]>();
    for (const conn of live) {
      const key = kind === 'thread' ? conn.parent! : conn.target;
      const list = groups.get(key);
      if (list) list.push(conn); else groups.set(key, [conn]);
    }
    const sql = {
      channel: `
        SELECT g.target::text AS target, r.id::text AS id, r.body, r.edited_at IS NOT NULL AS edited, r.deleted_at IS NOT NULL AS deleted,
          r.pinned_at IS NOT NULL AS pinned, (SELECT name FROM account WHERE id = r.author_id) AS author,
          CASE WHEN r.deleted_at IS NULL THEN (SELECT COALESCE(json_agg(json_build_object('code', x.code, 'count', x.n) ORDER BY x.code), '[]'::json)::text FROM (SELECT code, count(*)::int AS n FROM channel_reaction WHERE message_id = r.id GROUP BY code) x) ELSE '[]' END AS reactions,
          to_char(r.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at
        FROM unnest($1::uuid[], $2::timestamptz[], $3::bigint[], $4::bigint[]) AS g(target, since, since_id, cursor)
        CROSS JOIN LATERAL (
          SELECT id, author_id, pinned_at, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, edited_at, deleted_at, changed_at FROM message
          WHERE channel_id = g.target AND changed_at IS NOT NULL AND (changed_at, id) > (g.since, g.since_id) AND id <= g.cursor
          ORDER BY changed_at, id LIMIT 100
        ) r ORDER BY g.target, r.changed_at, r.id`,
      thread: `
        SELECT g.target::text AS target, r.id::text AS id, r.body, r.edited_at IS NOT NULL AS edited, r.deleted_at IS NOT NULL AS deleted,
          CASE WHEN r.deleted_at IS NULL THEN (SELECT COALESCE(json_agg(json_build_object('code', x.code, 'count', x.n) ORDER BY x.code), '[]'::json)::text FROM (SELECT code, count(*)::int AS n FROM thread_reaction WHERE reply_id = r.id GROUP BY code) x) ELSE '[]' END AS reactions,
          to_char(r.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at
        FROM unnest($1::bigint[], $2::timestamptz[], $3::bigint[], $4::bigint[]) AS g(target, since, since_id, cursor)
        CROSS JOIN LATERAL (
          SELECT id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, edited_at, deleted_at, changed_at FROM channel_reply
          WHERE parent_id = g.target AND changed_at IS NOT NULL AND (changed_at, id) > (g.since, g.since_id) AND id <= g.cursor
          ORDER BY changed_at, id LIMIT 100
        ) r ORDER BY g.target, r.changed_at, r.id`,
      direct: `
        SELECT g.target::text AS target, r.id::text AS id, r.body, r.edited_at IS NOT NULL AS edited, r.deleted_at IS NOT NULL AS deleted,
          CASE WHEN r.deleted_at IS NULL THEN (SELECT COALESCE(json_agg(json_build_object('code', x.code, 'count', x.n) ORDER BY x.code), '[]'::json)::text FROM (SELECT code, count(*)::int AS n FROM direct_reaction WHERE message_id = r.id GROUP BY code) x) ELSE '[]' END AS reactions,
          to_char(r.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at
        FROM unnest($1::uuid[], $2::timestamptz[], $3::bigint[], $4::bigint[]) AS g(target, since, since_id, cursor)
        CROSS JOIN LATERAL (
          SELECT id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, edited_at, deleted_at, changed_at FROM direct_message
          WHERE conversation_id = g.target AND changed_at IS NOT NULL AND (changed_at, id) > (g.since, g.since_id) AND id <= g.cursor
          ORDER BY changed_at, id LIMIT 100
        ) r ORDER BY g.target, r.changed_at, r.id`
    }[kind];
    const keys = [...groups.keys()];
    for (const part of chunks(keys, targetsPerQuery)) {
      const lows = part.map(key => groups.get(key)!.reduce((low, conn) => after(low.since!, low.sinceId!, conn.since!, conn.sinceId!) ? conn : low));
      const rows = await this.query<Change & { target: string }>(sql, [
        part, lows.map(conn => conn.since), lows.map(conn => conn.sinceId),
        part.map(key => groups.get(key)!.reduce((top, conn) => bigger(conn.after, top) ? conn.after : top, '0'))
      ], tx);
      for (const key of part) {
        const mine = rows.filter(row => row.target === key);
        for (const conn of groups.get(key)!) {
          const list = mine.filter(row => after(row.changed_at, row.id, conn.since!, conn.sinceId!) && !bigger(row.id, conn.after));
          if (list.length) out.set(conn, list.slice(0, pageSize));
        }
      }
    }
    if (kind !== 'thread') return out;
    // Mensagem raiz da thread (tabela `message`): uma linha por thread aberta.
    const roots = live.filter(conn => conn.rootSince !== undefined);
    for (const part of chunks(roots, connectionsPerQuery)) {
      const rows = await this.query<Change & { n: number }>(`
        SELECT t.n::int AS n, m.id::text AS id, CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END AS body,
          m.edited_at IS NOT NULL AS edited, m.deleted_at IS NOT NULL AS deleted,
          CASE WHEN m.deleted_at IS NULL THEN (SELECT COALESCE(json_agg(json_build_object('code', x.code, 'count', x.n) ORDER BY x.code), '[]'::json)::text FROM (SELECT code, count(*)::int AS n FROM channel_reaction WHERE message_id = m.id GROUP BY code) x) ELSE '[]' END AS reactions,
          to_char(m.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at
        FROM unnest($1::bigint[], $2::timestamptz[]) WITH ORDINALITY AS t(parent, since, n)
        JOIN message m ON m.id = t.parent AND m.changed_at IS NOT NULL AND m.changed_at > t.since`,
      [part.map(conn => conn.parent), part.map(conn => conn.rootSince)], tx);
      for (const { n, ...row } of rows) {
        const conn = part[n - 1];
        out.set(conn, [...(out.get(conn) ?? []), { ...row, root: true }]);
      }
    }
    return out;
  }

  private async workspaceNews(tx: Queryable, kind: WorkspaceConn['kind'], keys: string[], afters: string[]) {
    const sql = {
      channel: `
        SELECT g.target::text AS target, m.id::text AS id, m.body, m.created_at, m.author_id, account.name AS author, m.edited, m.deleted
        FROM unnest($1::uuid[], $2::bigint[]) AS g(target, after)
        CROSS JOIN LATERAL (
          SELECT id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, created_at, author_id, edited_at IS NOT NULL AS edited, deleted_at IS NOT NULL AS deleted FROM message
          WHERE channel_id = g.target AND id > g.after ORDER BY id LIMIT 100
        ) m JOIN account ON account.id = m.author_id
        ORDER BY g.target, m.id`,
      thread: `
        SELECT g.target::text AS target, r.id::text AS id, r.body, r.created_at, r.author_id, account.name AS author, r.edited, r.deleted
        FROM unnest($1::bigint[], $2::bigint[]) AS g(target, after)
        CROSS JOIN LATERAL (
          SELECT id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, created_at, author_id, edited_at IS NOT NULL AS edited, deleted_at IS NOT NULL AS deleted FROM channel_reply
          WHERE parent_id = g.target AND id > g.after ORDER BY id LIMIT 100
        ) r JOIN account ON account.id = r.author_id
        ORDER BY g.target, r.id`,
      direct: `
        SELECT g.target::text AS target, m.id::text AS id, m.body, m.created_at, m.author_id, account.name AS author, m.edited, m.deleted
        FROM unnest($1::uuid[], $2::bigint[]) AS g(target, after)
        CROSS JOIN LATERAL (
          SELECT id, CASE WHEN deleted_at IS NULL THEN body ELSE '' END AS body, created_at, author_id, edited_at IS NOT NULL AS edited, deleted_at IS NOT NULL AS deleted FROM direct_message
          WHERE conversation_id = g.target AND id > g.after ORDER BY id LIMIT 100
        ) m JOIN account ON account.id = m.author_id
        ORDER BY g.target, m.id`
    }[kind];
    const rows = await this.query<Row & { target: string }>(sql, [keys, afters], tx);
    const out = new Map<string, Row[]>(keys.map(key => [key, []]));
    for (const row of rows) out.get(row.target)?.push(row);
    return out;
  }

  // Sessão válida + associação atual + alvo ainda existente, para todas as conexões em poucas consultas.
  private async validateWorkspace(conns: WorkspaceConn[]) {
    const valid = new Set<WorkspaceConn>();
    for (const part of chunks(conns, connectionsPerQuery)) {
      const rows = await this.query<{ n: number; account_id: string }>(`
        SELECT t.n::int AS n, s.account_id
        FROM unnest($1::text[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::uuid[], $7::uuid[], $8::uuid[])
          WITH ORDINALITY AS t(token_hash, workspace, kind, target, parent, scope, version, peer, n)
        JOIN session s ON s.token_hash = t.token_hash AND s.expires_at > clock_timestamp()
          AND (t.scope IS NULL OR (s.active_workspace = t.workspace AND s.scope_version = t.scope))
        JOIN workspace_access a ON a.account_id = s.account_id AND a.workspace_id = t.workspace
          AND (t.version IS NULL OR a.access_version = t.version)
        WHERE NOT EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id=t.workspace
            AND m.account_id=s.account_id AND m.role='guest' AND m.expires_at<=clock_timestamp())
          AND (t.peer IS NULL OR EXISTS (SELECT 1 FROM workspace_access p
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
      for (const { n, account_id } of rows) {
        const conn = part[n - 1];
        if (!conn.account || conn.account === account_id) valid.add(conn);
      }
    }
    return valid;
  }

  // ---- Salas de comunidade ----
  private async communityCycle(all: (CommunityConn | CommunityThreadConn)[]) {
    const valid = new Set<CommunityConn | CommunityThreadConn>();
    const conns = all;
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
    const living = conns.filter(conn => open(conn.res) && valid.has(conn));
    for (const conn of conns) if (open(conn.res) && !valid.has(conn)) this.revoke(conn);
    if (!living.length) return;
    const alive = living.filter((conn): conn is CommunityConn => conn.kind === 'community');
    const threads = living.filter((conn): conn is CommunityThreadConn => conn.kind === 'cthread');
    const accounts = [...new Set(living.map(conn => conn.account))];
    const blocks = new Map<string, Set<string>>();
    const apart = new Map<string, Set<string>>();
    const add = (map: Map<string, Set<string>>, key: string, value: string) => {
      const set = map.get(key) ?? new Set<string>();
      set.add(value);
      map.set(key, set);
    };
    for (const part of chunks(accounts, connectionsPerQuery)) {
      const mine = new Set(part);
      const rows = await this.query<{ blocker_id: string; blocked_id: string }>(
        'SELECT blocker_id::text, blocked_id::text FROM account_block WHERE blocker_id = ANY($1::uuid[]) OR blocked_id = ANY($1::uuid[])', [part]);
      for (const row of rows) {
        add(apart, row.blocker_id, row.blocked_id);
        add(apart, row.blocked_id, row.blocker_id);
        if (mine.has(row.blocker_id)) add(blocks, row.blocker_id, row.blocked_id);
      }
    }
    for (const conn of living) conn.hides = apart.get(conn.account) ?? new Set<string>();
    if (threads.length) await this.threadDelivery(threads, blocks);
    await this.reactionDelivery(living, blocks);
    if (!alive.length) return;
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
    const counts = await this.replyChanges(alive);
    const pins = await this.pinChanges(alive);
    const photos = await livePhotos(this.db, [...news.values()].flat());
    for (const conn of alive) {
      if (!open(conn.res)) continue;
      conn.validatedAt = Date.now();
      const hidden = blocks.get(conn.account);
      for (const row of news.get(conn) ?? []) {
        conn.after = row.id;
        if (hidden?.has(row.author_id)) continue;
        const { author_id, ...rest } = row;
        if (!this.write(conn, `id: ${row.id}\nevent: message\ndata: ${JSON.stringify({ ...rest, group: authorGroup(author_id), author_id, photo: photos.get(author_id) })}\n\n`)) break;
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
      // Contagens de respostas por mensagem (só números, nunca texto): o último valor de cada mensagem desde o cursor da conexão.
      const totals = new Map<string, number>();
      for (const row of counts.get(conn.room) ?? []) {
        if (!after(row.changed_at, row.reply, conn.rsince ?? conn.since, conn.rsinceId ?? '0')) continue;
        totals.set(row.id, Number(row.total));
        conn.rsince = row.changed_at;
        conn.rsinceId = row.reply;
      }
      // Fixadas: quando há mudança desde o cursor da conexão, a lista atual inteira (no máximo 5, sem as pessoas que ela bloqueou).
      const pinned = pins.changes.get(conn.room) ?? [];
      let moved = false;
      for (const row of pinned) {
        if (!after(row.changed_at, row.id, conn.psince ?? conn.since, conn.psinceId ?? '0')) continue;
        conn.psince = row.changed_at;
        conn.psinceId = row.id;
        moved = true;
      }
      if (moved) {
        const list = (pins.lists.get(conn.room) ?? []).filter(item => !hidden?.has(item.author_id));
        this.write(conn, `event: pins\ndata: ${JSON.stringify({ pins: list.map(item => ({ id: item.id, author: item.author, body: item.body, created_at: item.created_at, pinned_at: item.pinned_at, group: authorGroup(item.author_id) })) })}\n\n`);
      }
      for (const [id, total] of totals) this.write(conn, `event: replies\ndata: ${JSON.stringify({ id, total })}\n\n`);
      this.write(conn, ': heartbeat\n\n');
    }
  }

  // Reações (mensagens da sala e respostas de fio): alterações desde o menor cursor composto de cada sala; para cada alvo alterado, as
  // contagens atuais (nunca quem reagiu), sem as reações de pessoas que a conta bloqueou. Uma consulta de contagem por conjunto de bloqueios.
  private async reactionDelivery(conns: (CommunityConn | CommunityThreadConn)[], blocks: Map<string, Set<string>>) {
    const rooms = new Map<string, { since: string; sinceId: string }>();
    for (const conn of conns) {
      const since = conn.xsince ?? conn.since;
      const sinceId = conn.xsinceId ?? '0';
      const current = rooms.get(conn.room);
      if (!current || after(current.since, current.sinceId, since, sinceId)) rooms.set(conn.room, { since, sinceId });
    }
    type Changed = { kind: 'message' | 'reply'; id: string; parent: string; at: string };
    const changes = new Map<string, Changed[]>();
    for (const part of chunks([...rooms.keys()], targetsPerQuery)) {
      const rows = await this.query<Changed & { room: string }>(`
        SELECT g.room::text AS room, c.kind, c.id::text AS id, c.parent::text AS parent,
          to_char(c.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
        FROM unnest($1::uuid[], $2::timestamptz[], $3::bigint[]) AS g(room, since, since_id)
        CROSS JOIN LATERAL (
          SELECT * FROM (
            SELECT 'message' AS kind, id, id AS parent, reaction_changed_at AS at FROM community_message
            WHERE room_id = g.room AND removed_at IS NULL AND reaction_changed_at IS NOT NULL AND (reaction_changed_at, id) > (g.since, g.since_id)
            UNION ALL
            SELECT 'reply' AS kind, id, message_id AS parent, reaction_changed_at AS at FROM community_reply
            WHERE room_id = g.room AND removed_at IS NULL AND reaction_changed_at IS NOT NULL AND (reaction_changed_at, id) > (g.since, g.since_id)
          ) merged ORDER BY at, id LIMIT 100
        ) c ORDER BY g.room, c.at, c.id`,
      [part, part.map(room => rooms.get(room)!.since), part.map(room => rooms.get(room)!.sinceId)]);
      for (const row of rows) {
        const list = changes.get(row.room) ?? [];
        list.push(row);
        changes.set(row.room, list);
      }
    }
    if (!changes.size) return;
    // O que cada conexão ainda não recebeu (a sala inteira para a sala; só as respostas do fio para o fio).
    const wanted = new Map<CommunityConn | CommunityThreadConn, Changed[]>();
    const need = new Map<string, { messages: Set<string>; replies: Set<string>; blocked: string[] }>();
    for (const conn of conns) {
      const list = (changes.get(conn.room) ?? []).filter(row => after(row.at, row.id, conn.xsince ?? conn.since, conn.xsinceId ?? '0'))
        .slice(0, pageSize);
      if (!list.length) continue;
      wanted.set(conn, list);
      const blocked = [...(blocks.get(conn.account) ?? [])].sort();
      const key = blocked.join(',');
      const group = need.get(key) ?? { messages: new Set<string>(), replies: new Set<string>(), blocked };
      for (const row of list) {
        if (conn.kind === 'cthread' && (row.kind !== 'reply' || row.parent !== conn.parent)) continue;
        (row.kind === 'message' ? group.messages : group.replies).add(row.id);
      }
      need.set(key, group);
    }
    const counts = new Map<string, Map<string, { code: string; count: number }[]>>();
    for (const [key, group] of need) {
      const found = new Map<string, { code: string; count: number }[]>();
      const lookups = [
        ['message', `SELECT message_id::text AS id, code, count(*)::int AS count FROM community_reaction
          WHERE message_id = ANY($1::bigint[]) AND account_id <> ALL($2::uuid[]) GROUP BY message_id, code`, group.messages],
        ['reply', `SELECT reply_id::text AS id, code, count(*)::int AS count FROM community_reply_reaction
          WHERE reply_id = ANY($1::bigint[]) AND account_id <> ALL($2::uuid[]) GROUP BY reply_id, code`, group.replies]
      ] as const;
      for (const [kind, sql, ids] of lookups) {
        for (const part of chunks([...ids], targetsPerQuery)) {
          for (const row of await this.query<{ id: string; code: string; count: number }>(sql, [part, group.blocked])) {
            const name = kind + ':' + row.id;
            found.set(name, [...(found.get(name) ?? []), { code: row.code, count: Number(row.count) }]);
          }
        }
      }
      counts.set(key, found);
    }
    for (const [conn, list] of wanted) {
      if (!open(conn.res)) continue;
      const found = counts.get([...(blocks.get(conn.account) ?? [])].sort().join(','));
      for (const row of list) {
        conn.xsince = row.at;
        conn.xsinceId = row.id;
        if (conn.kind === 'cthread' && (row.kind !== 'reply' || row.parent !== conn.parent)) continue;
        const reactions = found?.get(row.kind + ':' + row.id) ?? [];
        this.write(conn, `event: reactions\ndata: ${JSON.stringify({ kind: row.kind, id: row.id, reactions })}\n\n`);
      }
    }
  }

  // Fixações: mudanças desde o menor cursor de cada sala e, para as salas que mudaram, a lista atual de fixadas.
  private async pinChanges(conns: CommunityConn[]) {
    const rooms = new Map<string, { since: string; sinceId: string }>();
    for (const conn of conns) {
      const since = conn.psince ?? conn.since;
      const sinceId = conn.psinceId ?? '0';
      const current = rooms.get(conn.room);
      if (!current || !after(since, sinceId, current.since, current.sinceId)) rooms.set(conn.room, { since, sinceId });
    }
    const changes = new Map<string, { id: string; changed_at: string }[]>();
    const lists = new Map<string, { room: string; id: string; author: string; author_id: string; body: string; created_at: Date; pinned_at: Date }[]>();
    const ids = [...rooms.keys()];
    for (const part of chunks(ids, targetsPerQuery)) {
      const rows = await this.query<{ room: string; id: string; changed_at: string }>(`
        SELECT g.room::text AS room, p.id::text AS id, to_char(p.pin_changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at
        FROM unnest($1::uuid[], $2::timestamptz[], $3::bigint[]) AS g(room, since, since_id)
        CROSS JOIN LATERAL (
          SELECT id, pin_changed_at FROM community_message
          WHERE room_id = g.room AND pin_changed_at IS NOT NULL AND (pin_changed_at, id) > (g.since, g.since_id)
          ORDER BY pin_changed_at, id LIMIT 100
        ) p ORDER BY g.room, p.pin_changed_at, p.id`,
      [part, part.map(room => rooms.get(room)!.since), part.map(room => rooms.get(room)!.sinceId)]);
      for (const row of rows) {
        const list = changes.get(row.room) ?? [];
        list.push(row);
        changes.set(row.room, list);
      }
      const changed = [...new Set(rows.map(row => row.room))];
      if (!changed.length) continue;
      const found = await this.query<{ room: string; id: string; author: string; author_id: string; body: string; created_at: Date; pinned_at: Date }>(`
        SELECT msg.room_id::text AS room, msg.id::text AS id, a.name AS author, msg.author_id, msg.body, msg.created_at, msg.pinned_at
        FROM community_message msg JOIN account a ON a.id = msg.author_id
        WHERE msg.room_id = ANY($1::uuid[]) AND msg.pinned_at IS NOT NULL AND msg.removed_at IS NULL
        ORDER BY msg.room_id, msg.pinned_at DESC, msg.id DESC`, [changed]);
      for (const row of found) {
        const list = lists.get(row.room) ?? [];
        if (list.length < 5) list.push(row);
        lists.set(row.room, list);
      }
    }
    return { changes, lists };
  }

  // Alterações de respostas (criação, edição, remoção) de cada sala aberta, a partir do menor cursor composto de cada sala.
  private async replyChanges(conns: CommunityConn[]) {
    const rooms = new Map<string, { since: string; sinceId: string }>();
    for (const conn of conns) {
      const since = conn.rsince ?? conn.since;
      const sinceId = conn.rsinceId ?? '0';
      const current = rooms.get(conn.room);
      if (!current || !after(since, sinceId, current.since, current.sinceId)) rooms.set(conn.room, { since, sinceId });
    }
    const out = new Map<string, { id: string; reply: string; changed_at: string; total: number }[]>();
    const ids = [...rooms.keys()];
    for (const part of chunks(ids, targetsPerQuery)) {
      const rows = await this.query<{ room: string; id: string; reply: string; changed_at: string; total: number }>(`
        SELECT g.room::text AS room, c.message_id::text AS id, c.id::text AS reply,
          to_char(c.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at,
          (SELECT count(*)::int FROM community_reply x WHERE x.message_id = c.message_id AND x.removed_at IS NULL) AS total
        FROM unnest($1::uuid[], $2::timestamptz[], $3::bigint[]) AS g(room, since, since_id)
        CROSS JOIN LATERAL (
          SELECT id, message_id, changed_at FROM community_reply
          WHERE room_id = g.room AND (changed_at, id) > (g.since, g.since_id) ORDER BY changed_at, id LIMIT 100
        ) c ORDER BY g.room, c.changed_at, c.id`,
      [part, part.map(room => rooms.get(room)!.since), part.map(room => rooms.get(room)!.sinceId)]);
      for (const row of rows) {
        const list = out.get(row.room) ?? [];
        list.push(row);
        out.set(row.room, list);
      }
    }
    return out;
  }

  // ---- Fios de comunidade ----
  // Respostas novas (por id) e alterações (edição e remoção, pelo cursor composto), sem as de pessoas que a conta bloqueou.
  private async threadDelivery(conns: CommunityThreadConn[], blocks: Map<string, Set<string>>) {
    const news = await this.fetchRounds(conns, conn => conn.parent, async (keys, afters) => {
      const rows = await this.query<Row & { parent: string; removed: boolean; edited: boolean }>(`
        SELECT g.parent::text AS parent, r.id::text AS id, a.name AS author, r.author_id, r.body, r.created_at,
          r.removed_at IS NOT NULL AS removed, r.edited_at IS NOT NULL AS edited
        FROM unnest($1::bigint[], $2::bigint[]) AS g(parent, after)
        CROSS JOIN LATERAL (
          SELECT id, author_id, body, created_at, removed_at, edited_at FROM community_reply
          WHERE message_id = g.parent AND id > g.after ORDER BY id LIMIT 100
        ) r JOIN account a ON a.id = r.author_id
        ORDER BY g.parent, r.id`, [keys, afters]);
      const out = new Map<string, Row[]>(keys.map(key => [key, []]));
      for (const row of rows) out.get(row.parent)?.push(row);
      return out;
    }, true);
    const parents = new Map<string, { since: string; sinceId: string; cursor: string }>();
    for (const conn of conns) {
      const current = parents.get(conn.parent);
      const older = !current || !after(conn.since, conn.sinceId, current.since, current.sinceId);
      parents.set(conn.parent, {
        since: older ? conn.since : current.since,
        sinceId: older ? conn.sinceId : current.sinceId,
        cursor: !current || bigger(conn.cursor, current.cursor) ? conn.cursor : current.cursor
      });
    }
    const changes = new Map<string, { id: string; author_id: string; body: string | null; edited: boolean; removed: boolean; changed_at: string }[]>();
    const keys = [...parents.keys()];
    for (const part of chunks(keys, targetsPerQuery)) {
      const rows = await this.query<{ parent: string; id: string; author_id: string; body: string | null; edited: boolean; removed: boolean; changed_at: string }>(`
        SELECT g.parent::text AS parent, r.id::text AS id, r.author_id, r.body, r.edited_at IS NOT NULL AS edited, r.removed_at IS NOT NULL AS removed,
          to_char(r.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at
        FROM unnest($1::bigint[], $2::timestamptz[], $3::bigint[], $4::bigint[]) AS g(parent, since, since_id, cursor)
        CROSS JOIN LATERAL (
          SELECT id, author_id, body, edited_at, removed_at, changed_at FROM community_reply
          WHERE message_id = g.parent AND (edited_at IS NOT NULL OR removed_at IS NOT NULL)
            AND (changed_at, id) > (g.since, g.since_id) AND id <= g.cursor
          ORDER BY changed_at, id LIMIT 100
        ) r ORDER BY g.parent, r.changed_at, r.id`,
      [part, part.map(parent => parents.get(parent)!.since), part.map(parent => parents.get(parent)!.sinceId), part.map(parent => parents.get(parent)!.cursor)]);
      for (const row of rows) {
        const list = changes.get(row.parent) ?? [];
        list.push(row);
        changes.set(row.parent, list);
      }
    }
    const photos = await livePhotos(this.db, [...news.values()].flat());
    for (const conn of conns) {
      if (!open(conn.res)) continue;
      conn.validatedAt = Date.now();
      const hidden = blocks.get(conn.account);
      for (const row of news.get(conn) ?? []) {
        conn.after = row.id;
        if (hidden?.has(row.author_id)) continue;
        const { author_id, ...rest } = row;
        if (!this.write(conn, `id: ${row.id}\nevent: message\ndata: ${JSON.stringify({ ...rest, group: authorGroup(author_id), author_id, photo: photos.get(author_id) })}\n\n`)) break;
        conn.cursor = row.id;
        this.stats.deliveries++;
      }
      let count = 0;
      for (const row of changes.get(conn.parent) ?? []) {
        if (count >= pageSize) break;
        if (!after(row.changed_at, row.id, conn.since, conn.sinceId) || bigger(row.id, conn.cursor)) continue;
        count++;
        if (!hidden?.has(row.author_id)) {
          this.write(conn, `event: updated\ndata: ${JSON.stringify({ id: row.id, body: row.body, edited: row.edited, removed: row.removed })}\n\n`);
        }
        conn.since = row.changed_at;
        conn.sinceId = row.id;
      }
      this.write(conn, ': heartbeat\n\n');
    }
  }

  // Entrega imediata de uma conexão recém-aberta (sala de comunidade), pelo mesmo caminho do tick.
  async deliverNow(conn: CommunityConn | CommunityThreadConn) {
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
