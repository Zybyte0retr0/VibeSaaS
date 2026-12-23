import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testArguments } from '../scripts/test-arguments.mjs';

const GB = 2 ** 30;

test('a suíte limita os processos conforme núcleos e memória, e aceita ajuste sem perder a lista de arquivos', () => {
  assert.deepEqual(testArguments([], 16, 16 * GB), ['--test-concurrency=4', 'tests/*.test.ts']);
  assert.deepEqual(testArguments([], 16, 8 * GB), ['--test-concurrency=2', 'tests/*.test.ts']);
  assert.deepEqual(testArguments([], 4, 15.6 * GB), ['--test-concurrency=2', 'tests/*.test.ts']);
  assert.deepEqual(testArguments([], 1, 2 * GB), ['--test-concurrency=1', 'tests/*.test.ts']);
  assert.deepEqual(testArguments(['--test-concurrency=8'], 4, 8 * GB), ['--test-concurrency=8', 'tests/*.test.ts']);
  assert.deepEqual(testArguments(['tests/qr.test.ts'], 4, 8 * GB), ['--test-concurrency=2', 'tests/qr.test.ts']);
});
