import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import type { ChildProcess } from 'node:child_process';

import { AcpJsonRpcClient } from '@/modules/providers/acp/acp-json-rpc.client.js';
import { normalizeAcpUpdate } from '@/modules/providers/acp/acp-runtime.js';
import { antigravityPreset } from '@/modules/providers/list/antigravity/antigravity-preset.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/antigravity-acp.ndjson', import.meta.url));

function fakeChild() {
  const child = new EventEmitter() as ChildProcess;
  Object.assign(child, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  return child;
}

test('ACP JSON-RPC client correlates responses and exposes agent requests', async () => {
  const child = fakeChild();
  const client = new AcpJsonRpcClient(child);
  const outbound: string[] = [];
  const stdout = child.stdout as PassThrough;
  child.stdin!.on('data', (chunk) => outbound.push(String(chunk)));

  const resultPromise = client.call('initialize', { protocolVersion: 1 });
  await new Promise((resolve) => setImmediate(resolve));
  const request = JSON.parse(outbound.join('').trim()) as { id: number };
  stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { ok: true } })}\n`);
  assert.deepEqual(await resultPromise, { ok: true });

  const incoming = new Promise((resolve) => client.once('request', resolve));
  stdout.write('{"jsonrpc":"2.0","id":9,"method":"session/request_permission","params":{}}\n');
  assert.equal((await incoming as { method: string }).method, 'session/request_permission');
  client.close();
});

test('recorded Antigravity ACP frames normalize into CloudCLI events', async () => {
  const frames = (await readFile(FIXTURE, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const updates = frames
    .filter((frame) => frame.method === 'session/update')
    .flatMap((frame) => normalizeAcpUpdate('antigravity', 'app-session', frame.params.update));

  assert.deepEqual(updates.map((event) => event.kind), [
    'thinking', 'tool_use', 'tool_result', 'stream_delta', 'status', 'status',
  ]);
  assert.equal(updates[1]?.toolName, 'Run write_file?');
  assert.equal(updates[2]?.toolResult?.isError, false);
  assert.deepEqual(updates[4]?.tokenBudget, {
    used: 4096,
    total: 1048576,
    inputTokens: 4096,
    outputTokens: 0,
    breakdown: { input: 4096, output: 0 },
  });
});

test('Antigravity permission modes map to ACP modes without a yolo mode', () => {
  assert.deepEqual(antigravityPreset.mapPermissionMode('default'), { modeId: 'default', autoApprove: false });
  assert.deepEqual(antigravityPreset.mapPermissionMode('acceptEdits'), { modeId: 'accept-edits', autoApprove: false });
  assert.deepEqual(antigravityPreset.mapPermissionMode('plan'), { modeId: 'plan', autoApprove: false });
  assert.deepEqual(antigravityPreset.mapPermissionMode('bypassPermissions'), { modeId: 'default', autoApprove: true });
  assert.deepEqual(antigravityPreset.mapConfigOptions?.('gemini-4-hydrogen-xhigh', undefined), {
    model: 'gemini-4-hydrogen', effort: 'xhigh',
  });
  assert.deepEqual(antigravityPreset.mapConfigOptions?.('gemini-4-hydrogen-high', 'low'), {
    model: 'gemini-4-hydrogen', effort: 'low',
  });
});
