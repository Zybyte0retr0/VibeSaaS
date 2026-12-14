import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  ACTIONS, PROVIDERS, createMediaHelper, detectInstalled, handleMusic, mediaSession, nextRate, nextVolume, openProvider, parseGVariant,
  parseMprisMetadata, parseMprisStatus, parsePowerShell
// @ts-expect-error módulo .mjs sem tipos
} from '../apps/bridge/music.mjs';
import { createDesktopMusic } from '../apps/web/src/desktop-music.ts';

type Call = { file: string; args: string[] };

// exec falso: responde por "arquivo args" (prefixo); sem resposta, rejeita.
function fake(answers: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const deps = {
    platform: 'linux', env: { PATH: '/usr/bin:/bin' }, home: '/home/ana', psScript: '/app/media-session.ps1',
    exec: async (file: string, args: string[]) => {
      calls.push({ file, args });
      const key = [file, ...args].join(' ');
      const hit = Object.keys(answers).find(prefix => key.startsWith(prefix));
      if (hit === undefined) throw new Error('falhou');
      return { stdout: answers[hit] };
    },
    exists: async () => false,
    openExternal: async () => {},
    ...extra
  };
  return { deps, calls };
}
const win = (answers = {}, extra = {}) => fake(answers, { platform: 'win32', ...extra });
const ids = (list: { id: string }[]) => list.map(item => item.id);

test('detecção Linux: PATH, snap, flatpak, .desktop e ausente', async () => {
  const a = fake({}, { exists: async (p: string) => p === '/usr/bin/spotify' });
  assert.deepEqual(await detectInstalled('linux', a.deps), [{ id: 'spotify', name: 'Spotify', mode: 'path' }]);
  const b = fake({}, { exists: async (p: string) => p === '/snap/bin/spotify' });
  assert.equal((await detectInstalled('linux', b.deps))[0].mode, 'snap');
  const c = fake({ 'flatpak info com.spotify.Client': 'ok' });
  assert.equal((await detectInstalled('linux', c.deps))[0].mode, 'flatpak');
  for (const dir of ['/home/ana/.local/share/applications', '/usr/share/applications', '/var/lib/flatpak/exports/share/applications']) {
    const d = fake({}, { exists: async (p: string) => p === `${dir}/spotify.desktop` });
    assert.equal((await detectInstalled('linux', d.deps))[0].mode, 'desktop');
  }
  assert.deepEqual(await detectInstalled('linux', fake().deps), []);
  assert.deepEqual(await detectInstalled('darwin', fake().deps), []);
});

test('detecção Windows: Spotify por protocolo, Apple Music por pacote, ambos, nenhum', async () => {
  const spotify = win({ 'reg query HKCU\\Software\\Classes\\spotify': 'x' });
  assert.deepEqual(ids(await detectInstalled('win32', spotify.deps)), ['spotify']);
  const hkcr = win({ 'reg query HKCR\\spotify': 'x' });
  assert.deepEqual(ids(await detectInstalled('win32', hkcr.deps)), ['spotify']);
  const apple = win({ powershell: 'AppleInc.AppleMusicWin\r\n' });
  assert.deepEqual(ids(await detectInstalled('win32', apple.deps)), ['apple-music']);
  const both = win({ reg: 'x', powershell: 'AppleInc.AppleMusicWin' });
  assert.deepEqual(ids(await detectInstalled('win32', both.deps)), ['spotify', 'apple-music']);
  assert.deepEqual(await detectInstalled('win32', win({ powershell: '' }).deps), []);
  assert.deepEqual(await detectInstalled('win32', win().deps), []);
  // Linux nunca oferece Apple Music, mesmo que o resto responda.
  assert.deepEqual(ids(await detectInstalled('linux', fake({ '': 'x' }).deps)).filter(id => id === 'apple-music'), []);
  // Argumentos de detecção são fixos.
  for (const call of both.calls) assert.ok(['reg', 'powershell'].includes(call.file));
});

