import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { hashToken } from './auth.ts';
import type { Database } from './database.ts';
import { accountPhotos } from './photos.ts';

// Ligação de voz (docs/LIGACAO.md). O áudio vai direto entre os navegadores (WebRTC em malha); aqui só ficam quem está em cada
// ligação e a troca de sinalização. Tudo em memória, como a presença: vale para UM processo e some no reinício (quem estava na
// ligação entra de novo sozinho). Nada é gravado e nenhum SDP, candidato ou IP vai para log ou trilha.
export const maxPeople = 6;
export const maxCalls = 200;
const maxWatchers = 16;
const tickMs = 1000;
const staleMs = 90_000;      // com o fluxo aberto (aba em segundo plano pode espaçar o sinal de vida a 1 por minuto)
const orphanMs = 30_000;     // sem fluxo aberto
const uncheckedMs = 15_000;  // falha fechada: sem revalidar no banco há este tempo, sai
const goneMs = 5 * 60_000;
const queueBytes = 512 * 1024;
const maxSdp = 20_000;
const maxCandidate = 1000;

export type CallKind = 'channel' | 'direct';
/** Contrato da foto de perfil (/avatars/<conta>?v=<versão>). Ausente ou nula: mostra a inicial. */
export type Photo = { v: string; animated: boolean };
export type IceServer = { urls: string[]; username?: string; credential?: string };
export type Gone = 'replaced' | 'revoked' | 'expired' | 'left' | 'unknown';
export type Person = { peer: string; account: string; name: string; muted: boolean; photo: Photo | null };

type Subject = { account: string; family: string; workspace: string; kind: CallKind | 'workspace'; target: string | null };
type Participant = Subject & {
  kind: CallKind; target: string; peer: string; name: string; muted: boolean; photo: Photo | null; seen: number; checked: number;
  res?: ServerResponse; queue: { seq: number; frame: string }[]; bytes: number; seq: number; hides: Set<string>;
};
type Call = { kind: CallKind; workspace: string; target: string; members: string[]; parts: Map<string, Participant>; declined: Set<string> };
type Watcher = Subject & { res: ServerResponse; last: string; checked: number; hides: Set<string>; beats: number };
type Allowed = { name: string; title: string; other: string | null };

const open = (res: ServerResponse) => !res.destroyed && !res.writableEnded;
const frameOf = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const keyOf = (kind: CallKind, target: string) => kind + ':' + target;

/** TALKBYTE_ICE_SERVERS: lista JSON com {urls, username?, credential?}. Só stun:, turn: e turns:. Inválido interrompe a partida. */
export function parseIceServers(text: string | undefined): IceServer[] {
  if (!text?.trim()) return [];
  const bad = () => new Error('TALKBYTE_ICE_SERVERS inválido: use uma lista JSON de {"urls": "stun:, turn: ou turns:…", "username"?, "credential"?}.');
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw bad(); }
  if (!Array.isArray(data) || data.length > 8) throw bad();
  return data.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw bad();
    const { urls, username, credential, ...rest } = item as Record<string, unknown>;
    const list: unknown[] = Array.isArray(urls) ? urls : [urls];
    if (Object.keys(rest).length || !list.length || list.length > 4 ||
        !list.every(url => typeof url === 'string' && url.length <= 300 && /^(stun|turns?):[\w.[\]:-]+(\?transport=(udp|tcp))?$/.test(url))) throw bad();
    for (const value of [username, credential]) if (value !== undefined && (typeof value !== 'string' || !value || value.length > 300)) throw bad();
    return { urls: list as string[], ...(username ? { username: username as string } : {}), ...(credential ? { credential: credential as string } : {}) };
  });
}

