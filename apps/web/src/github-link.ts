import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { lockSession } from './access-lock.ts';
import type { Database } from './database.ts';

// Ligação com o GitHub por OAuth Device Flow (só client_id, sem segredo) e escopo mínimo read:user.
// Rede: esta é a única saída externa do servidor além do cliente opcional do Feed. Lista fechada de hosts:
//   github.com      só /login/device/code e /login/oauth/access_token (fluxo de dispositivo)
//   api.github.com  /user, /graphql, /search/issues e /users/LOGIN/events/public
// HTTPS, sem redirecionamento, 5 s de limite, corpo de até 512 KiB, cache de 10 min por conta e respeito ao rate limit.
// O token nunca é registrado em log e só existe em claro na memória, durante a chamada.

export class GithubError extends Error {}

export type GithubOptions = {
  clientId?: string;
  keyFile?: string;
  // Somente testes: servidor falso local. Em produção os valores são fixos.
  apiBase?: string;
  oauthBase?: string;
  timeoutMs?: number;
  maxBytes?: number;
  cacheMs?: number;
  intervalScale?: number;
};

export type Flow = {
  state: 'pending' | 'done' | 'denied' | 'expired' | 'taken' | 'error';
  userCode: string;
  expiresAt: number;
  login?: string;
};
type InternalFlow = Flow & { deviceCode: string; interval: number; failures: number; tokenHash: string; timer?: NodeJS.Timeout; finishedAt?: number };

export type GithubPanel = {
  login: string;
  name: string;
  from: Date;
  contributions: { total: number; commits: number; pullRequests: number; issues: number; reviews: number } | null;
  pulls: { title: string; url: string | null; repo: string; number: number; updated: Date }[] | null;
  commits: { sha: string; message: string; repo: string; at: Date }[] | null;
  note: string;
};

const login = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const repoName = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/;
export const deviceUrl = 'https://github.com/login/device';

