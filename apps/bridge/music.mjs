// Música no desktop (bastidor). O TalkByte só detecta o app OFICIAL instalado, abre-o e controla a sessão de mídia do
// sistema. Não toca áudio, não usa API, chave nem conta dos serviços. Nada do que vem do renderer chega a um processo
// sem passar por listas fechadas. Título e artista nunca vão para log, auditoria ou servidor.
import { execFile, spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export const TIMEOUT_MS = 2000;
export const ACTIONS = Object.freeze(['status', 'playpause', 'next', 'previous', 'volumeUp', 'volumeDown', 'rateUp', 'rateDown']);
export const VOLUME_STEP = 0.1;
export const RATE_STEPS = Object.freeze([0.75, 1, 1.25, 1.5]);
// SoundCloud fora por decisão do dono: risco de direitos autorais. Playlists e links fora: música 100% gratuita, sem API.
export const PROVIDERS = Object.freeze({
  spotify: Object.freeze({
    name: 'Spotify', platforms: ['win32', 'linux'], uriScheme: 'spotify',
    mpris: 'org.mpris.MediaPlayer2.spotify', sessionMatch: 'Spotify', process: 'Spotify.exe'
  }),
  // Esquema de abertura e filtro de sessão a confirmar no teste real.
  'apple-music': Object.freeze({
    name: 'Apple Music', platforms: ['win32'], uriScheme: undefined,
    mpris: undefined, sessionMatch: 'AppleMusic', process: 'AppleMusic.exe'
  })
});

const has = (list, value) => typeof value === 'string' && list.includes(value);
export const isProvider = value => typeof value === 'string' && Object.hasOwn(PROVIDERS, value);
export const isAction = value => has(ACTIONS, value);

function withTimeout(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export function realDeps() {
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    exec: (file, args, options = {}) => new Promise((resolve, reject) => {
      // shell nunca; argumentos sempre fixos ou de lista fechada.
      execFile(file, args, { timeout: options.timeout ?? TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024, shell: false },
        (error, stdout) => (error ? reject(error) : resolve({ stdout: String(stdout) })));
    }),
    exists: path => access(path).then(() => true, () => false),
    openExternal: async () => { throw new Error('indisponível'); },
    psScript: ''
  };
}
const merged = deps => ({ ...realDeps(), ...deps });

async function ok(deps, file, args) {
  const ms = deps.timeoutMs ?? TIMEOUT_MS;
  try { return (await withTimeout(deps.exec(file, args, { timeout: ms }), ms + 500)).stdout ?? ''; } catch { return undefined; }
}

async function detectWindows(deps) {
  const found = [];
  const spotify = [await ok(deps, 'reg', ['query', 'HKCU\\Software\\Classes\\spotify']),
    await ok(deps, 'reg', ['query', 'HKCR\\spotify'])];
  if (spotify.some(out => out !== undefined)) found.push({ id: 'spotify', name: PROVIDERS.spotify.name, mode: 'protocol' });
  const apple = await ok(deps, 'powershell', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-AppxPackage -Name AppleInc.AppleMusicWin | Select-Object -ExpandProperty Name']);
  if (apple !== undefined && apple.trim() === 'AppleInc.AppleMusicWin') {
    found.push({ id: 'apple-music', name: PROVIDERS['apple-music'].name, mode: 'package' });
  }
  return found;
}

async function detectLinux(deps) {
  const home = deps.home;
  const dirs = String(deps.env?.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) if (await deps.exists(join(dir, 'spotify'))) return mode('path');
  if (await deps.exists('/snap/bin/spotify')) return mode('snap');
  if ((await ok(deps, 'flatpak', ['info', 'com.spotify.Client'])) !== undefined) return mode('flatpak');
  for (const dir of [join(home, '.local/share/applications'), '/usr/share/applications', '/var/lib/flatpak/exports/share/applications']) {
    for (const file of ['spotify.desktop', 'com.spotify.Client.desktop']) {
      if (await deps.exists(join(dir, file))) return mode('desktop');
    }
  }
  return [];
  function mode(how) { return [{ id: 'spotify', name: PROVIDERS.spotify.name, mode: how }]; }
}

export async function detectInstalled(platform, deps = {}) {
  const d = merged(deps);
  if (platform === 'win32') return detectWindows(d);
  if (platform === 'linux') return detectLinux(d);
  return [];
}

// ---------- Sessão de mídia ----------
const control = new Map([['playpause', 'PlayPause'], ['next', 'Next'], ['previous', 'Previous']]);
const round = value => Math.round(value * 100) / 100;
const clean = (value, max) => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, max);
const unavailable = Object.freeze({ state: 'unavailable' });
const playbackStates = new Set(['Playing', 'Paused', 'Stopped']);

// Parser do subconjunto de GVariant impresso pelo gdbus: tupla, variante, dicionário, array, texto, número, booleano.
export function parseGVariant(text) {
  let i = 0;
  const fail = () => { throw new Error('gvariant'); };
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
  const string = () => {
    const quote = text[i++];
    let out = '';
    for (;;) {
      if (i >= text.length) fail();
      const c = text[i++];
      if (c === quote) return out;
      if (c === '\\') {
        const e = text[i++];
        const map = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', a: '\x07' };
        if (e === 'u' || e === 'U') {
          const length = e === 'u' ? 4 : 8;
          const code = parseInt(text.slice(i, i + length), 16);
          if (!Number.isInteger(code) || code > 0x10ffff) fail();
          out += String.fromCodePoint(code);
          i += length;
        } else if (e === undefined) fail();
        else out += map[e] ?? e;
      } else out += c;
    }
  };
  const value = depth => {
    if (depth > 12) fail();
    ws();
    const c = text[i];
    if (c === "'" || c === '"') return string();
    if (c === '(') return list(')', depth);
    if (c === '[') return list(']', depth);
    if (c === '<') { i++; const inner = value(depth + 1); ws(); if (text[i++] !== '>') fail(); return inner; }
    if (c === '{') return dict(depth);
    if (c === '@') { while (i < text.length && text[i] !== ' ') i++; return value(depth + 1); }
    const word = /^[A-Za-z0-9_.+-]+/.exec(text.slice(i));
    if (!word) fail();
    i += word[0].length;
    const token = word[0];
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (/^[A-Za-z]+\d*$/.test(token) && !/^\d/.test(token)) {
      // prefixo de tipo (uint64, int32, double...) seguido do número
      ws();
      return value(depth + 1);
    }
    const number = Number(token);
    if (Number.isNaN(number)) fail();
    return number;
  };
  const list = (close, depth) => {
    i++;
    const out = [];
    for (;;) {
      ws();
      if (text[i] === close) { i++; return out; }
      out.push(value(depth + 1));
      ws();
      if (text[i] === ',') i++;
      else if (text[i] !== close) fail();
    }
  };
  const dict = depth => {
    i++;
    const out = new Map();
    for (;;) {
      ws();
      if (text[i] === '}') { i++; return out; }
      const key = value(depth + 1);
      ws();
      if (text[i++] !== ':') fail();
      out.set(key, value(depth + 1));
      ws();
      if (text[i] === ',') i++;
      else if (text[i] !== '}') fail();
    }
  };
  const result = value(0);
  ws();
  if (i !== text.length) fail();
  return result;
}

export function parseMprisMetadata(output) {
  try {
    let meta = parseGVariant(String(output).trim());
    if (Array.isArray(meta)) meta = meta[0];
    if (!(meta instanceof Map)) return undefined;
    const rawArtists = meta.get('xesam:artist');
    const art = meta.get('mpris:artUrl');
    const artists = (Array.isArray(rawArtists) ? rawArtists : []).filter(a => typeof a === 'string').slice(0, 5).map(a => clean(a, 100));
    return {
      title: clean(meta.get('xesam:title'), 200), artists,
      artUrl: typeof art === 'string' && art.length <= 500 && /^https:\/\/[^\s'"<>]+$/.test(art) ? art : null
    };
  } catch { return undefined; }
}

export function parseMprisStatus(output) {
  try {
    let value = parseGVariant(String(output).trim());
    if (Array.isArray(value)) value = value[0];
    return playbackStates.has(value) ? value : undefined;
  } catch { return undefined; }
}

const num = (value, min, max) => (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined);

export function parsePowerShell(output) {
  try {
    const data = JSON.parse(String(output).trim());
    if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
    if (data.state === 'none') return { state: 'none' };
    if (data.state !== 'ok') return undefined;
    if (data.playback !== undefined && !playbackStates.has(data.playback)) return undefined;
    const volume = num(data.volume, 0, 100);
    const rate = num(data.rate, 0.25, 4);
    const min = num(data.minRate, 0.25, 4);
    const max = num(data.maxRate, 0.25, 4);
    return {
      state: 'ok', playback: data.playback ?? 'Stopped', title: clean(data.title, 200),
      artists: (Array.isArray(data.artists) ? data.artists : []).filter(a => typeof a === 'string').slice(0, 5).map(a => clean(a, 100)),
      artUrl: null,
      capabilities: { volume: volume !== undefined, rate: data.rateEnabled === true && rate !== undefined },
      ...(volume !== undefined ? { volume: Math.round(volume) } : {}),
      ...(rate !== undefined && data.rateEnabled === true ? { rate, minRate: min, maxRate: max } : {})
    };
  } catch { return undefined; }
}

// Próximo passo de velocidade dentro de [min, max]; undefined se não houver (ou se o app não suportar).
export function nextRate(current, direction, min, max) {
  const allowed = RATE_STEPS.filter(step => step >= min && step <= max);
  if (allowed.length < 2) return undefined;
  const candidate = direction > 0 ? allowed.find(step => step > current + 1e-9) : [...allowed].reverse().find(step => step < current - 1e-9);
  return candidate;
}
export const nextVolume = (current, direction) => Math.min(1, Math.max(0, round(current + direction * VOLUME_STEP)));

const dbus = (provider, ...rest) => ['call', '--session', '--dest', PROVIDERS[provider].mpris, '--object-path',
  '/org/mpris/MediaPlayer2', '--method', ...rest];

const PLAYER = 'org.mpris.MediaPlayer2.Player';
const getProp = (d, provider, name) => ok(d, 'gdbus', dbus(provider, 'org.freedesktop.DBus.Properties.Get', PLAYER, name));
const readNumber = async (d, provider, name) => {
  const out = await getProp(d, provider, name);
  if (out === undefined) return undefined;
  try {
    let value = parseGVariant(out.trim());
    if (Array.isArray(value)) value = value[0];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  } catch { return undefined; }
};
const setNumber = (d, provider, name, value) =>
  ok(d, 'gdbus', dbus(provider, 'org.freedesktop.DBus.Properties.Set', PLAYER, name, `<${Number(value).toFixed(2)}>`));

async function linuxRate(d, provider) {
  const rate = await readNumber(d, provider, 'Rate');
  const min = await readNumber(d, provider, 'MinimumRate');
  const max = await readNumber(d, provider, 'MaximumRate');
  if (rate === undefined || min === undefined || max === undefined || min >= max) return undefined;
  return RATE_STEPS.filter(step => step >= min && step <= max).length >= 2 ? { rate, min, max } : undefined;
}

export async function mediaSession(provider, action, platform, deps = {}) {
  const d = merged(deps);
  if (!isProvider(provider) || !isAction(action) || !PROVIDERS[provider].platforms.includes(platform)) return unavailable;
  if (platform === 'linux') {
    if (control.has(action)) {
      const method = PLAYER + '.' + control.get(action);
      return (await ok(d, 'gdbus', dbus(provider, method))) === undefined ? unavailable : { state: 'ok' };
    }
    if (action === 'volumeUp' || action === 'volumeDown') {
      const current = await readNumber(d, provider, 'Volume');
      if (current === undefined) return unavailable;
      const next = nextVolume(current, action === 'volumeUp' ? 1 : -1);
      return (await setNumber(d, provider, 'Volume', next)) === undefined ? unavailable : { state: 'ok', volume: Math.round(next * 100) };
    }
    if (action === 'rateUp' || action === 'rateDown') {
      const info = await linuxRate(d, provider);
      if (!info) return unavailable;
      const next = nextRate(info.rate, action === 'rateUp' ? 1 : -1, info.min, info.max);
      if (next === undefined) return { state: 'ok', rate: info.rate };
      return (await setNumber(d, provider, 'Rate', next)) === undefined ? unavailable : { state: 'ok', rate: next };
    }
    const status = await getProp(d, provider, 'PlaybackStatus');
    const meta = await getProp(d, provider, 'Metadata');
    const playback = status === undefined ? undefined : parseMprisStatus(status);
    const parsed = meta === undefined ? undefined : parseMprisMetadata(meta);
    if (!playback || !parsed) return unavailable;
    const volume = await readNumber(d, provider, 'Volume');
    const rate = await linuxRate(d, provider);
    return { state: 'ok', playback, ...parsed,
      capabilities: { volume: volume !== undefined, rate: rate !== undefined },
      ...(volume !== undefined ? { volume: Math.round(volume * 100) } : {}),
      ...(rate ? { rate: rate.rate, minRate: rate.min, maxRate: rate.max } : {}) };
  }
  if (!d.helper && !d.psScript) return unavailable;
  const helper = d.helper ?? (sharedHelper ??= createMediaHelper({ psScript: d.psScript }));
  const out = await helper.request(action, provider);
  if (out === undefined) return unavailable;
  const parsed = parsePowerShell(JSON.stringify(out));
  if (!parsed || parsed.state === 'none') return unavailable;
  return parsed;
}

// ---------- Processo auxiliar persistente do Windows ----------
export const HELPER = Object.freeze({ startupMs: 8000, requestMs: 2000, idleMs: 60_000, maxStarts: 3, windowMs: 300_000, maxLine: 16 * 1024 });

function realSpawn(file, args) {
  return spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false });
}