test('providers: sem SoundCloud', () => {
  assert.deepEqual(Object.keys(PROVIDERS), ['spotify', 'apple-music']); // SoundCloud fora por decisão do dono
  assert.deepEqual(PROVIDERS['apple-music'].platforms, ['win32']);
});

test('ações fora da lista são recusadas e nada chega ao execFile', async () => {
  assert.deepEqual([...ACTIONS], ['status', 'playpause', 'next', 'previous', 'volumeUp', 'volumeDown', 'rateUp', 'rateDown']);
  const f = fake();
  for (const action of ['stop', 'Next', '; rm -rf /', 'PlayPause', 42, undefined]) {
    assert.deepEqual(await mediaSession('spotify', action, 'linux', f.deps), { state: 'unavailable' });
  }
  for (const provider of ['soundcloud', 'spotify; id', 'apple-music', '__proto__', 'constructor', undefined]) {
    assert.deepEqual(await mediaSession(provider, 'status', 'linux', f.deps), { state: 'unavailable' });
  }
  assert.deepEqual(await mediaSession('apple-music', 'status', 'linux', f.deps), { state: 'unavailable' });
  assert.equal(f.calls.length, 0);
  const g = win();
  assert.deepEqual(await mediaSession('spotify', 'status; calc', 'win32', g.deps), { state: 'unavailable' });
  assert.equal(g.calls.length, 0);
});

test('parser GVariant: metadados do gdbus (fixture sintética)', () => {
  const output = "(<{'mpris:trackid': <'/com/spotify/track/abc'>, 'mpris:length': <uint64 200000000>, 'mpris:artUrl': <'https://i.scdn.co/image/x'>, " +
    "'xesam:album': <'Álbum'>, 'xesam:artist': <['Ana', 'Bia\\'s']>, 'xesam:title': <'Faixa \\'um\\' }, ('>}>,)";
  assert.deepEqual(parseMprisMetadata(output), { title: "Faixa 'um' }, (", artists: ['Ana', "Bia's"], artUrl: 'https://i.scdn.co/image/x' });
  const http = output.replace('https://i.scdn.co', 'http://i.scdn.co');
  assert.equal(parseMprisMetadata(http)?.artUrl, null);
  const js = output.replace('https://i.scdn.co/image/x', 'javascript:alert(1)');
  assert.equal(parseMprisMetadata(js)?.artUrl, null);
  assert.equal(parseMprisMetadata('lixo'), undefined);
  assert.equal(parseMprisMetadata("(<{'a': <'x'>>,)"), undefined);
  assert.equal(parseMprisStatus("(<'Playing'>,)"), 'Playing');
  assert.equal(parseMprisStatus("(<'Explodindo'>,)"), undefined);
  assert.deepEqual(parseGVariant('(<0.5>,)'), [0.5]);
  assert.deepEqual(parseGVariant('(<double 1.25>,)'), [1.25]);
  assert.throws(() => parseGVariant('('.repeat(40)));
});

test('parser JSON do PowerShell valida formato e capacidades', () => {
  const ok = parsePowerShell(JSON.stringify({ state: 'ok', playback: 'Playing', title: 'T\u0000ítulo', artists: ['A'], volume: 40, rate: 1, rateEnabled: false, minRate: 0.75, maxRate: 1.5 }));
  assert.equal(ok.title, 'T ítulo');
  assert.deepEqual(ok.capabilities, { volume: true, rate: false });
  assert.equal(ok.rate, undefined);
  assert.equal(parsePowerShell('{"state":"none"}').state, 'none');
  assert.equal(parsePowerShell('{"state":"ok"}').capabilities.volume, false);
  for (const bad of ['', 'x', '[]', 'null', '{"state":"x"}', '{"state":"ok","playback":"Voando"}']) assert.equal(parsePowerShell(bad), undefined, bad);
  assert.equal(parsePowerShell('{"state":"ok","volume":900}').capabilities.volume, false);
});

