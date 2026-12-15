import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { Presence, type PresenceConn } from '../apps/web/src/presence.ts';

// Presença e digitação sem banco: conexões falsas, dados sintéticos e relógio injetado.
class Fake extends EventEmitter {
  destroyed = false; writableEnded = false; frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
}
function conn(account: string, name: string, over: Partial<PresenceConn> = {}) {
  const res = new Fake();
  const value: PresenceConn = { res: res as unknown as ServerResponse, kind: 'channel', workspace: 'w1', target: 'c1', account, name, validatedAt: Date.now(), ...over };
  return { value, res };
}
const setup = (...items: ReturnType<typeof conn>[]) => new Presence(() => items.map(item => item.value));

test('Presença: conta pessoas distintas, ordena, limita nomes e conta threads e ignora outro workspace', () => {
  const people = Array.from({ length: 15 }, (_, index) => conn('a' + index, 'P' + String(index).padStart(2, '0')));
  const dup = conn('a0', 'P00');
  const thread = conn('t', 'Thread', { kind: 'thread' });
  const elsewhere = conn('e', 'Outro', { workspace: 'w2' });
  const presence = setup(...people, dup, thread, elsewhere);
  presence.broadcast('w1');
  const frame = people[0].res.frames;
  const data = JSON.parse(frame.match(/data: (.*)\n/)![1]);
  assert.equal(data.count, 16, '15 pessoas do canal + 1 que está numa thread');
  assert.equal(data.names.length, 12);
  assert.deepEqual(data.names.slice(0, 2), ['P00', 'P01']);
  assert.match(thread.res.frames, /"count":16/);
  assert.equal(elsewhere.res.frames, '');
});

test('Presença: conexões fechadas ou ocultas não contam nem recebem', () => {
  const a = conn('a', 'Ana');
  const b = conn('b', 'Beto', { hidden: true });
  const c = conn('c', 'Cris');
  c.res.writableEnded = true;
  const presence = setup(a, b, c);
  presence.broadcast('w1');
  assert.match(a.res.frames, /"count":1,"names":\["Ana"\]/);
  assert.equal(b.res.frames, '');
  assert.equal(c.res.frames, '');
});

test('Digitação: só a mesma sala, nunca a si, nunca oculto, conexão vencida não recebe, limite de 2 s por conta', () => {
  const ana = conn('a', 'Ana');
  const beto = conn('b', 'Beto');
  const stale = conn('s', 'Velha', { validatedAt: 1000 });
  const otherRoom = conn('o', 'Outra', { target: 'c2' });
  const dm = conn('d', 'Direta', { kind: 'direct' });
  const hiddenPeer = conn('h', 'Oculto', { hidden: true });
  const presence = setup(ana, beto, stale, otherRoom, dm, hiddenPeer);
  const now = 100_000;
  ana.value.validatedAt = beto.value.validatedAt = otherRoom.value.validatedAt = dm.value.validatedAt = hiddenPeer.value.validatedAt = now;
  assert.equal(presence.typing('w1', 'channel', 'c1', 'a', now), 1);
  assert.match(beto.res.frames, /event: typing\ndata: \{"name":"Ana"\}/);
  for (const other of [ana, stale, otherRoom, dm, hiddenPeer]) assert.doesNotMatch(other.res.frames, /event: typing/);
  assert.equal(presence.typing('w1', 'channel', 'c1', 'a', now + 1999), 0, 'limite');
  assert.equal(presence.typing('w1', 'channel', 'c1', 'a', now + 2001), 1);
  assert.equal(presence.typing('w1', 'channel', 'c1', 'fantasma', now + 5000), 0, 'sem conexão aberta não avisa');
  assert.equal(presence.typing('w1', 'channel', 'c1', 'h', now + 5000), 0, 'oculto não avisa');
});