/** Só o que a ligação usa, reescrito campo a campo. Só áudio: SDP com vídeo ou canal de dados é recusado. */
export function cleanSignal(type: string, text: string): { description: { type: string; sdp: string } } | { candidate: Record<string, unknown> } | undefined {
  if (text.length > maxSdp + 4000) return;
  let data: Record<string, unknown>;
  try { data = JSON.parse(text); } catch { return; }
  if (!data || typeof data !== 'object') return;
  if (type === 'description') {
    const { type: kind, sdp } = data;
    if ((kind !== 'offer' && kind !== 'answer') || typeof sdp !== 'string' || sdp.length > maxSdp) return;
    const media = sdp.split('\n').filter(line => line.startsWith('m='));
    if (!media.length || !media.every(line => line.startsWith('m=audio '))) return;
    return { description: { type: kind, sdp } };
  }
  if (type === 'candidate') {
    const { candidate, sdpMid = null, sdpMLineIndex = null, usernameFragment = null } = data;
    if (typeof candidate !== 'string' || candidate.length > maxCandidate) return;
    if (sdpMid !== null && (typeof sdpMid !== 'string' || sdpMid.length > 32)) return;
    if (sdpMLineIndex !== null && (!Number.isInteger(sdpMLineIndex) || (sdpMLineIndex as number) < 0 || (sdpMLineIndex as number) > 16)) return;
    if (usernameFragment !== null && (typeof usernameFragment !== 'string' || usernameFragment.length > 256)) return;
    return { candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } };
  }
}

export class Calls {
  /** Fotos de perfil por conta; sem foto (ou removida), a pessoa aparece com a inicial. */
  photos: (accounts: string[]) => Promise<Map<string, Photo>> = accounts => accountPhotos(this.db, accounts);
  private readonly calls = new Map<string, Call>();
  private readonly people = new Map<string, Participant>();
  private readonly accounts = new Map<string, Participant>();
  private readonly watchers = new Set<Watcher>();
  private readonly gone = new Map<string, { account: string; reason: Gone; at: number }>();
  private timer: NodeJS.Timeout | undefined;
  private sweeping = false;
  private readonly db: Database;

  constructor(db: Database) { this.db = db; }

  // Sessão (pela família: o token gira durante uma ligação longa), membro ativo que pode escrever, política de 2FA, canal do próprio
  // workspace ou conversa direta de que participa e sem bloqueio. Não depende do workspace ativo da sessão: a pessoa segue usando o app.
  private async allowed(subjects: Subject[]) {
    const out = new Map<Subject, Allowed>();
    for (let index = 0; index < subjects.length; index += 500) {
      const part = subjects.slice(index, index + 500);
      const { rows } = await this.db.query<Allowed & { n: number }>(`
        SELECT t.n::int AS n, me.name, COALESCE(c.name, peer.name, '') AS title, d.peer_id::text AS other
        FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::uuid[], $5::uuid[]) WITH ORDINALITY AS t(account, workspace, kind, target, family, n)
        JOIN account me ON me.id = t.account
        JOIN workspace_access a ON a.account_id = t.account AND a.workspace_id = t.workspace AND a.role <> 'guest'
        LEFT JOIN workspace_policy p ON p.workspace_id = a.workspace_id
        LEFT JOIN channel c ON t.kind = 'channel' AND c.id = t.target AND c.workspace_id = t.workspace
        LEFT JOIN direct_access d ON t.kind = 'direct' AND d.id = t.target AND d.workspace_id = t.workspace AND d.account_id = t.account
        LEFT JOIN account peer ON peer.id = d.peer_id
        WHERE EXISTS (SELECT 1 FROM session s WHERE s.account_id = t.account AND s.family = t.family AND s.expires_at > clock_timestamp())
          AND (a.role = 'owner' OR NOT COALESCE(p.require_two_factor, false)
            OR EXISTS (SELECT 1 FROM account_totp o WHERE o.account_id = t.account AND o.enabled_at IS NOT NULL))
          AND (t.kind = 'workspace' OR c.id IS NOT NULL OR (d.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_block b
            WHERE (b.blocker_id = t.account AND b.blocked_id = d.peer_id) OR (b.blocker_id = d.peer_id AND b.blocked_id = t.account))))`,
      [part.map(item => item.account), part.map(item => item.workspace), part.map(item => item.kind), part.map(item => item.target),
        part.map(item => item.family)]);
      for (const { n, ...row } of rows) out.set(part[n - 1], row);
    }
    return out;
  }