const GET = 'gdbus call --session --dest org.mpris.MediaPlayer2.spotify --object-path /org/mpris/MediaPlayer2 --method org.freedesktop.DBus.Properties.Get org.mpris.MediaPlayer2.Player';
const SET = 'gdbus call --session --dest org.mpris.MediaPlayer2.spotify --object-path /org/mpris/MediaPlayer2 --method org.freedesktop.DBus.Properties.Set org.mpris.MediaPlayer2.Player';
const meta = "(<{'xesam:title': <'T'>, 'xesam:artist': <['A']>}>,)";

test('Linux status: capacidades de volume e velocidade', async () => {
  const full = fake({ [`${GET} PlaybackStatus`]: "(<'Paused'>,)", [`${GET} Metadata`]: meta, [`${GET} Volume`]: '(<0.35>,)',
    [`${GET} Rate`]: '(<1.0>,)', [`${GET} MinimumRate`]: '(<0.5>,)', [`${GET} MaximumRate`]: '(<2.0>,)' });
  const r = await mediaSession('spotify', 'status', 'linux', full.deps);
  assert.deepEqual(r.capabilities, { volume: true, rate: true });
  assert.equal(r.volume, 35);
  assert.equal(r.title, 'T');
  const bare = fake({ [`${GET} PlaybackStatus`]: "(<'Playing'>,)", [`${GET} Metadata`]: meta });
  const b = await mediaSession('spotify', 'status', 'linux', bare.deps);
  assert.deepEqual(b.capabilities, { volume: false, rate: false });
  const narrow = fake({ [`${GET} PlaybackStatus`]: "(<'Playing'>,)", [`${GET} Metadata`]: meta, [`${GET} Rate`]: '(<1.0>,)', [`${GET} MinimumRate`]: '(<1.0>,)', [`${GET} MaximumRate`]: '(<1.0>,)' });
  assert.equal((await mediaSession('spotify', 'status', 'linux', narrow.deps)).capabilities.rate, false);
});

test('Linux sem Spotify: gdbus falha limpo e devolve unavailable', async () => {
  const f = fake();
  assert.deepEqual(await mediaSession('spotify', 'status', 'linux', f.deps), { state: 'unavailable' });
  assert.deepEqual(await mediaSession('spotify', 'playpause', 'linux', f.deps), { state: 'unavailable' });
  assert.deepEqual(await mediaSession('spotify', 'volumeUp', 'linux', f.deps), { state: 'unavailable' });
});

test('Linux controles: métodos MPRIS fixos, volume 0-100 e velocidade nos passos', async () => {
  const base = 'gdbus call --session --dest org.mpris.MediaPlayer2.spotify --object-path /org/mpris/MediaPlayer2 --method org.mpris.MediaPlayer2.Player.';
  for (const [action, method] of [['playpause', 'PlayPause'], ['next', 'Next'], ['previous', 'Previous']]) {
    const f = fake({ [base + method]: '()' });
    assert.deepEqual(await mediaSession('spotify', action, 'linux', f.deps), { state: 'ok' });
    assert.deepEqual(f.calls[0].args.slice(-1), ['org.mpris.MediaPlayer2.Player.' + method]);
  }
  const up = fake({ [`${GET} Volume`]: '(<0.95>,)', [SET]: '()' });
  assert.equal((await mediaSession('spotify', 'volumeUp', 'linux', up.deps)).volume, 100);
  assert.equal(up.calls[1].args.at(-1), '<1.00>');
  const down = fake({ [`${GET} Volume`]: '(<0.05>,)', [SET]: '()' });
  assert.equal((await mediaSession('spotify', 'volumeDown', 'linux', down.deps)).volume, 0);
  assert.equal(nextVolume(1, 1), 1);
  assert.equal(nextVolume(0, -1), 0);
  assert.equal(nextVolume(0.3, 1), 0.4);
  const rates = { [`${GET} Rate`]: '(<1.0>,)', [`${GET} MinimumRate`]: '(<0.5>,)', [`${GET} MaximumRate`]: '(<1.25>,)', [SET]: '()' };
  const r1 = fake(rates);
  assert.equal((await mediaSession('spotify', 'rateUp', 'linux', r1.deps)).rate, 1.25);
  const r2 = fake({ ...rates, [`${GET} Rate`]: '(<1.25>,)' });
  const edge = await mediaSession('spotify', 'rateUp', 'linux', r2.deps);
  assert.equal(edge.rate, 1.25);
  assert.equal(r2.calls.some(c => c.args.includes('org.freedesktop.DBus.Properties.Set')), false);
  assert.equal(nextRate(1, -1, 0.5, 2), 0.75);
  assert.equal(nextRate(0.75, -1, 0.5, 2), undefined);
  assert.equal(nextRate(1, 1, 1, 1), undefined);
  assert.equal(nextRate(1, 1, 0.9, 1.1), undefined);
});

