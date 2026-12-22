import { denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate } from './limits.ts';

// A4 · Avisos de limite. O Bridge pareado informa observações de cota, nunca prompts, respostas, saldos ou credenciais, e o canal não
// registra trabalhador nem autoriza execução. Medidores e avisos ficam no banco: sobrevivem a reinícios e saem por prazo (retention.ts).
export const noticeWindows = ['session', 'daily', 'weekly', 'monthly'] as const;
export type NoticeKind = 'restored' | 'estimated';
export type Notice = {
  id: string; seq: number; device: string; provider: string; model: string; kind: NoticeKind; window: string;
  resetAt: number | null; at: number; unread: boolean;
};
export type NoticePreferences = { restored: boolean; estimated: boolean };
export const maxNoticesPerAccount = 200;
const maxMetersPerDevice = 32;
const maxResetAhead = 40 * 86_400_000;

type Meter = { cycle: number; state: string; observed_at: Date; window_kind: string; reset_at: Date | null };
type Sample = { device: string; provider: string; model: string; cycle: number };

export function parseSignal(fields: URLSearchParams, now: number) {
  const provider = fields.get('provider') ?? '';
  const model = fields.get('model') ?? '';
  const state = fields.get('state') ?? '';
  const observedAt = Number(fields.get('observedAt'));
  const cycle = Number(fields.get('cycle'));
  const window = fields.get('window');
  const reset = fields.get('resetAt');
  const resetAt = reset === null ? null : Number(reset);
  // Campos a mais são recusados: nada além dos metadados previstos entra no servidor.
  if (fields.size !== 5 + Number(window !== null) + Number(reset !== null) || !/^[a-z][a-z0-9-]{0,31}$/.test(provider)
    || !/^[\w./:-]{1,100}$/.test(model) || (state !== 'limited' && state !== 'available') || !Number.isSafeInteger(cycle) || cycle < 1
    || !Number.isSafeInteger(observedAt) || observedAt > now || observedAt < now - 60000
    || (window !== null && !(noticeWindows as readonly string[]).includes(window))
    || (resetAt !== null && (state !== 'limited' || !Number.isSafeInteger(resetAt) || resetAt <= observedAt || resetAt > observedAt + maxResetAhead))) return;
  return { provider, model, state, observedAt, cycle, window: window ?? 'unknown', resetAt };
}

// Só com a trava 'limit.notice' da conta: a ordem de seq acompanha a ordem de commit, e o teto por conta não é disputado.
async function insertNotice(tx: Queryable, owner: string, sample: Sample, kind: NoticeKind, window: string, reset: Date | null) {
  const added = await tx.query(`
    INSERT INTO limit_notice (owner_id, device_id, provider, model, cycle, kind, window_kind, reset_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
    ON CONFLICT (device_id, provider, model, cycle, kind) DO NOTHING RETURNING id
  `, [owner, sample.device, sample.provider, sample.model, sample.cycle, kind, window, reset]);
  if (!added.rows.length) return false;
  await tx.query(`
    DELETE FROM limit_notice WHERE owner_id = $1 AND seq <= (
      SELECT seq FROM limit_notice WHERE owner_id = $1 ORDER BY seq DESC OFFSET $2::int LIMIT 1)
  `, [owner, maxNoticesPerAccount]);
  return true;
}

export class AgentNotices {
  private readonly db: Database;
  // Chamado depois do commit, só quando a preferência da conta pede alerta.
  private readonly alert: (owner: string, device: string) => void;
  constructor(db: Database, alert: (owner: string, device: string) => void = () => {}) {
    this.db = db;
    this.alert = alert;
  }

  async preferences(owner: string, db: Queryable = this.db): Promise<NoticePreferences> {
    const { rows: [row] } = await db.query<NoticePreferences>(
      'SELECT limit_restored AS restored, limit_estimated AS estimated FROM notification_pref WHERE account_id = $1', [owner]);
    return row ?? { restored: true, estimated: false };
  }

  async savePreferences(owner: string, tokenHash: string, values: NoticePreferences) {
    return this.db.transaction(async tx => {
      if (!await lockSession(tx, owner, tokenHash)) return false;
      await tx.query(`
        INSERT INTO notification_pref (account_id, limit_restored, limit_estimated) VALUES ($1, $2::boolean, $3::boolean)
        ON CONFLICT (account_id) DO UPDATE SET limit_restored = excluded.limit_restored, limit_estimated = excluded.limit_estimated
      `, [owner, values.restored, values.estimated]);
      return true;
    }).catch(denyConflict(false));
  }

