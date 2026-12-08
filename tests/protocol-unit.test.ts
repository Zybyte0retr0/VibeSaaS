import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InvalidFeed, parseRss } from '../apps/web/src/feed.ts';
import { isRemoteAction } from '../apps/web/src/remote-sessions.ts';

test('o contrato de sessão aceita somente ações registradas', () => {
  assert.deepEqual(['approve', 'deny', 'complete'].map(isRemoteAction), [true, true, true]);
  assert.deepEqual(['', 'shell', 'constructor', '__proto__'].map(isRemoteAction), [false, false, false, false]);
});

test('RSS normaliza URLs, preserva texto e recusa entidades declaradas', () => {
  const entries = parseRss(`<rss><channel>
    <item><title>A &amp; B</title><link>https://News.Example.TEST</link></item>
    <item><title>C</title><link>https://news.example.test/</link></item>
    <item><title>D</title><link>https://name@news.example.test/hidden</link></item>
  </channel></rss>`);
  assert.deepEqual(entries, [{ url: 'https://news.example.test/', title: 'C' }]);
  assert.throws(() => parseRss('<!DOCTYPE rss [<!ENTITY x "sample">]><rss/>'), InvalidFeed);
});