test('Windows: ajudante recebe só ação e serviço de listas fechadas', async () => {
  const seen: unknown[][] = [];
  const answer = { state: 'ok', playback: 'Playing', title: 'T', artists: ['A'], volume: 50, rateEnabled: false };
  const helper = { request: async (...args: unknown[]) => { seen.push(args); return answer; } };
  const r = await mediaSession('spotify', 'volumeUp', 'win32', { ...win().deps, helper });
  assert.equal(r.volume, 50);
  assert.deepEqual(seen, [['volumeUp', 'spotify']]);
  assert.deepEqual(await mediaSession('spotify', 'status', 'win32', { ...win().deps, helper: { request: async () => ({ state: 'none' }) } }), { state: 'unavailable' });
  assert.deepEqual(await mediaSession('spotify', 'status', 'win32', { ...win().deps, helper: { request: async () => ({ lixo: 1 }) } }), { state: 'unavailable' });
  assert.deepEqual(await mediaSession('spotify', 'status', 'win32', { ...win().deps, helper: { request: async () => undefined } }), { state: 'unavailable' });
  assert.deepEqual(await mediaSession('spotify', 'status; calc', 'win32', { ...win().deps, helper }), { state: 'unavailable' });
  assert.equal(seen.length, 1);
  const script = await readFile(new URL('../scripts/desktop/media-session.ps1', import.meta.url), 'utf8');
  assert.ok(script.includes("$actions = @('status', 'playpause', 'next', 'previous', 'volumeUp', 'volumeDown', 'rateUp', 'rateDown')"));
  assert.ok(script.includes("'spotify' = 'Spotify'") && script.includes("'apple-music' = 'AppleMusic'"));
  assert.ok(script.includes("-cnotcontains $action") && script.includes('ReadLine()') && script.includes('ready = $true'));
  assert.equal(PROVIDERS.spotify.sessionMatch, 'Spotify');
  assert.equal(PROVIDERS['apple-music'].sessionMatch, 'AppleMusic');
});

const fakeScript = fileURLToPath(new URL('./media-helper-fake.mjs', import.meta.url));
function helperFor(modes: string[], extra: Record<string, unknown> = {}) {
  const spawned: string[] = [];
  const helper = createMediaHelper({
    psScript: 'x.ps1', startupMs: 3000, requestMs: 1000, idleMs: 60_000,
    spawn: () => { const mode = modes[Math.min(spawned.length, modes.length - 1)]; spawned.push(mode); return spawn(process.execPath, [fakeScript, mode], { stdio: ['pipe', 'pipe', 'ignore'] }); },
    ...extra
  });
  return { helper, spawned };
}

test('ajudante: partida lenta aguarda; sem ficar pronto no prazo vira unavailable', async () => {
  const slow = helperFor(['slow']);
  assert.equal((await slow.helper.request('status', 'spotify'))?.title, 'status');
  assert.equal((await slow.helper.request('next', 'spotify'))?.title, 'next');
  assert.deepEqual(slow.spawned, ['slow']);
  slow.helper.close();
  const never = helperFor(['never'], { startupMs: 100 });
  assert.equal(await never.helper.request('status', 'spotify'), undefined);
  never.helper.close();
});

