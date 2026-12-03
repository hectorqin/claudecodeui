import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createProviderUsageService,
  parseClaudeUsageResponse,
  parseCodexRateLimits,
} from '@/modules/providers/services/provider-usage.service.js';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');

const claudeLine = (overrides: { id: string; requestId?: string; timestamp: string; model?: string; output?: number; sessionId?: string }) => JSON.stringify({
  type: 'assistant',
  timestamp: overrides.timestamp,
  sessionId: overrides.sessionId ?? 's1',
  requestId: overrides.requestId ?? `req-${overrides.id}`,
  message: {
    id: overrides.id,
    model: overrides.model ?? 'claude-opus-5-5',
    usage: {
      input_tokens: 10,
      output_tokens: overrides.output ?? 100,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
    },
  },
});

async function withHome(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(path.join(tmpdir(), 'provider-usage-'));
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test('parseClaudeUsageResponse maps the known windows and extra usage, ignoring unknown fields', () => {
  const parsed = parseClaudeUsageResponse({
    five_hour: { utilization: 23, utilization_precise: 22.6, resets_at: '2026-12-03T11:09:59.640433+00:00' },
    seven_day: { utilization: 28, resets_at: '2026-12-07T19:59:59.640461+00:00' },
    seven_day_opus: null,
    some_codename: { utilization: 99 },
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: 24.68, currency: 'USD', decimal_places: 2 },
  });

  assert.deepEqual(parsed.windows, [
    { id: 'session', percent: 22.6, resetsAt: '2026-12-03T11:09:59.640Z', windowMinutes: 300 },
    { id: 'weekly', percent: 28, resetsAt: '2026-12-07T19:59:59.640Z', windowMinutes: 10_080 },
  ]);
  assert.deepEqual(parsed.extra, { enabled: true, used: 12.34, limit: 50, currency: 'USD', percent: 24.68 });
});

test('parseCodexRateLimits reads primary/secondary windows with unix-second resets', () => {
  const parsed = parseCodexRateLimits({
    primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1796300000 },
    secondary: { usedPercent: 120, windowDurationMins: 10080, resetsAt: null },
    planType: 'plus',
  });
  assert.equal(parsed.plan, 'plus');
  assert.deepEqual(parsed.windows, [
    { id: 'primary', percent: 42, resetsAt: new Date(1796300000 * 1000).toISOString(), windowMinutes: 300 },
    { id: 'secondary', percent: 100, resetsAt: null, windowMinutes: 10080 },
  ]);
});

test('Claude usage reads limits with the OAuth token and counts each request once across files', async () => {
  await withHome(async (home) => {
    await mkdir(path.join(home, '.claude', 'projects', 'p1', 's2', 'subagents'), { recursive: true });
    await writeFile(path.join(home, '.claude', '.credentials.json'), JSON.stringify({
      claudeAiOauth: { accessToken: 'tok', expiresAt: NOW + 3_600_000, subscriptionType: 'max' },
    }));
    // A streamed reply repeats its usage on every line of the same message.
    await writeFile(path.join(home, '.claude', 'projects', 'p1', 's1.jsonl'), [
      claudeLine({ id: 'm1', timestamp: '2026-12-03T08:00:00.000Z' }),
      claudeLine({ id: 'm1', timestamp: '2026-12-03T08:00:00.000Z' }),
      claudeLine({ id: 'm2', timestamp: '2026-12-02T08:00:00.000Z', model: 'claude-haiku-5-5', output: 5 }),
      claudeLine({ id: 'old', timestamp: '2026-11-01T08:00:00.000Z' }),
      JSON.stringify({ type: 'user', message: { content: 'hi' } }),
      'not json',
    ].join('\n'));
    // A resumed session copies m1 into its own transcript.
    await writeFile(path.join(home, '.claude', 'projects', 'p1', 's2', 'subagents', 'a.jsonl'), [
      claudeLine({ id: 'm1', timestamp: '2026-12-03T08:00:00.000Z' }),
      claudeLine({ id: 'm3', timestamp: '2026-12-03T09:00:00.000Z', sessionId: 's2' }),
    ].join('\n'));

    const requests: Array<{ url: string; auth: string | null }> = [];
    const service = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      getAuthMethod: async () => 'credentials_file',
      fetch: (async (url: string, init?: RequestInit) => {
        requests.push({ url, auth: new Headers(init?.headers).get('authorization') });
        return new Response(JSON.stringify({ five_hour: { utilization: 10, resets_at: '2026-12-03T14:00:00Z' } }));
      }) as typeof fetch,
    });

    const usage = await service.getUsage('claude', { days: 7, tzOffsetMinutes: 0 });
    assert.equal(usage.plan, 'Max');
    assert.equal(usage.limits?.status, 'ok');
    assert.deepEqual(usage.limits?.windows.map((window) => [window.id, window.percent]), [['session', 10]]);
    assert.deepEqual(requests, [{ url: 'https://api.anthropic.com/api/oauth/usage', auth: 'Bearer tok' }]);

    assert.equal(usage.stats?.totals.requests, 3);
    assert.equal(usage.stats?.totals.sessions, 2);
    assert.equal(usage.stats?.daily.length, 7);
    assert.deepEqual(usage.stats?.daily.slice(-2).map((day) => [day.date, day.requests]), [['2026-12-02', 1], ['2026-12-03', 2]]);
    assert.deepEqual(usage.stats?.models.map((model) => [model.model, model.requests]), [['claude-opus-5-5', 2], ['claude-haiku-5-5', 1]]);

    // Limits are cached; a second read does not call the provider again.
    await service.getUsage('claude', { days: 7 });
    assert.equal(requests.length, 1);
  });
});