  private async blocks(accounts: string[]) {
    const out = new Map<string, Set<string>>(accounts.map(account => [account, new Set()]));
    if (!accounts.length) return out;
    const { rows } = await this.db.query<{ blocker_id: string; blocked_id: string }>(
      'SELECT blocker_id::text, blocked_id::text FROM account_block WHERE blocker_id = ANY($1::uuid[]) OR blocked_id = ANY($1::uuid[])', [accounts]);
    for (const row of rows) {
      out.get(row.blocker_id)?.add(row.blocked_id);
      out.get(row.blocked_id)?.add(row.blocker_id);
    }
    return out;
  }

  private async family(account: string, token: string) {
    const { rows: [row] } = await this.db.query<{ family: string }>(
      'SELECT family::text FROM session WHERE token_hash = $1 AND account_id = $2 AND expires_at > clock_timestamp()', [hashToken(token), account]);
    return row?.family;
  }

  // Autorização de uma operação sobre a própria participação (e, na sinalização, também sobre o destino).
  private async own(account: string, token: string, peer: string, to?: string) {
    const self = this.people.get(peer);
    if (!self || self.account !== account) return;
    const family = await this.family(account, token);
    if (!family) return;
    const target = to === undefined ? undefined : this.people.get(to);
    if (to !== undefined && (!target || target === self || keyOf(target.kind, target.target) !== keyOf(self.kind, self.target))) return;
    const probe: Subject = { ...self, family };
    const found = await this.allowed(target ? [probe, target] : [probe]);
    if (!found.has(probe) || (target && (!found.has(target) || (await this.blocks([account])).get(account)!.has(target.account)))) return;
    // Pode ter saído enquanto o banco respondia.
    if (this.people.get(peer) !== self || (target && this.people.get(target.peer) !== target)) return;
    return { self, target };
  }

  async describe(account: string, token: string, workspace: string, kind: CallKind, target: string) {
    const family = await this.family(account, token);
    if (!family) return;
    const subject: Subject = { account, family, workspace, kind, target };
    return (await this.allowed([subject])).get(subject);
  }

  private view(person: Participant): Person {
    const { peer, account, name, muted, photo } = person;
    return { peer, account, name, muted, photo };
  }

  private others(person: Participant) {
    const call = this.calls.get(keyOf(person.kind, person.target));
    return call ? [...call.parts.values()].filter(item => item !== person && !person.hides.has(item.account)) : [];
  }

  async join(account: string, token: string, workspace: string, kind: CallKind, target: string) {
    const family = await this.family(account, token);
    if (!family) return 'denied' as const;
    const subject: Subject = { account, family, workspace, kind, target };
    const found = (await this.allowed([subject])).get(subject);
    if (!found) return 'denied' as const;
    const hides = (await this.blocks([account])).get(account)!;
    const photo = (await this.photos([account])).get(account) ?? null;
    // Daqui em diante não há espera: a lotação e "uma ligação por conta" valem mesmo com pedidos ao mesmo tempo.
    const key = keyOf(kind, target);
    let call = this.calls.get(key);
    const previous = this.accounts.get(account);
    if (call && [...call.parts.values()].filter(item => item.account !== account).length >= maxPeople) return 'full' as const;
    if (!call && this.calls.size >= maxCalls) return 'busy' as const;
    if (previous) this.remove(previous, 'replaced');
    call = this.calls.get(key);
    if (!call) this.calls.set(key, call = { kind, workspace, target, members: found.other ? [account, found.other] : [], parts: new Map(), declined: new Set() });
    const now = Date.now();
    const person: Participant = { account, family, workspace, kind, target, peer: randomBytes(16).toString('base64url'), name: found.name,
      muted: false, photo, seen: now, checked: now, queue: [], bytes: 0, seq: 0, hides };
    call.parts.set(person.peer, person);
    call.declined.delete(account);
    this.people.set(person.peer, person);
    this.accounts.set(account, person);
    for (const other of this.others(person)) {
      other.hides.delete(account);
      this.push(other, 'joined', this.view(person));
    }
    this.publish();
    this.run();
    return { peer: person.peer, self: this.view(person), title: found.title, participants: this.others(person).map(item => this.view(item)) };
  }

  async signal(account: string, token: string, peer: string, to: string, type: string, text: string) {
    const found = await this.own(account, token, peer, to);
    if (!found) return 'denied' as const;
    const signal = cleanSignal(type, text);
    if (!signal) return 'invalid' as const;
    this.push(found.target!, 'signal', { from: peer, ...signal });
    return 'ok' as const;
  }