test('ajudante: resposta fora de ordem casa por id e id desconhecido é descartado', async () => {
  const { helper } = helperFor(['order']);
  const [a, b] = await Promise.all([helper.request('status', 'spotify'), helper.request('next', 'spotify')]);
  assert.equal(a?.title, 'status');
  assert.equal(b?.title, 'next');
  helper.close();
});

test('ajudante: processo morto vira unavailable, reinicia e limita a 3 partidas por 5 min', async () => {
  let time = 0;
  const { helper, spawned } = helperFor(['die', 'normal'], { now: () => time });
  assert.equal(await helper.request('next', 'spotify'), undefined);
  assert.equal((await helper.request('status', 'spotify'))?.title, 'status');
  assert.deepEqual(spawned, ['die', 'normal']);
  helper.close();
  const loop = helperFor(['die'], { now: () => time });
  for (let i = 0; i < 3; i++) assert.equal(await loop.helper.request('next', 'spotify'), undefined);
  assert.equal(await loop.helper.request('status', 'spotify'), undefined);
  assert.equal(loop.spawned.length, 3);
  time = 301_000;
  assert.equal(await loop.helper.request('next', 'spotify'), undefined);
  assert.equal(loop.spawned.length, 4);
  loop.helper.close();
});

test('ajudante: linha gigante é recusada e derruba o processo', async () => {
  const { helper, spawned } = helperFor(['giant', 'normal']);
  assert.equal(await helper.request('status', 'spotify'), undefined);
  assert.equal((await helper.request('status', 'spotify'))?.title, 'status');
  assert.equal(spawned.length, 2);
  helper.close();
});

test('ajudante: encerra por inatividade e reabre sob demanda; entrada fora da lista nem inicia', async () => {
  const { helper, spawned } = helperFor(['normal'], { idleMs: 80 });
  assert.equal(await helper.request('rm -rf', 'spotify'), undefined);
  assert.equal(await helper.request('status', 'soundcloud'), undefined);
  assert.equal(spawned.length, 0);
  assert.ok(await helper.request('status', 'spotify'));
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.ok(await helper.request('status', 'spotify'));
  assert.equal(spawned.length, 2);
  helper.close();
});

test('timeout: exec que nunca responde vira unavailable', async () => {
  const hang = { timeoutMs: 20, platform: 'linux', env: {}, home: '/h', exists: async () => false, exec: () => new Promise(() => {}) };
  // exec pendurado: a barreira interna estoura (TIMEOUT + 500 ms)
  const result = await mediaSession('spotify', 'status', 'linux', hang);
  assert.deepEqual(result, { state: 'unavailable' });
  const killed = { ...hang, exec: async () => { throw Object.assign(new Error('x'), { killed: true }); } };
  assert.deepEqual(await mediaSession('spotify', 'status', 'linux', killed), { state: 'unavailable' });
});

test('abrir app: só instalado, sem URI de entrada do usuário', async () => {
  const opened: string[] = [];
  const installed = fake({}, { exists: async (p: string) => p === '/usr/bin/spotify', openExternal: async (u: string) => { opened.push(u); } });
  assert.deepEqual(await openProvider('spotify', installed.deps), { opened: true });
  assert.deepEqual(opened, ['spotify:']);
  assert.ok('error' in await openProvider('soundcloud', installed.deps));
  assert.ok('error' in await openProvider('apple-music', installed.deps));
  const missing = fake({}, { openExternal: async (u: string) => { opened.push(u); } });
  assert.ok('error' in await openProvider('spotify', missing.deps));
  assert.equal(opened.length, 1);
  const apple = win({ powershell: 'AppleInc.AppleMusicWin' });
  assert.deepEqual(await openProvider('apple-music', apple.deps), { opened: true });
  assert.ok(apple.calls.at(-1)?.args.join(' ').includes('shell:AppsFolder'));
});

