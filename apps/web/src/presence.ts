import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database } from './database.ts';
import { recordConsent } from './privacy.ts';

// Presença e digitação efêmeras. Nada é gravado: o estado vive nas conexões SSE já abertas (LiveHub) e some com elas.
// "Online" = conta com uma sala de canal, thread, conversa direta (escopo: workspace) ou sala de comunidade (escopo: comunidade)
// aberta. Os escopos nunca se misturam: comunidade usa a chave `c:<id>`, que não colide com UUID de workspace.
// Sem consulta nova por conexão: a difusão é agrupada (um envio por escopo a cada 750 ms no máximo) e o aviso de digitação
// vai direto às conexões da sala.
export type PresenceConn = {
  res: ServerResponse; kind: string; workspace?: string; target?: string; parent?: string | null; community?: string; room?: string;
  account?: string; name?: string; hidden?: boolean; validatedAt: number;
  // Só salas de comunidade: contas que esta conta bloqueou ou que a bloquearam (atualizado a cada tick do LiveHub).
  hides?: Set<string>;
};

const debounceMs = 750;
const typingGapMs = 2000; // uma digitação aceita por conta a cada 2 s; o excedente é descartado em silêncio
const freshMs = 5000; // só recebe aviso de digitação quem foi revalidado há menos de 5 s
const maxNames = 12;
const budgetWindowMs = 10_000;
const budgetMax = 30; // pedidos de digitação por conta a cada 10 s (o cliente envia 1 a cada 3 s); o excesso recebe 429 antes de tocar o banco
const tracked = new Set(['channel', 'thread', 'direct', 'community', 'cthread']);
const inCommunity = (kind: string) => kind === 'community' || kind === 'cthread';
export const scopeOf = (conn: PresenceConn) => inCommunity(conn.kind) ? 'c:' + conn.community : conn.workspace!;
const targetOf = (conn: PresenceConn) => inCommunity(conn.kind) ? conn.room : conn.target;
const apart = (a: PresenceConn, b: PresenceConn) => !!(a.hides?.has(b.account!) || b.hides?.has(a.account!));
const open = (res: ServerResponse) => !res.destroyed && !res.writableEnded;

export class Presence {
  private readonly pending = new Set<string>();
  private readonly lastTyping = new Map<string, number>();
  private readonly budgets = new Map<string, { start: number; used: number }>();
  private timer: NodeJS.Timeout | undefined;
  private readonly conns: () => Iterable<PresenceConn>;

  constructor(conns: () => Iterable<PresenceConn>) { this.conns = conns; }

  // Orçamento por conta para os pedidos de digitação (conta o pedido, não o aviso). Devolve segundos de espera ou 0.
  budget(account: string, now = Date.now()) {
    if (this.budgets.size > 2000) for (const [key, item] of this.budgets) if (now - item.start > budgetWindowMs) this.budgets.delete(key);
    let item = this.budgets.get(account);
    if (!item || now - item.start >= budgetWindowMs) this.budgets.set(account, item = { start: now, used: 0 });
    if (++item.used <= budgetMax) return 0;
    return Math.max(1, Math.ceil((item.start + budgetWindowMs - now) / 1000));
  }

  // Conexões de sala com conta identificada, de um escopo (workspace ou comunidade).
  private rooms(scope: string) {
    const out: PresenceConn[] = [];
    for (const conn of this.conns()) {
      if (conn.account && tracked.has(conn.kind) && scopeOf(conn) === scope && open(conn.res)) out.push(conn);
    }
    return out;
  }

  changed(scope: string) {
    this.pending.add(scope);
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, debounceMs);
    this.timer.unref();
  }

  flush() {
    const list = [...this.pending];
    this.pending.clear();
    for (const scope of list) this.broadcast(scope);
  }

  // Quem está online, do ponto de vista de `viewer`: ocultos e pessoas bloqueadas (nos dois sentidos) não aparecem.
  private frame(conns: PresenceConn[], viewer?: PresenceConn) {
    const names = new Map<string, string>();
    for (const conn of conns) {
      if (conn.hidden || names.has(conn.account!) || (viewer && viewer !== conn && apart(viewer, conn))) continue;
      names.set(conn.account!, conn.name ?? '');
    }
    const sorted = [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    return `event: presence\ndata: ${JSON.stringify({ count: sorted.length, names: sorted.slice(0, maxNames) })}\n\n`;
  }

  broadcast(scope: string) {
    const conns = this.rooms(scope);
    if (!conns.length) return;
    const split = conns.some(conn => conn.hides?.size);
    const shared = split ? '' : this.frame(conns);
    for (const conn of conns) if (!conn.hidden) conn.res.write(split ? this.frame(conns, conn) : shared);
  }

  // Quem acabou de conectar recebe o retrato atual (sem esperar a difusão); os outros recebem na difusão agrupada.
  joined(conn: PresenceConn) {
    if (!conn.account || !tracked.has(conn.kind)) return;
    if (!conn.hidden) conn.res.write(this.frame(this.rooms(scopeOf(conn)), conn));
    this.changed(scopeOf(conn));
  }

  left(conn: PresenceConn) {
    if (conn.account && tracked.has(conn.kind)) this.changed(scopeOf(conn));
  }

  setHidden(account: string, hidden: boolean) {
    const scopes = new Set<string>();
    for (const conn of this.conns()) {
      if (conn.account !== account || !tracked.has(conn.kind)) continue;
      conn.hidden = hidden;
      scopes.add(scopeOf(conn));
      if (hidden && open(conn.res)) conn.res.write('event: presence\ndata: {"count":0,"names":[],"hidden":true}\n\n');
    }
    for (const scope of scopes) this.changed(scope);
  }

  // Avisa a sala de que a conta está digitando. Devolve quantas conexões receberam. O chamador já autorizou a conta.
  // `scope` é o UUID do workspace ou `c:<comunidade>`; `parent` identifica a thread. A taxa é por conta, em memória.
  typing(scope: string, kind: string, target: string, account: string, now = Date.now(), parent: string | null = null) {
    const last = this.lastTyping.get(account);
    if (last !== undefined && now - last < typingGapMs) return 0;
    if (this.lastTyping.size > 2000) for (const [key, at] of this.lastTyping) if (now - at > typingGapMs) this.lastTyping.delete(key);
    this.lastTyping.set(account, now);
    const all = this.rooms(scope);
    const mine = all.filter(conn => conn.account === account);
    if (!mine.length || mine.some(conn => conn.hidden)) return 0;
    const name = mine[0].name ?? '';
    const frame = `event: typing\ndata: ${JSON.stringify({ name })}\n\n`;
    let sent = 0;
    for (const conn of all) {
      if (conn.kind !== kind || targetOf(conn) !== target || ((kind === 'thread' || kind === 'cthread') && conn.parent !== parent)) continue;
      if (conn.account === account || conn.hidden || now - conn.validatedAt > freshMs) continue;
      if (mine.some(self => apart(self, conn))) continue;
      conn.res.write(frame);
      sent++;
    }
    return sent;
  }
}