  async mute(account: string, token: string, peer: string, muted: boolean) {
    const found = await this.own(account, token, peer);
    if (!found) return false;
    if (found.self.muted !== muted) {
      found.self.muted = muted;
      for (const other of this.others(found.self)) this.push(other, 'state', { peer, muted });
    }
    return true;
  }

  async alive(account: string, token: string, peer: string): Promise<'ok' | Gone> {
    const person = this.people.get(peer);
    if (!person) {
      const gone = this.gone.get(peer);
      return gone && gone.account === account ? gone.reason : 'unknown';
    }
    const found = await this.own(account, token, peer);
    if (!found) {
      if (person.account === account && this.people.get(peer) === person) this.remove(person, 'revoked');
      return person.account === account ? 'revoked' : 'unknown';
    }
    found.self.seen = Date.now();
    return 'ok';
  }

  leave(account: string, peer: string) {
    const person = this.people.get(peer);
    if (!person || person.account !== account) return false;
    this.remove(person, 'left');
    return true;
  }

  async decline(account: string, token: string, workspace: string, conversation: string) {
    if (!await this.describe(account, token, workspace, 'direct', conversation)) return false;
    const call = this.calls.get(keyOf('direct', conversation));
    if (!call) return true;
    call.declined.add(account);
    const name = (await this.db.query<{ name: string }>('SELECT name FROM account WHERE id = $1', [account])).rows[0]?.name ?? '';
    for (const person of call.parts.values()) if (person.account !== account) this.push(person, 'declined', { name });
    this.publish();
    return true;
  }

  // Fluxo de quem está na ligação: a lista atual (cobre o que se perdeu) e os eventos depois do cursor.
  async attach(res: ServerResponse, account: string, token: string, peer: string, cursor: number) {
    const found = await this.own(account, token, peer);
    if (!found || !open(res)) return false;
    const person = found.self;
    person.res?.end();
    person.res = res;
    person.seen = Date.now();
    res.once('close', () => { if (person.res === res) { person.res = undefined; person.seen = Date.now(); } });
    this.begin(res);
    res.write(frameOf('roster', { participants: this.others(person).map(item => this.view(item)) }));
    // O que já chegou sai da fila.
    while (person.queue.length && person.queue[0].seq <= cursor) person.bytes -= person.queue.shift()!.frame.length;
    for (const item of person.queue) res.write(item.frame);
    return true;
  }

  // Fluxo das telas de conversa: quem está na ligação desta sala e as chamadas diretas tocando para a conta.
  async watch(res: ServerResponse, account: string, token: string, workspace: string, kind: CallKind | 'workspace', target: string | null) {
    const family = await this.family(account, token);
    if (!family) return false;
    const watcher: Watcher = { account, family, workspace, kind, target, res, last: '', checked: Date.now(), hides: new Set(), beats: 0 };
    if (!(await this.allowed([watcher])).has(watcher)) return false;
    watcher.hides = (await this.blocks([account])).get(account)!;
    if ([...this.watchers].filter(item => item.account === account).length >= maxWatchers || !open(res)) return false;
    this.watchers.add(watcher);
    res.once('close', () => this.watchers.delete(watcher));
    this.begin(res);
    this.tell(watcher);
    this.run();
    return true;
  }