test('Ocultar: avisa a própria pessoa, sai da lista dos outros e volta com a preferência desfeita', () => {
  const ana = conn('a', 'Ana');
  const beto = conn('b', 'Beto');
  const presence = setup(ana, beto);
  presence.setHidden('b', true);
  assert.match(beto.res.frames, /"hidden":true/);
  presence.flush();
  assert.match(ana.res.frames, /"count":1,"names":\["Ana"\]/);
  presence.setHidden('b', false);
  presence.flush();
  assert.match(ana.res.frames, /"count":2,"names":\["Ana","Beto"\]\}\n\n$/);
  assert.match(beto.res.frames, /"count":2/);
});

test('Difusão agrupada: várias entradas e saídas viram um único envio por workspace', async () => {
  const ana = conn('a', 'Ana');
  const presence = setup(ana);
  for (let index = 0; index < 20; index++) presence.changed('w1');
  assert.equal(ana.res.frames, '');
  await new Promise(done => setTimeout(done, 900));
  assert.equal(ana.res.frames.split('event: presence').length - 1, 1);
});

test('Presença: thread só avisa a mesma mensagem-mãe', () => {
  const ana = conn('a', 'Ana', { kind: 'thread', parent: '10' });
  const beto = conn('b', 'Beto', { kind: 'thread', parent: '10' });
  const other = conn('o', 'Outra', { kind: 'thread', parent: '11' });
  const channel = conn('c', 'Canal');
  const presence = setup(ana, beto, other, channel);
  assert.equal(presence.typing('w1', 'thread', 'c1', 'a', Date.now(), '10'), 1);
  assert.match(beto.res.frames, /event: typing\ndata: \{"name":"Ana"\}/);
  assert.equal(other.res.frames, '');
  assert.equal(channel.res.frames, '');
});

test('Presença: sala de comunidade tem escopo próprio, respeita bloqueio nos dois sentidos e oculto', () => {
  const room = { kind: 'community', workspace: undefined, target: undefined, community: 'k1', room: 'r1' } as const;
  const ana = conn('a', 'Ana', { ...room, hides: new Set(['g']) });
  const beto = conn('b', 'Beto', { ...room, hides: new Set() });
  const gui = conn('g', 'Gui', { ...room, hides: new Set(['a']) });
  const oculto = conn('h', 'Oculto', { ...room, hidden: true, hides: new Set() });
  const other = conn('o', 'Outra sala', { ...room, room: 'r2', hides: new Set() });
  const workspace = conn('w', 'Workspace');
  const presence = setup(ana, beto, gui, oculto, other, workspace);
  presence.broadcast('c:k1');
  assert.match(ana.res.frames, /"count":3,"names":\["Ana","Beto","Outra sala"\]/, 'Ana não vê Gui nem oculto');
  assert.match(gui.res.frames, /"count":3,"names":\["Beto","Gui","Outra sala"\]/, 'Gui não vê Ana');
  assert.match(beto.res.frames, /"count":4/);
  assert.equal(workspace.res.frames, '', 'workspace não recebe presença da comunidade');
  const now = Date.now();
  assert.equal(presence.typing('c:k1', 'community', 'r1', 'g', now), 1, 'só Beto recebe (Ana bloqueou Gui, Oculto não recebe, outra sala não)');
  assert.match(beto.res.frames, /event: typing\ndata: \{"name":"Gui"\}/);
  assert.doesNotMatch(ana.res.frames, /event: typing/);
  assert.equal(presence.typing('c:k1', 'community', 'r1', 'g', now + 1000), 0, 'taxa por conta');
  assert.equal(presence.typing('c:k1', 'community', 'r1', 'h', now + 5000), 0, 'oculto não avisa');
});

test('Presença: orçamento de pedidos por conta', () => {
  const presence = setup();
  const now = 1_000_000;
  for (let index = 0; index < 30; index++) assert.equal(presence.budget('a', now), 0);
  assert.equal(presence.budget('a', now + 100) > 0, true);
  assert.equal(presence.budget('b', now), 0, 'outra conta não é afetada');
  assert.equal(presence.budget('a', now + 10_001), 0, 'janela renova');
});
