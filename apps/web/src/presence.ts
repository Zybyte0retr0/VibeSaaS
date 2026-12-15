import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database } from './database.ts';

// Presença e digitação efêmeras. Nada é gravado: o estado vive nas conexões SSE já abertas (LiveHub) e some com elas.
// "Online" = conta com uma sala de canal ou conversa direta aberta no workspace. Sem consulta nova por conexão:
// a difusão é agrupada (um envio por workspace a cada 750 ms no máximo) e o aviso de digitação vai direto às conexões da sala.
export type PresenceConn = {
  res: ServerResponse; kind: string; workspace: string; target: string;
  account?: string; name?: string; hidden?: boolean; validatedAt: number;
};

const debounceMs = 750;
const typingGapMs = 2000; // uma digitação aceita por conta a cada 2 s; o excedente é descartado em silêncio
const freshMs = 5000; // só recebe aviso de digitação quem foi revalidado há menos de 5 s
const maxNames = 12;
const tracked = new Set(['channel', 'direct']);
const open = (res: ServerResponse) => !res.destroyed && !res.writableEnded;

export class Presence {
  private readonly pending = new Set<string>();
  private readonly lastTyping = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private readonly conns: () => Iterable<PresenceConn>;

  constructor(conns: () => Iterable<PresenceConn>) { this.conns = conns; }

  // Conexões de sala (canal e conversa direta) com conta identificada.
  private rooms(workspace: string) {
    const out: PresenceConn[] = [];
    for (const conn of this.conns()) {
      if (conn.workspace === workspace && conn.account && tracked.has(conn.kind) && open(conn.res)) out.push(conn);
    }
    return out;
  }

  changed(workspace: string) {
    this.pending.add(workspace);
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, debounceMs);
    this.timer.unref();
  }

  flush() {
    const list = [...this.pending];
    this.pending.clear();
    for (const workspace of list) this.broadcast(workspace);
  }

  private frame(conns: PresenceConn[]) {
    const names = new Map<string, string>();
    for (const conn of conns) if (!conn.hidden && !names.has(conn.account!)) names.set(conn.account!, conn.name ?? '');
    const sorted = [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    return `event: presence\ndata: ${JSON.stringify({ count: sorted.length, names: sorted.slice(0, maxNames) })}\n\n`;
  }

  broadcast(workspace: string) {
    const conns = this.rooms(workspace);
    if (!conns.length) return;
    const frame = this.frame(conns);
    for (const conn of conns) if (!conn.hidden) conn.res.write(frame);
  }

  // Quem acabou de conectar recebe o retrato atual (sem esperar a difusão); os outros recebem na difusão agrupada.
  joined(conn: PresenceConn) {
    if (!conn.account || !tracked.has(conn.kind)) return;
    if (!conn.hidden) conn.res.write(this.frame(this.rooms(conn.workspace)));
    this.changed(conn.workspace);
  }

  left(conn: PresenceConn) {
    if (conn.account && tracked.has(conn.kind)) this.changed(conn.workspace);
  }

  setHidden(account: string, hidden: boolean) {
    const workspaces = new Set<string>();
    for (const conn of this.conns()) {
      if (conn.account !== account || !tracked.has(conn.kind)) continue;
      conn.hidden = hidden;
      workspaces.add(conn.workspace);
      if (hidden && open(conn.res)) conn.res.write('event: presence\ndata: {"count":0,"names":[],"hidden":true}\n\n');
    }
    for (const workspace of workspaces) this.changed(workspace);
  }

  // Avisa a sala de que a conta está digitando. Devolve quantas conexões receberam. O chamador já autorizou a conta.
  typing(workspace: string, kind: string, target: string, account: string, now = Date.now()) {
    const last = this.lastTyping.get(account);
    if (last !== undefined && now - last < typingGapMs) return 0;
    if (this.lastTyping.size > 2000) for (const [key, at] of this.lastTyping) if (now - at > typingGapMs) this.lastTyping.delete(key);
    this.lastTyping.set(account, now);
    const mine = this.rooms(workspace).filter(conn => conn.account === account);
    if (!mine.length || mine.some(conn => conn.hidden)) return 0;
    const name = mine[0].name ?? '';
    const frame = `event: typing\ndata: ${JSON.stringify({ name })}\n\n`;
    let sent = 0;
    for (const conn of this.rooms(workspace)) {
      if (conn.kind !== kind || conn.target !== target || conn.account === account || conn.hidden) continue;
      if (now - conn.validatedAt > freshMs) continue;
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
export async function canType(
  db: Database, workspace: string, account: string, token: string, kind: 'channel' | 'direct', target: string
) {
  const sql = kind === 'channel'
    ? `SELECT 1 FROM session s JOIN workspace_access a ON a.account_id = s.account_id AND a.workspace_id = $2
         JOIN channel c ON c.workspace_id = a.workspace_id AND c.id = $4
       WHERE s.account_id = $1 AND s.token_hash = $3 AND s.expires_at > clock_timestamp() AND a.role <> 'guest'`
    : `SELECT 1 FROM session s JOIN direct_access d ON d.account_id = s.account_id AND d.workspace_id = $2 AND d.id = $4
       WHERE s.account_id = $1 AND s.token_hash = $3 AND s.expires_at > clock_timestamp()`;
  const { rows } = await db.query(sql, [account, workspace, hashToken(token), target]);
  return rows.length > 0;
}

export async function setPresenceHidden(db: Database, account: string, token: string, hidden: boolean) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return false;
    await tx.query('SELECT id FROM account WHERE id=$1 FOR UPDATE', [account]);
    const saved = await tx.query(`UPDATE account SET presence_hidden=$3 WHERE id=$1 AND EXISTS (
      SELECT FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp())`, [account, tokenHash, hidden]);
    return !!saved.affectedRows;
  }).catch(denyConflict(false));
}