test('handleMusic: só instalados; nenhum instalado e plataforma desconhecida dão lista vazia', async () => {
  assert.deepEqual(await handleMusic({ action: 'providers' }, fake().deps), { providers: [] });
  assert.deepEqual(await handleMusic({ action: 'providers' }, { ...fake().deps, platform: 'darwin' }), { providers: [] });
  const both = win({ reg: 'x', powershell: 'AppleInc.AppleMusicWin' });
  assert.deepEqual(await handleMusic({ action: 'providers' }, both.deps), { providers: [{ id: 'spotify', name: 'Spotify' }, { id: 'apple-music', name: 'Apple Music' }] });
  assert.ok('error' in await handleMusic({ action: 'status', provider: 'spotify' }, fake().deps));
  assert.ok('error' in await handleMusic({ action: 'control', provider: 'spotify', control: 'status' }, both.deps));
  assert.ok('error' in await handleMusic({ action: 'control', provider: 'spotify', control: 'rm -rf' }, both.deps));
});

test('barreira IPC: origem confiável, listas fechadas e limite', () => {
  let time = 0;
  const trusted = { id: 7, origin: 'http://127.0.0.1:5000' };
  const gate = createDesktopMusic({ trusted: () => trusted, now: () => time, perMinute: 5 });
  const base = { sender: 7, mainFrame: true, url: 'http://127.0.0.1:5000/home' };
  assert.deepEqual(gate.authorize({ ...base, action: 'providers' }), { action: 'providers' });
  assert.deepEqual(gate.authorize({ ...base, action: 'control', provider: 'spotify', control: 'rateUp' }), { action: 'control', provider: 'spotify', control: 'rateUp' });
  assert.equal(gate.authorize({ ...base, action: 'control', provider: 'spotify', control: 'status' }), undefined);
  assert.equal(gate.authorize({ ...base, action: 'control', provider: 'spotify', control: 'exec' }), undefined);
  assert.equal(gate.authorize({ ...base, action: 'status', provider: 'soundcloud' }), undefined);
  assert.equal(gate.authorize({ ...base, action: 'open', provider: { toString: () => 'spotify' } }), undefined);
  for (const action of ['shell', 'openLink', 'playlistList', 'playlistPlay']) assert.equal(gate.authorize({ ...base, action }), undefined);
  time = 1; // 2 aceitas acima; restam 3
  assert.ok(gate.authorize({ ...base, action: 'status', provider: 'apple-music' }));
  assert.ok(gate.authorize({ ...base, action: 'open', provider: 'spotify' }));
  assert.ok(gate.authorize({ ...base, action: 'control', provider: 'spotify', control: 'next' }));
  assert.equal(gate.authorize({ ...base, action: 'providers' }), undefined);
  time = 61_000;
  assert.ok(gate.authorize({ ...base, action: 'providers' }));
  for (const bad of [{ sender: 8 }, { mainFrame: false }, { url: 'http://127.0.0.1:5001/' }, { url: 'x' }, { url: 'http://evil.com/' }]) {
    assert.equal(gate.authorize({ ...base, ...bad, action: 'providers' }), undefined);
  }
  gate.close();
  assert.equal(gate.authorize({ ...base, action: 'providers' }), undefined);
});

test('preload e main expõem music com canal único e Windows/Linux só', async () => {
  const preload = await readFile(new URL('../scripts/desktop/preload.cjs', import.meta.url), 'utf8');
  for (const name of ['providers', 'status', 'open', 'control']) assert.ok(preload.includes(name + ':'), name);
  assert.equal(/playlist|openLink/i.test(preload), false);
  assert.equal(/talkbyte:(?!music|folders|notice|open-notices)/.test(preload), false);
  const stage = await readFile(new URL('../scripts/desktop/stage.mjs', import.meta.url), 'utf8');
  assert.ok(stage.includes('media-session.ps1') && stage.includes('music.mjs'));
});