  async report(device: string, fields: URLSearchParams, now = Date.now()) {
    const signal = parseSignal(fields, now);
    if (!signal) return false;
    const { provider, model, state, cycle } = signal;
    const result = await this.db.transaction(async tx => {
      const { rows: [found] } = await tx.query<{ owner: string }>(`
        SELECT w.owner_id AS owner FROM device d JOIN workspace w ON w.id = d.workspace_id WHERE d.id = $1 AND d.revoked_at IS NULL
      `, [device]);
      if (!found) return { accepted: false, owner: '' };
      await lockRate(tx, 'limit.notice', found.owner);
      // A revogação atualiza a linha do computador: esta trava espera por ela e o predicado é conferido de novo.
      const { rows: live } = await tx.query('SELECT id FROM device WHERE id = $1 AND revoked_at IS NULL FOR SHARE', [device]);
      if (!live.length) return { accepted: false, owner: '' };
      const { rows: [prior] } = await tx.query<Meter>(`
        SELECT cycle::int AS cycle, state, observed_at, window_kind, reset_at FROM limit_meter
        WHERE device_id = $1 AND provider = $2 AND model = $3 FOR UPDATE
      `, [device, provider, model]);
      const same = prior?.cycle === cycle;
      // Repetido, atrasado, ciclo antigo ou volta para "atingido" no ciclo já encerrado: recusado.
      if (prior && (signal.observedAt <= prior.observed_at.getTime() || cycle < prior.cycle
        || (same && prior.state === 'available' && state === 'limited'))) return { accepted: false, owner: '' };
      if (!prior) {
        const { rows: [{ total }] } = await tx.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM limit_meter WHERE device_id = $1', [device]);
        if (total >= maxMetersPerDevice) return { accepted: false, owner: '' };
      }
      const reset = signal.resetAt === null ? null : new Date(signal.resetAt);
      await tx.query(`
        INSERT INTO limit_meter (device_id, provider, model, cycle, state, window_kind, observed_at, reset_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz)
        ON CONFLICT (device_id, provider, model) DO UPDATE SET cycle = excluded.cycle, state = excluded.state,
          window_kind = excluded.window_kind, observed_at = excluded.observed_at, reset_at = excluded.reset_at
      `, [device, provider, model, cycle, state, signal.window, new Date(signal.observedAt), reset]);
      // Só a transição "atingido" para "disponível" do mesmo ciclo vira aviso. Um primeiro "disponível" nunca avisa.
      const added = same && prior.state === 'limited' && state === 'available'
        && await insertNotice(tx, found.owner, { device, provider, model, cycle }, 'restored',
          signal.window === 'unknown' ? prior.window_kind : signal.window, prior.reset_at);
      return { accepted: true, owner: added && (await this.preferences(found.owner, tx)).restored ? found.owner : '' };
    });
    if (result.owner) this.alert(result.owner, device);
    return result.accepted;
  }

  // Lembrete estimado (opcional, desligado por padrão): o horário informado pela ferramenta passou e não houve confirmação.
  // Não muda o medidor, então a confirmação posterior ainda gera o aviso "restored".
  async sweep(now = Date.now()) {
    const { rows } = await this.db.query<Sample & { owner: string; window: string; reset: Date }>(`
      SELECT w.owner_id AS owner, m.device_id AS device, m.provider, m.model, m.cycle::int AS cycle, m.window_kind AS window, m.reset_at AS reset
      FROM limit_meter m JOIN device d ON d.id = m.device_id AND d.revoked_at IS NULL
      JOIN workspace w ON w.id = d.workspace_id
      JOIN notification_pref p ON p.account_id = w.owner_id AND p.limit_estimated
      WHERE m.state = 'limited' AND m.reset_at <= $1::timestamptz AND m.reset_at > $1::timestamptz - interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM limit_notice n WHERE n.device_id = m.device_id AND n.provider = m.provider
          AND n.model = m.model AND n.cycle = m.cycle AND n.kind = 'estimated')
      ORDER BY m.reset_at LIMIT 50
    `, [new Date(now)]);
    let created = 0;
    for (const row of rows) {
      const added = await this.db.transaction(async tx => {
        await lockRate(tx, 'limit.notice', row.owner);
        const { rows: live } = await tx.query('SELECT id FROM device WHERE id = $1 AND revoked_at IS NULL FOR SHARE', [row.device]);
        if (!live.length) return false;
        const { rows: due } = await tx.query(`
          SELECT 1 FROM limit_meter WHERE device_id = $1 AND provider = $2 AND model = $3 AND cycle = $4 AND state = 'limited'
            AND reset_at <= $5::timestamptz FOR UPDATE
        `, [row.device, row.provider, row.model, row.cycle, new Date(now)]);
        return due.length > 0 && (await this.preferences(row.owner, tx)).estimated
          && insertNotice(tx, row.owner, row, 'estimated', row.window, row.reset);
      });
      if (added) { created++; this.alert(row.owner, row.device); }
    }
    return created;
  }

