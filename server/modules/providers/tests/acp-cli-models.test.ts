import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  listModelsFromCli,
  parseTabSeparatedModels,
  type AcpModelEntry,
} from '@/modules/providers/acp/acp-cli-models.js';
import { createAcpModelCache } from '@/modules/providers/acp/acp-model-cache.js';
import { AcpProviderModels } from '@/modules/providers/acp/acp-provider.js';
import {
  MODEL_LISTING_CACHE_TTL_MS,
  MODEL_LISTING_EMPTY_CACHE_TTL_MS,
} from '@/modules/providers/shared/models/cached-model-listing.js';

const initial = () => createAcpModelCache({ OPTIONS: [{ value: 'base-high', label: 'Base (High)' }], DEFAULT: 'base-high' });
const LISTED: AcpModelEntry[] = [
  { value: 'neon-high', label: 'Neon (High)' },
  { value: 'base-high', label: 'Base (High)' },
];

test('parseTabSeparatedModels reads id/label lines and drops noise and duplicates', () => {
  const output = [
    '⠋ Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-neon-high\tDuplicate',
    'bare-id',
    '',
    '; rm -rf /\tEvil',
  ].join('\n');
  assert.deepEqual(parseTabSeparatedModels(output), [
    { value: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { value: 'bare-id', label: 'bare-id' },
  ]);
});

test('listModelsFromCli parses stdout and yields [] when the command fails or is missing', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-cli-models-'));
  try {
    const ok = path.join(dir, 'ok.sh');
    await fs.writeFile(ok, '#!/bin/sh\nprintf "m-1\\tModel 1\\n" ; echo noise >&2\n', { mode: 0o755 });
    const bad = path.join(dir, 'bad.sh');
    await fs.writeFile(bad, '#!/bin/sh\nprintf "m-1\\tModel 1\\n"; exit 3\n', { mode: 0o755 });
    assert.deepEqual(await listModelsFromCli(ok, []), [{ value: 'm-1', label: 'Model 1' }]);
    assert.deepEqual(await listModelsFromCli(bad, []), []);
    assert.deepEqual(await listModelsFromCli(path.join(dir, 'missing'), []), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('AcpProviderModels waits for the first listing, keeping the current default', async () => {
  let calls = 0;
  const models = new AcpProviderModels(initial(), async () => { calls += 1; return LISTED; });
  const [a, b] = await Promise.all([models.getSupportedModels(), models.getSupportedModels()]);
  assert.equal(calls, 1, 'concurrent first reads share one listing');
  assert.deepEqual(a.OPTIONS.map((o) => o.value), ['neon-high', 'base-high']);
  assert.equal(a.DEFAULT, 'base-high');
  assert.deepEqual(b, a);
  assert.equal((await models.getCurrentActiveModel()).model, 'base-high');
});

test('AcpProviderModels serves the cache and refreshes in the background once stale', async () => {
  let now = 0;
  let calls = 0;
  let next: AcpModelEntry[] = LISTED;
  const models = new AcpProviderModels(initial(), async () => { calls += 1; return next; }, () => now);
  await models.getSupportedModels();
  now = MODEL_LISTING_CACHE_TTL_MS - 1;
  await models.getSupportedModels();
  assert.equal(calls, 1);

  now = MODEL_LISTING_CACHE_TTL_MS;
  next = [{ value: 'carbon-low', label: 'Carbon (Low)' }];
  const stale = await models.getSupportedModels();
  assert.equal(calls, 2);
  assert.deepEqual(stale.OPTIONS.map((o) => o.value), ['neon-high', 'base-high'], 'stale read is served at once');
  await new Promise((resolve) => setImmediate(resolve));
  const fresh = await models.getSupportedModels();
  assert.deepEqual(fresh.OPTIONS.map((o) => o.value), ['carbon-low']);
  assert.equal(fresh.DEFAULT, 'carbon-low', 'a default no longer offered falls back to the first model');
});

test('AcpProviderModels keeps the cache on an empty or failed listing and retries sooner', async () => {
  let now = 0;
  let calls = 0;
  const models = new AcpProviderModels(initial(), async () => {
    calls += 1;
    if (calls === 1) throw new Error('boom');
    return [];
  }, () => now);
  assert.deepEqual((await models.getSupportedModels()).OPTIONS.map((o) => o.value), ['base-high']);
  now = MODEL_LISTING_EMPTY_CACHE_TTL_MS;
  await models.getSupportedModels();
  assert.equal(calls, 2);
});

test('AcpProviderModels without a lister serves the session/new cache as before', async () => {
  const cache = initial();
  const models = new AcpProviderModels(cache);
  cache.update(LISTED, 'neon-high');
  const result = await models.getSupportedModels();
  assert.equal(result.DEFAULT, 'neon-high');
});