test('Claude limits are unavailable for an API key and wait for the CLI to renew an expired token', async () => {
  await withHome(async (home) => {
    await mkdir(path.join(home, '.claude'), { recursive: true });
    await writeFile(path.join(home, '.claude', '.credentials.json'), JSON.stringify({
      claudeAiOauth: { accessToken: 'tok', expiresAt: NOW - 1, refreshToken: 'r', subscriptionType: 'pro' },
    }));
    const fetchNever = (async () => {
      throw new Error('should not fetch');
    }) as typeof fetch;

    const apiKey = createProviderUsageService({ getHomeDirectory: () => home, now: () => NOW, getAuthMethod: async () => 'api_key', fetch: fetchNever });
    const keyUsage = await apiKey.getUsage('claude');
    assert.equal(keyUsage.limits?.status, 'unavailable');
    assert.equal(keyUsage.limits?.message, 'api_key');

    const expired = createProviderUsageService({ getHomeDirectory: () => home, now: () => NOW, getAuthMethod: async () => 'credentials_file', fetch: fetchNever });
    const expiredUsage = await expired.getUsage('claude');
    assert.equal(expiredUsage.limits?.status, 'error');
    assert.equal(expiredUsage.limits?.message, 'token_expired');
    assert.equal(expiredUsage.plan, 'Pro');
  });
});

test('Codex usage counts token_count events once and reports a non-ChatGPT login as unavailable', async () => {
  await withHome(async (home) => {
    const dir = path.join(home, '.codex', 'sessions', '2026', '12', '03');
    await mkdir(dir, { recursive: true });
    const tokenCount = (timestamp: string, total: number, input: number, cached: number, output: number) => JSON.stringify({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { total_tokens: total },
          last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output },
        },
      },
    });
    const file = path.join(dir, 'rollout.jsonl');
    await writeFile(file, [
      JSON.stringify({ timestamp: '2026-12-03T08:00:00Z', type: 'session_meta', payload: { id: 'thread-1' } }),
      JSON.stringify({ timestamp: '2026-12-03T08:00:00Z', type: 'turn_context', payload: { model: 'gpt-5.6-sol' } }),
      tokenCount('2026-12-03T08:00:01Z', 1100, 1000, 800, 100),
      tokenCount('2026-12-03T08:00:02Z', 1100, 1000, 800, 100),
      tokenCount('2026-12-03T08:00:05Z', 2300, 1150, 1000, 50),
    ].join('\n'));
    await utimes(file, new Date(NOW), new Date(NOW));

    const service = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      readCodexRateLimits: async () => ({
        account: { account: null, requiresOpenaiAuth: false },
        rateLimits: null,
        rateLimitsError: 'chatgpt authentication required to read rate limits',
      }),
    });

    const usage = await service.getUsage('codex', { days: 1 });
    assert.equal(usage.limits?.status, 'unavailable');
    assert.equal(usage.limits?.message, 'no_chatgpt');
    assert.deepEqual(usage.stats?.totals, {
      inputTokens: 350,
      outputTokens: 150,
      cacheReadTokens: 1800,
      cacheCreationTokens: 0,
      requests: 2,
      sessions: 1,
    });
    assert.equal(usage.stats?.models[0]?.model, 'gpt-5.6-sol');
  });
});

test('providers without a usage source report unsupported', async () => {
  const service = createProviderUsageService();
  assert.deepEqual(await service.getUsage('cursor'), { provider: 'cursor', supported: false, plan: null, limits: null, stats: null });
});
