import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { mobilePage } from '../apps/web/src/views.ts';

async function click(result: unknown, reject = false) {
  const source = await readFile(new URL('../apps/web/public/folders.js', import.meta.url), 'utf8');
  const status = { textContent: '' };
  let handler: () => Promise<void> = async () => {};
  const button = { hidden: true, disabled: false, addEventListener: (_: string, fn: () => Promise<void>) => { handler = fn; } };
  const reloads: number[] = [];
  const context = {
    document: { querySelector: (selector: string) => selector.includes('pick') ? button : status },
    window: { talkbyte: { folders: { pick: async () => { if (reject) throw new Error('/secret/path'); return result; } } } },
    location: { reload: () => reloads.push(1) }, setTimeout: (fn: () => void) => { fn(); }
  };
  vm.runInNewContext(source, context);
  await handler();
  return { button, status, reloads };
}

test('o botão de pasta segue o contrato do desktop', async () => {
  const done = await click({ folder: { id: 'x', label: 'Teste' } });
  assert.equal(done.status.textContent, 'Pasta adicionada. Reinicie o gateway do Bridge para usá-la.');
  assert.equal(done.reloads.length, 1);
  const cancelled = await click({ cancelled: true });
  assert.equal(cancelled.status.textContent, '');
  assert.equal(cancelled.button.disabled, false);
  const failed = await click({ error: 'Pasta protegida.' });
  assert.equal(failed.status.textContent, 'Pasta protegida.');
  assert.equal(failed.button.disabled, false);
  assert.equal((await click(undefined, true)).status.textContent, 'Não foi possível adicionar a pasta.');
});

test('a página do celular oferece pastas só com approval.relay e escapa rótulos', () => {
  const link = { id: '1'.repeat(8) + '-1111-4111-8111-111111111111', active: true, desktop_device_id: 'dev', name: 'PC', label: 'Cel' };
  const connection = (caps: string[]) => ({ id: 'c1', chat_id: 'ch1', device_id: 'dev', adapter_id: 'codex', instance_label: 'x', model: 'small',
    enabled: true, revoked_at: null, ready: true, busy: false, capabilities: caps });
  const folders = [{ id: '22222222-2222-4222-8222-222222222222', device_id: 'dev', label: '<b>Pasta</b>' }];
  const render = (caps: string[], list = folders) => mobilePage('/mobile?workspace=w', 'http://x', [link] as never, undefined,
    [connection(caps)] as never, undefined, null, list)('classic');
  const withRelay = render(['detect', 'approval.relay']);
  assert.match(withRelay, /<select name="folder">/);
  assert.match(withRelay, /Sem pasta \(só texto\)/);
  assert.match(withRelay, /&lt;b&gt;Pasta&lt;\/b&gt;/);
  assert.doesNotMatch(withRelay, /<b>Pasta<\/b>/);
  assert.doesNotMatch(render(['detect']), /name="folder"/);
  assert.doesNotMatch(render(['approval.relay'], []), /name="folder"/);
});