// Perfil mínimo da conta para a sala: nome de exibição e preferência de presença.
export async function presenceProfile(db: Database, account: string) {
  const { rows: [row] } = await db.query<{ name: string; presence_hidden: boolean }>(
    'SELECT name, presence_hidden FROM account WHERE id = $1', [account]);
  return { name: row?.name ?? '', hidden: row?.presence_hidden ?? false };
}

// A conta pode avisar digitação nesta sala? Só leitura: sessão válida, escrita no workspace e sala existente com acesso.
// Thread: o canal e a mensagem-mãe (`parent`) precisam existir e a conta pode responder (papel diferente de convidado).
export async function canType(
  db: Database, workspace: string, account: string, token: string, kind: 'channel' | 'thread' | 'direct', target: string, parent = ''
) {
  const sql = kind === 'channel'
    ? `SELECT 1 FROM session s JOIN workspace_access a ON a.account_id = s.account_id AND a.workspace_id = $2
         JOIN channel c ON c.workspace_id = a.workspace_id AND c.id = $4
       WHERE s.account_id = $1 AND s.token_hash = $3 AND s.expires_at > clock_timestamp() AND a.role <> 'guest'`
    : kind === 'thread'
    ? `SELECT 1 FROM session s JOIN workspace_access a ON a.account_id = s.account_id AND a.workspace_id = $2
         JOIN channel c ON c.workspace_id = a.workspace_id AND c.id = $4
         JOIN message m ON m.channel_id = c.id AND m.id = $5::bigint
       WHERE s.account_id = $1 AND s.token_hash = $3 AND s.expires_at > clock_timestamp() AND a.role <> 'guest'`
    : `SELECT 1 FROM session s JOIN direct_access d ON d.account_id = s.account_id AND d.workspace_id = $2 AND d.id = $4
       WHERE s.account_id = $1 AND s.token_hash = $3 AND s.expires_at > clock_timestamp()`;
  const { rows } = await db.query(sql, [account, workspace, hashToken(token), target, ...(kind === 'thread' ? [parent] : [])]);
  return rows.length > 0;
}

// Sala de comunidade: sessão válida, membro ativo, sem silêncio, sala da própria comunidade. Nenhuma tabela de workspace.
export async function canTypeInCommunity(db: Database, account: string, token: string, community: string, room: string) {
  const { rows } = await db.query(`
    SELECT 1 FROM session s
    JOIN community_member m ON m.account_id = s.account_id AND m.community_id = $3 AND m.state = 'active'
      AND (m.muted_until IS NULL OR m.muted_until <= clock_timestamp())
    JOIN community_room r ON r.community_id = m.community_id AND r.id = $4
    WHERE s.account_id = $1 AND s.token_hash = $2 AND s.expires_at > clock_timestamp()`,
  [account, hashToken(token), community, room]);
  return rows.length > 0;
}

export async function setPresenceHidden(db: Database, account: string, token: string, hidden: boolean) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return false;
    const { rows: [before] } = await tx.query<{ hidden: boolean }>('SELECT presence_hidden AS hidden FROM account WHERE id=$1 FOR UPDATE', [account]);
    const saved = await tx.query(`UPDATE account SET presence_hidden=$3 WHERE id=$1 AND EXISTS (
      SELECT FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp())`, [account, tokenHash, hidden]);
    if (saved.affectedRows && before && before.hidden !== hidden) await recordConsent(tx, account, 'presence', !hidden, 'settings');
    return !!saved.affectedRows;
  }).catch(denyConflict(false));
}

// Fio de sala de comunidade: o mesmo que a sala, mais a mensagem-mãe na sala indicada.
export async function canTypeInThread(db: Database, account: string, token: string, community: string, room: string, message: string) {
  const { rows } = await db.query(`
    SELECT 1 FROM session s
    JOIN community_member m ON m.account_id = s.account_id AND m.community_id = $3 AND m.state = 'active'
      AND (m.muted_until IS NULL OR m.muted_until <= clock_timestamp())
    JOIN community_message msg ON msg.community_id = m.community_id AND msg.room_id = $4 AND msg.id = $5::bigint AND msg.removed_at IS NULL
    WHERE s.account_id = $1 AND s.token_hash = $2 AND s.expires_at > clock_timestamp()`,
  [account, hashToken(token), community, room, message]);
  return rows.length > 0;
}