  private begin(res: ServerResponse) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1000\n\n');
  }

  private push(person: Participant, event: string, data: unknown) {
    const seq = ++person.seq;
    const frame = `id: ${seq}\n` + frameOf(event, data);
    person.queue.push({ seq, frame });
    person.bytes += frame.length;
    while (person.queue.length > 1 && person.bytes > queueBytes) person.bytes -= person.queue.shift()!.frame.length;
    if (person.res && open(person.res) && !person.res.write(frame)) person.res.end();
  }

  private remove(person: Participant, reason: Gone) {
    const key = keyOf(person.kind, person.target);
    const call = this.calls.get(key);
    this.people.delete(person.peer);
    if (this.accounts.get(person.account) === person) this.accounts.delete(person.account);
    this.gone.set(person.peer, { account: person.account, reason, at: Date.now() });
    if (call?.parts.delete(person.peer)) {
      for (const other of call.parts.values()) if (!other.hides.has(person.account)) this.push(other, 'left', { peer: person.peer });
      if (!call.parts.size) this.calls.delete(key);
    }
    this.push(person, 'bye', { reason });
    person.res?.end();
    this.publish();
  }

  private tell(watcher: Watcher) {
    let room = null;
    if (watcher.kind !== 'workspace') {
      const call = this.calls.get(keyOf(watcher.kind, watcher.target!));
      const list = call ? [...call.parts.values()].filter(item => !watcher.hides.has(item.account)) : [];
      room = { count: list.length, mine: list.some(item => item.account === watcher.account), people: list.map(item => item.name) };
    }
    const ringing = [];
    for (const call of this.calls.values()) {
      if (!call.members.includes(watcher.account) || call.declined.has(watcher.account) || watcher.hides.size && call.members.some(id => watcher.hides.has(id))) continue;
      const list = [...call.parts.values()];
      if (list.some(item => item.account === watcher.account) || !list.length) continue;
      ringing.push({ workspace: call.workspace, conversation: call.target, from: list[0].name });
    }
    const data = JSON.stringify({ room, ringing });
    if (data !== watcher.last && open(watcher.res)) {
      watcher.last = data;
      watcher.res.write(`event: state\ndata: ${data}\n\n`);
    }
  }

  private publish() { for (const watcher of this.watchers) this.tell(watcher); }

  private run() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sweep().catch(() => console.error('Falha ao revalidar as ligações.')), tickMs);
    this.timer.unref();
  }

  // A cada segundo: quem perdeu o acesso (remoção, sessão revogada, exclusão, papel rebaixado, bloqueio) ou parou de dar sinal sai.
  async sweep(now = Date.now()) {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const [peer, item] of this.gone) if (now - item.at > goneMs) this.gone.delete(peer);
      for (const person of [...this.people.values()]) {
        if (now - person.seen > (person.res ? staleMs : orphanMs)) this.remove(person, 'expired');
        else if (now - person.checked > uncheckedMs) this.remove(person, 'revoked');
      }
      for (const watcher of this.watchers) if (now - watcher.checked > uncheckedMs) watcher.res.end();
      const people = [...this.people.values()], watchers = [...this.watchers];
      if (!people.length && !watchers.length) {
        clearInterval(this.timer);
        this.timer = undefined;
        return;
      }
      const found = await this.allowed([...people, ...watchers]);
      const blocks = await this.blocks([...new Set([...people, ...watchers].map(item => item.account))]);
      for (const person of people) {
        if (this.people.get(person.peer) !== person) continue;
        if (!found.has(person)) { this.remove(person, 'revoked'); continue; }
        person.checked = now;
        // Bloqueio criado ou desfeito no meio de uma ligação de canal: o par deixa de (ou volta a) se conectar.
        const next = blocks.get(person.account)!;
        const call = this.calls.get(keyOf(person.kind, person.target))!;
        for (const other of call.parts.values()) {
          if (other === person || next.has(other.account) === person.hides.has(other.account)) continue;
          if (next.has(other.account)) this.push(person, 'left', { peer: other.peer });
          else this.push(person, 'joined', this.view(other));
        }
        person.hides = next;
        if (person.res && open(person.res)) person.res.write(': heartbeat\n\n');
      }
      for (const watcher of watchers) {
        if (!found.has(watcher)) { this.watchers.delete(watcher); watcher.res.end(); continue; }
        watcher.checked = now;
        watcher.hides = blocks.get(watcher.account)!;
        this.tell(watcher);
        if (++watcher.beats % 10 === 0 && open(watcher.res)) watcher.res.write(': heartbeat\n\n');
      }
    } finally {
      this.sweeping = false;
    }
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const person of this.people.values()) person.res?.end();
    for (const watcher of this.watchers) watcher.res.end();
    this.calls.clear();
    this.people.clear();
    this.accounts.clear();
    this.watchers.clear();
  }
}

const instances = new WeakMap<Database, Calls>();
export function callsFor(db: Database) {
  let calls = instances.get(db);
  if (!calls) instances.set(db, calls = new Calls(db));
  return calls;
}