async function loadKey(file: string): Promise<Buffer> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const key = Buffer.from((await readFile(file, 'utf8')).trim(), 'base64');
      if (key.length !== 32) throw new GithubError('Arquivo de chave inválido.');
      await chmod(file, 0o600).catch(() => undefined);
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const key = randomBytes(32);
    try {
      await writeFile(file, key.toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new GithubError('Chave indisponível.');
}

export class GithubService {
  readonly enabled: boolean;
  private readonly clientId: string;
  private readonly keyFile: string | undefined;
  private readonly api: URL;
  private readonly oauth: URL;
  private readonly secureOnly: boolean;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly cacheMs: number;
  private readonly scale: number;
  private key: Promise<Buffer> | undefined;
  private flows = new Map<string, InternalFlow>();
  private cache = new Map<string, { at: number; panel: GithubPanel }>();
  private blocked = new Map<string, number>();

  constructor(options: GithubOptions = {}) {
    this.clientId = /^[A-Za-z0-9._-]{8,64}$/.test(options.clientId ?? '') ? options.clientId! : '';
    this.keyFile = options.keyFile;
    this.enabled = Boolean(this.clientId && this.keyFile);
    this.secureOnly = options.apiBase === undefined && options.oauthBase === undefined;
    this.api = new URL(options.apiBase ?? 'https://api.github.com');
    this.oauth = new URL(options.oauthBase ?? 'https://github.com');
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.maxBytes = options.maxBytes ?? 512 * 1024;
    this.cacheMs = options.cacheMs ?? 10 * 60_000;
    this.scale = options.intervalScale ?? 1;
  }

  private encryptionKey() {
    if (!this.keyFile) throw new GithubError('Chave indisponível.');
    return this.key ??= loadKey(this.keyFile).catch(error => { this.key = undefined; throw error; });
  }

  // AES-256-GCM. A conta entra como dado autenticado: o texto cifrado de uma conta não abre em outra.
  async encrypt(account: string, token: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', await this.encryptionKey(), iv);
    cipher.setAAD(Buffer.from(account));
    const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
  }

  async decrypt(account: string, text: string) {
    const [version, iv, tag, body] = text.split('.');
    if (version !== 'v1' || !iv || !tag || !body) throw new GithubError('Token ilegível.');
    const decipher = createDecipheriv('aes-256-gcm', await this.encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(account));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  }

  // Única porta de saída. Host da lista fechada, HTTPS, sem redirecionamento, tempo e tamanho limitados.
  private async call(url: URL, init: { method: string; headers?: Record<string, string>; body?: string }) {
    const allowed = [this.api.origin, this.oauth.origin];
    if (!allowed.includes(url.origin) || (this.secureOnly && url.protocol !== 'https:') || url.username || url.password) {
      throw new GithubError('Destino fora da lista permitida.');
    }
    const response = await fetch(url, {
      method: init.method, body: init.body, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TalkByte', 'X-GitHub-Api-Version': '2022-11-28', ...init.headers }
    });
    const length = response.headers.get('content-length');
    if (length && (!/^\d+$/.test(length) || Number(length) > this.maxBytes)) {
      await response.body?.cancel();
      throw new GithubError('Resposta grande demais.');
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > this.maxBytes) { await reader.cancel(); throw new GithubError('Resposta grande demais.'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
    }
    let json: unknown;
    try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new GithubError('Resposta inválida.'); }
    return { status: response.status, headers: response.headers, json: json as Record<string, unknown> };
  }

  private get(path: string, token: string) {
    return this.call(new URL(path, this.api), { method: 'GET', headers: { Authorization: `Bearer ${token}` } });
  }

  // Fluxo de dispositivo ---------------------------------------------------------------------------------------

  flowOf(account: string): Flow | undefined {
    const flow = this.flows.get(account);
    if (!flow) return;
    if (flow.state === 'pending' && Date.now() > flow.expiresAt) this.finish(flow, 'expired');
    return { state: flow.state, userCode: flow.userCode, expiresAt: flow.expiresAt, login: flow.login };
  }

  cancel(account: string) {
    const flow = this.flows.get(account);
    if (flow) clearTimeout(flow.timer);
    this.flows.delete(account);
  }

  private finish(flow: InternalFlow, state: Flow['state']) {
    clearTimeout(flow.timer);
    flow.state = state;
    flow.finishedAt = Date.now();
    flow.deviceCode = '';
  }

  async start(db: Database, account: string, tokenHash: string) {
    if (!this.enabled) throw new GithubError('GitHub desligado.');
    this.cancel(account);
    for (const [owner, flow] of this.flows) if (flow.finishedAt && Date.now() - flow.finishedAt > 10 * 60_000) this.flows.delete(owner);
    if (this.flows.size >= 100) throw new GithubError('Muitos vínculos em andamento.');
    const response = await this.call(new URL('/login/device/code', this.oauth), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, scope: 'read:user' }).toString()
    });
    const { device_code: deviceCode, user_code: userCode, expires_in: expires, interval } = response.json;
    if (response.status !== 200 || typeof deviceCode !== 'string' || typeof userCode !== 'string' || !/^[A-Z0-9-]{4,16}$/.test(userCode) ||
        !Number.isInteger(expires) || !Number.isInteger(interval) || deviceCode.length > 200) {
      throw new GithubError('O GitHub recusou o pedido de código.');
    }
    const flow: InternalFlow = {
      state: 'pending', userCode, deviceCode, interval: Math.min(Math.max(interval as number, 1), 60), failures: 0, tokenHash,
      expiresAt: Date.now() + Math.min(expires as number, 900) * 1000
    };
    this.flows.set(account, flow);
    this.schedule(db, account, flow);
    return this.flowOf(account)!;
  }

  private schedule(db: Database, account: string, flow: InternalFlow) {
    flow.timer = setTimeout(() => { void this.poll(db, account, flow); }, flow.interval * 1000 * this.scale);
    flow.timer.unref();
  }

  // Respeita interval, slow_down (+5 s ou o valor devolvido), expiração e recusa. Falhas de rede repetem poucas vezes.
  private async poll(db: Database, account: string, flow: InternalFlow) {
    if (flow.state !== 'pending' || this.flows.get(account) !== flow) return;
    if (Date.now() > flow.expiresAt) return this.finish(flow, 'expired');
    let result;
    try {
      result = await this.call(new URL('/login/oauth/access_token', this.oauth), {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: this.clientId, device_code: flow.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).toString()
      });
    } catch {
      if (++flow.failures >= 5) this.finish(flow, 'error'); else this.schedule(db, account, flow);
      return;
    }
    const { access_token: token, error, interval } = result.json;
    if (typeof token === 'string' && token) return this.store(db, account, flow, token);
    if (error === 'authorization_pending') return this.schedule(db, account, flow);
    if (error === 'slow_down') {
      flow.interval = Math.min(Number.isInteger(interval) && (interval as number) > flow.interval ? interval as number : flow.interval + 5, 120);
      return this.schedule(db, account, flow);
    }
    this.finish(flow, error === 'expired_token' ? 'expired' : error === 'access_denied' ? 'denied' : 'error');
  }

  private async store(db: Database, account: string, flow: InternalFlow, token: string) {
    try {
      const user = await this.get('/user', token);
      const handle = user.json.login;
      const id = user.json.id;
      if (user.status !== 200 || typeof handle !== 'string' || !login.test(handle) || !Number.isSafeInteger(id)) {
        return this.finish(flow, 'error');
      }
      const cipher = await this.encrypt(account, token);
      // A sessão que iniciou o vínculo precisa continuar válida; senão o token é descartado.
      const stored = await db.transaction(async tx => {
        if (!await lockSession(tx, account, flow.tokenHash)) return false;
        await tx.query(`INSERT INTO github_link (account_id, github_login, github_id, token_cipher) VALUES ($1,$2,$3,$4)
          ON CONFLICT (account_id) DO UPDATE SET github_login=EXCLUDED.github_login, github_id=EXCLUDED.github_id,
            token_cipher=EXCLUDED.token_cipher, created_at=now()`, [account, handle, String(id), cipher]);
        await tx.query("INSERT INTO github_link_event (account_id, action) VALUES ($1, 'link')", [account]);
        return true;
      });
      this.cache.delete(account);
      if (stored) { flow.login = handle; this.finish(flow, 'done'); } else this.finish(flow, 'error');
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      this.finish(flow, code === '23505' ? 'taken' : 'error');
    }
  }

  // Ligação ------------------------------------------------------------------------------------------------------

  async linked(db: Database, account: string) {
    const { rows: [row] } = await db.query<{ github_login: string }>('SELECT github_login FROM github_link WHERE account_id=$1', [account]);
    return row ? { login: row.github_login } : undefined;
  }

  // Apaga a linha e a memória. O GitHub só revoga o token com o segredo do aplicativo (que não existe aqui):
  // a pessoa remove a autorização em github.com/settings/applications.
  async unlink(db: Database, account: string, tokenHash: string) {
    this.cancel(account);
    this.cache.delete(account);
    this.blocked.delete(account);
    return db.transaction(async tx => {
      if (!await lockSession(tx, account, tokenHash)) return false;
      const result = await tx.query('DELETE FROM github_link WHERE account_id=$1', [account]);
      if (result.affectedRows) {
        await tx.query("INSERT INTO github_link_event (account_id, action) VALUES ($1, 'unlink')", [account]);
        await tx.query("UPDATE account SET home_page='dashboard' WHERE id=$1 AND home_page='github'", [account]);
      }
      return true;
    });
  }

  // Painel -------------------------------------------------------------------------------------------------------

  async panel(db: Database, account: string): Promise<GithubPanel | 'revoked' | 'unavailable' | undefined> {
    const { rows: [row] } = await db.query<{ github_login: string; token_cipher: string }>(
      'SELECT github_login, token_cipher FROM github_link WHERE account_id=$1', [account]);
    if (!row) return;
    const cached = this.cache.get(account);
    if (cached && Date.now() - cached.at < this.cacheMs) return cached.panel;
    const until = this.blocked.get(account) ?? 0;
    if (until > Date.now()) return cached ? { ...cached.panel, note: 'Limite de requisições do GitHub atingido. Mostrando os dados guardados.' } : 'unavailable';
    let token: string;
    try { token = await this.decrypt(account, row.token_cipher); } catch { return 'revoked'; }
    const handle = row.github_login;
    const from = new Date(Date.now() - 7 * 86_400_000);
    const guard = async <T>(work: () => Promise<T>): Promise<T | null> => {
      try { return await work(); } catch (error) {
        if (error instanceof RevokedToken) throw error;
        return null;
      }
    };
    const watch = (result: Awaited<ReturnType<GithubService['call']>>) => {
      const remaining = result.headers.get('x-ratelimit-remaining');
      const reset = Number(result.headers.get('x-ratelimit-reset'));
      if (result.status === 401) throw new RevokedToken();
      if ((remaining === '0' || result.status === 403 || result.status === 429) && Number.isFinite(reset) && reset > 0) {
        this.blocked.set(account, Math.min(reset * 1000, Date.now() + 3_600_000));
      } else if (result.status === 429) this.blocked.set(account, Date.now() + 60_000);
      return result;
    };
    try {
      const [user, contributions, pulls, events] = await Promise.all([
        guard(async () => watch(await this.get('/user', token))),
        guard(async () => watch(await this.call(new URL('/graphql', this.api), {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: `query($login:String!,$from:DateTime!,$to:DateTime!){user(login:$login){contributionsCollection(from:$from,to:$to){
            totalCommitContributions totalPullRequestContributions totalIssueContributions totalPullRequestReviewContributions
            contributionCalendar{totalContributions}}}}`, variables: { login: handle, from: from.toISOString(), to: new Date().toISOString() } })
        }))),
        guard(async () => watch(await this.get(`/search/issues?q=${encodeURIComponent(`is:pr is:open author:${handle}`)}&sort=updated&per_page=10`, token))),
        guard(async () => watch(await this.get(`/users/${handle}/events/public?per_page=30`, token)))
      ]);
      const name = user?.status === 200 && typeof user.json.name === 'string' ? user.json.name.slice(0, 100) : '';
      const panel: GithubPanel = {
        login: handle, name, from,
        contributions: contributions && contributions.status === 200 ? readContributions(contributions.json) : null,
        pulls: pulls && pulls.status === 200 ? readPulls(pulls.json) : null,
        commits: events && events.status === 200 ? readCommits(events.json) : null,
        note: ''
      };
      this.cache.set(account, { at: Date.now(), panel });
      return panel;
    } catch (error) {
      if (error instanceof RevokedToken) return 'revoked';
      throw error;
    }
  }
}