  // Computadores e modelos da conta cuja cota está atingida pela última observação (até 24 horas, ou até o reset informado).
  async limited(owner: string) {
    const { rows } = await this.db.query<{ device: string; provider: string; model: string }>(`
      SELECT m.device_id AS device, m.provider, m.model FROM limit_meter m
      JOIN device d ON d.id = m.device_id AND d.revoked_at IS NULL
      JOIN workspace w ON w.id = d.workspace_id AND w.owner_id = $1
      WHERE m.state = 'limited' AND (m.observed_at > clock_timestamp() - interval '24 hours' OR m.reset_at > clock_timestamp())
    `, [owner]);
    return new Set(rows.map(row => JSON.stringify([row.device, row.provider, row.model])));
  }

  // Avisos de computadores revogados não aparecem. O teto por conta já limita a lista.
  // `tokenHash`: sessão que lê; um aparelho ligado só vê os computadores aprovados (talkbyte_phone_sees).
  async list(owner: string, tokenHash = ''): Promise<Notice[]> {
    const { rows } = await this.db.query<Omit<Notice, 'at' | 'resetAt'> & { at: Date; reset: Date | null }>(`
      SELECT n.id, n.seq::float8 AS seq, d.name AS device, n.provider, n.model, n.kind, n.window_kind AS window,
        n.reset_at AS reset, n.created_at AS at, n.read_at IS NULL AS unread
      FROM limit_notice n JOIN device d ON d.id = n.device_id AND d.revoked_at IS NULL
      WHERE n.owner_id = $1 AND talkbyte_phone_sees((SELECT family FROM session WHERE token_hash = $3), n.device_id)
      ORDER BY n.seq DESC LIMIT $2::int
    `, [owner, maxNoticesPerAccount, tokenHash]);
    return rows.map(({ at, reset, ...row }) => ({ ...row, at: at.getTime(), resetAt: reset?.getTime() ?? null }));
  }

  async unread(owner: string, tokenHash = '') {
    const { rows: [row] } = await this.db.query<{ total: number }>(`
      SELECT count(*)::int AS total FROM limit_notice n JOIN device d ON d.id = n.device_id AND d.revoked_at IS NULL
      WHERE n.owner_id = $1 AND n.read_at IS NULL AND talkbyte_phone_sees((SELECT family FROM session WHERE token_hash = $2), n.device_id)
    `, [owner, tokenHash]);
    return row.total;
  }

  // Cursor de retomada do fluxo ao vivo: nunca pode passar do último aviso desta conta.
  async cursorValid(owner: string, cursor: number, tokenHash = '') {
    const { rows: [row] } = await this.db.query<{ last: number }>(`SELECT COALESCE(max(seq), 0)::float8 AS last FROM limit_notice
      WHERE owner_id = $1 AND talkbyte_phone_sees((SELECT family FROM session WHERE token_hash = $2), device_id)`, [owner, tokenHash]);
    return cursor <= row.last;
  }

  // `id` = um aviso, ou 'all' até o cursor exibido (um aviso que chegou depois continua não lido).
  async read(owner: string, tokenHash: string, id: string, upto = 0) {
    return this.db.transaction(async tx => {
      if (!await lockSession(tx, owner, tokenHash)) return false;
      const result = await tx.query(`
        UPDATE limit_notice n SET read_at = COALESCE(n.read_at, clock_timestamp()) FROM device d
        WHERE d.id = n.device_id AND d.revoked_at IS NULL AND n.owner_id = $1
          AND (n.id::text = $2 OR ($2 = 'all' AND n.seq <= $3::bigint))
          AND talkbyte_phone_sees((SELECT family FROM session WHERE token_hash = $4), n.device_id)
      `, [owner, id, upto, tokenHash]);
      return id === 'all' || Boolean(result.affectedRows);
    }).catch(denyConflict(false));
  }
}
