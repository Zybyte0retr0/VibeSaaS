import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const { inspectCodex, inspectClaude } = await import(pathToFileURL(resolve('scripts/provider-contracts.mjs')).href);
const entries = (...methods: string[]) => ({
  oneOf: methods.map(method => ({ properties: { method: { enum: [method] } } }))
});

test('Codex contract distinguishes an interrupt schema from an account connection', () => {
  const schemas = {
    ClientRequest: entries('initialize', 'thread/start', 'thread/resume', 'turn/start', 'turn/interrupt'),
    ServerNotification: entries('item/agentMessage/delta', 'turn/completed'),
    ServerRequest: entries('item/commandExecution/requestApproval')
  };
  assert.equal(inspectCodex(schemas).status, 'contract-only');
  assert.deepEqual(inspectCodex({ ...schemas, ServerRequest: entries('turn/start') }).missing,
    ['ServerRequest:item/commandExecution/requestApproval']);
});

test('Claude contract requires exported declarations rather than names in comments', () => {
  const declaration = `
    export declare function query(): Query;
    export interface Query { interrupt(): void; supportedModels(): string[]; }
    export type Options = { abortController?: object; canUseTool?: Function; includePartialMessages?: boolean; resume?: string };
    export type SDKPartialAssistantMessage = { content: string };
  `;
  assert.equal(inspectClaude(declaration).status, 'contract-only');
  assert.deepEqual(inspectClaude(declaration.replace('interrupt(): void;', '// interrupt()\n')).missing, ['Query.interrupt']);
});