// Mantém um único PowerShell em modo servidor. Só ação e serviço de listas fechadas viram linhas JSON; respostas
// com id desconhecido ou linhas acima do limite são descartadas (linha gigante derruba o processo).
export function createMediaHelper(options = {}) {
  const config = { ...HELPER, ...options };
  const spawnProcess = options.spawn ?? realSpawn;
  const now = options.now ?? Date.now;
  const starts = [];
  let child;
  let ready;
  let pending = new Map();
  let nextId = 1;
  let idle;

  function drop(proc) {
    if (child !== proc) return;
    child = undefined;
    ready = undefined;
    clearTimeout(idle);
    const waiting = pending;
    pending = new Map();
    for (const entry of waiting.values()) { clearTimeout(entry.timer); entry.resolve(undefined); }
  }
  function kill(proc) {
    drop(proc);
    try { proc.kill(); } catch { /* já encerrado */ }
  }
  function start() {
    const time = now();
    while (starts.length && starts[0] <= time - config.windowMs) starts.shift();
    if (starts.length >= config.maxStarts) return undefined;
    starts.push(time);
    let proc;
    try { proc = spawnProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', options.psScript]); } catch { return undefined; }
    child = proc;
    let buffer = '';
    let resolveReady;
    ready = new Promise(resolve => { resolveReady = resolve; });
    const timer = setTimeout(() => { resolveReady(false); kill(proc); }, config.startupMs);
    const line = text => {
      let data;
      try { data = JSON.parse(text); } catch { return; }
      if (!data || typeof data !== 'object') return;
      if (data.ready === true) { clearTimeout(timer); resolveReady(true); return; }
      const entry = Number.isInteger(data.id) ? pending.get(data.id) : undefined;
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      const rest = { ...data };
      delete rest.id;
      entry.resolve(rest);
    };
    proc.stdout.on('data', chunk => {
      if (child !== proc) return;
      buffer += String(chunk);
      for (;;) {
        const index = buffer.indexOf('\n');
        if (index < 0) break;
        const text = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (text.length > config.maxLine) { clearTimeout(timer); resolveReady(false); kill(proc); return; }
        line(text);
      }
      if (buffer.length > config.maxLine) { clearTimeout(timer); resolveReady(false); kill(proc); }
    });
    const gone = () => { clearTimeout(timer); resolveReady(false); drop(proc); };
    proc.on('exit', gone);
    proc.on('error', gone);
    return proc;
  }

  return {
    async request(action, provider) {
      if (!isAction(action) || !isProvider(provider) || !options.psScript) return undefined;
      let proc = child;
      if (!proc) proc = start();
      if (!proc) return undefined;
      if (!(await ready) || child !== proc) return undefined;
      const id = nextId++;
      clearTimeout(idle);
      const answer = new Promise(resolve => {
        const timer = setTimeout(() => { pending.delete(id); resolve(undefined); }, config.requestMs);
        pending.set(id, { resolve, timer });
      });
      try { proc.stdin.write(JSON.stringify({ id, action, provider }) + '\n'); } catch { kill(proc); return undefined; }
      const result = await answer;
      if (child === proc) {
        clearTimeout(idle);
        idle = setTimeout(() => kill(proc), config.idleMs);
        idle.unref?.();
      }
      return result;
    },
    close() { if (child) kill(child); }
  };
}

let sharedHelper;
export function closeMediaHelper() { sharedHelper?.close(); sharedHelper = undefined; }

// ---------- Abertura ----------
async function installed(provider, d) {
  return (await detectInstalled(d.platform, d)).find(item => item.id === provider);
}

export async function openProvider(provider, deps = {}) {
  const d = merged(deps);
  if (!isProvider(provider)) return { error: 'Serviço inválido.' };
  const found = await installed(provider, d);
  if (!found) return { error: 'App oficial não instalado.' };
  try {
    if (provider === 'spotify') await d.openExternal('spotify:');
    else if (d.platform === 'win32') {
      // Esquema de abertura a confirmar no teste real: lança o pacote pelo AppsFolder, sem URI.
      await d.exec('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        'Start-Process ("shell:AppsFolder\\" + (Get-AppxPackage -Name AppleInc.AppleMusicWin).PackageFamilyName + "!App")'],
      { timeout: 5000 });
    } else return { error: 'Indisponível nesta plataforma.' };
    return { opened: true };
  } catch { return { error: 'Não foi possível abrir o app.' }; }
}

// Despacho das chamadas já validadas pela barreira da janela (apps/web/src/desktop-music.ts).
export async function handleMusic(call, deps = {}) {
  const d = merged(deps);
  if (d.platform !== 'win32' && d.platform !== 'linux') return { providers: [] };
  if (call.action === 'providers') {
    return { providers: (await detectInstalled(d.platform, d)).map(({ id, name }) => ({ id, name })) };
  }
  if (!isProvider(call.provider)) return { error: 'Serviço inválido.' };
  if (call.action === 'open') return openProvider(call.provider, d);
  if (call.action === 'status' || call.action === 'control') {
    if (call.action === 'control' && (call.control === 'status' || !isAction(call.control))) return { error: 'Ação inválida.' };
    if (!(await installed(call.provider, d))) return { error: 'App oficial não instalado.' };
    return mediaSession(call.provider, call.action === 'status' ? 'status' : call.control, d.platform, d);
  }
  return { error: 'Solicitação não autorizada.' };
}