class RevokedToken extends Error {}

const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
const text = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, max) : '';

function readContributions(json: Record<string, unknown>) {
  const data = (json.data as { user?: { contributionsCollection?: Record<string, unknown> } } | undefined)?.user?.contributionsCollection;
  if (!data) return null;
  const calendar = data.contributionCalendar as { totalContributions?: unknown } | undefined;
  return {
    total: count(calendar?.totalContributions), commits: count(data.totalCommitContributions), pullRequests: count(data.totalPullRequestContributions),
    issues: count(data.totalIssueContributions), reviews: count(data.totalPullRequestReviewContributions)
  };
}

// O link só existe se apontar para github.com; o texto é sempre escapado pela view.
const githubLink = (value: unknown) => typeof value === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9._\/#-]{1,200}$/.test(value) ? value : null;

function readPulls(json: Record<string, unknown>) {
  const items = Array.isArray(json.items) ? json.items.slice(0, 10) as Record<string, unknown>[] : [];
  return items.flatMap(item => {
    const repository = typeof item.repository_url === 'string' ? item.repository_url.replace(/^https?:\/\/[^/]+\/repos\//, '') : '';
    const updated = new Date(String(item.updated_at));
    if (!Number.isSafeInteger(item.number) || Number.isNaN(updated.getTime())) return [];
    return [{ title: text(item.title, 200), url: githubLink(item.html_url), repo: repoName.test(repository) ? repository : '', number: item.number as number, updated }];
  });
}

function readCommits(json: unknown) {
  const events = Array.isArray(json) ? json as Record<string, unknown>[] : [];
  const commits: GithubPanel['commits'] & object = [];
  for (const event of events) {
    if (event.type !== 'PushEvent') continue;
    const at = new Date(String(event.created_at));
    const repo = text((event.repo as { name?: unknown } | undefined)?.name, 201);
    const pushed = (event.payload as { commits?: unknown } | undefined)?.commits;
    if (Number.isNaN(at.getTime()) || !Array.isArray(pushed)) continue;
    for (const commit of [...pushed as Record<string, unknown>[]].reverse()) {
      const sha = typeof commit.sha === 'string' && /^[0-9a-f]{7,40}$/i.test(commit.sha) ? commit.sha.slice(0, 7) : '';
      if (sha) commits.push({ sha, message: text(String(commit.message ?? '').split('\n')[0], 120), repo: repoName.test(repo) ? repo : '', at });
      if (commits.length >= 10) return commits;
    }
  }
  return commits;
}
