import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { claudeRateLimits } from '@/modules/providers/list/claude/claude-rate-limits.js';
import { ClaudeUsageUnsupportedError, findUsageMethod, readClaudeUsageViaSdk } from '@/modules/providers/list/claude/claude-usage.provider.js';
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

test('parseClaudeUsageResponse maps the known windows, per-model buckets and extra usage, ignoring unknown fields', () => {
  const parsed = parseClaudeUsageResponse({
    five_hour: { utilization: 23, utilization_precise: 22.6, resets_at: '2026-12-03T11:09:59.640433+00:00' },
    seven_day: { utilization: 28, resets_at: '2026-12-07T19:59:59.640461+00:00' },
    seven_day_opus: null,
    some_codename: { utilization: 99 },
    model_scoped: [{ display_name: 'Fable', utilization: 40, resets_at: '2026-12-07T19:59:59Z' }, { utilization: 5 }],
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1234, utilization: 24.68, currency: 'USD', decimal_places: 2 },
  });

  assert.deepEqual(parsed.windows, [
    { id: 'session', percent: 22.6, resetsAt: '2026-12-03T11:09:59.640Z', windowMinutes: 300 },
    { id: 'weekly', percent: 28, resetsAt: '2026-12-07T19:59:59.640Z', windowMinutes: 10_080 },
    { id: 'model:Fable', label: 'Fable', percent: 40, resetsAt: '2026-12-07T19:59:59.000Z', windowMinutes: 10_080 },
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

test('Claude usage reads limits through the SDK and counts each request once across files', async () => {
  await withHome(async (home) => {
    await mkdir(path.join(home, '.claude', 'projects', 'p1', 's2', 'subagents'), { recursive: true });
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

    let reads = 0;
    const service = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      getAuthMethod: async () => 'credentials_file',
      readClaudeUsage: async () => {
        reads += 1;
        return {
          subscription_type: 'max',
          rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 10, resets_at: '2026-12-03T14:00:00Z' } },
        };
      },
    });

    const usage = await service.getUsage('claude', { days: 7, tzOffsetMinutes: 0 });
    assert.equal(usage.plan, 'Max');
    assert.equal(usage.limits?.status, 'ok');
    assert.deepEqual(usage.limits?.windows.map((window) => [window.id, window.percent]), [['session', 10]]);
    assert.equal(reads, 1);

    assert.equal(usage.stats?.totals.requests, 3);
    assert.equal(usage.stats?.totals.sessions, 2);
    assert.equal(usage.stats?.daily.length, 7);
    assert.deepEqual(usage.stats?.daily.slice(-2).map((day) => [day.date, day.requests]), [['2026-12-02', 1], ['2026-12-03', 2]]);
    assert.deepEqual(usage.stats?.models.map((model) => [model.model, model.requests]), [['claude-opus-5-5', 2], ['claude-haiku-5-5', 1]]);

    // Limits are cached; a second read does not call the provider again.
    await service.getUsage('claude', { days: 7 });
    assert.equal(reads, 1);
  });
});

test('Claude limits are unavailable for an API key or a login without plan limits, and missing SDK support is reported', async () => {
  await withHome(async (home) => {
    const neverRead = async () => {
      throw new Error('should not start Claude');
    };
    const apiKey = createProviderUsageService({ getHomeDirectory: () => home, now: () => NOW, getAuthMethod: async () => 'api_key', readClaudeUsage: neverRead });
    assert.deepEqual([(await apiKey.getUsage('claude')).limits?.status, (await apiKey.getUsage('claude')).limits?.message], ['unavailable', 'api_key']);

    const noPlan = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      getAuthMethod: async () => 'environment',
      readClaudeUsage: async () => ({ subscription_type: null, rate_limits_available: false, rate_limits: null }),
    });
    const noPlanUsage = await noPlan.getUsage('claude');
    assert.equal(noPlanUsage.limits?.status, 'unavailable');
    assert.equal(noPlanUsage.limits?.message, 'no_subscription');

    const oldSdk = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      getAuthMethod: async () => 'credentials_file',
      readClaudeUsage: async () => {
        throw new ClaudeUsageUnsupportedError('no method');
      },
    });
    assert.equal((await oldSdk.getUsage('claude')).limits?.message, 'sdk_unsupported');
  });
});

test('windows seen in chat rate_limit_events are laid over the cached Claude limits', async () => {
  await withHome(async (home) => {
    claudeRateLimits.clear();
    let now = NOW;
    let reads = 0;
    const service = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => now,
      getAuthMethod: async () => 'credentials_file',
      readClaudeUsage: async () => {
        reads += 1;
        return {
          subscription_type: 'pro',
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 10, resets_at: '2026-12-03T14:00:00Z' },
            seven_day: { utilization: 20, resets_at: '2026-12-07T20:00:00Z' },
          },
        };
      },
    });
    await service.getUsage('claude', { days: 1 });

    // Older CLIs send only the limiting window; newer ones every window. Utilization is a fraction.
    claudeRateLimits.recordEvent({ rateLimitType: 'five_hour', utilization: 0.42, resetsAt: 1796306400 }, NOW + 1000);
    claudeRateLimits.recordEvent({ unifiedWindows: { seven_day: { utilization: 0.25, resetsAt: 1796673600 }, overage: { utilization: 1 } } }, NOW + 2000);
    now = NOW + 60_000;

    const usage = await service.getUsage('claude', { days: 1 });
    assert.equal(reads, 1);
    assert.deepEqual(usage.limits?.windows.map((window) => [window.id, window.percent, window.resetsAt]), [
      ['session', 42, new Date(1796306400 * 1000).toISOString()],
      ['weekly', 25, new Date(1796673600 * 1000).toISOString()],
    ]);
    assert.equal(usage.limits?.fetchedAt, new Date(NOW + 2000).toISOString());
    claudeRateLimits.clear();
  });
});

test('readClaudeUsageViaSdk asks the query for usage without sending a prompt and closes it', async () => {
  const seen: Array<Record<string, unknown>> = [];
  let closed = false;
  let prompted = false;
  class FakeQuery {
    close() {
      closed = true;
    }
    async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(options: { skipBehaviors?: boolean }) {
      return { options };
    }
  }
  const result = await readClaudeUsageViaSdk(({ prompt, options }) => {
    seen.push(options);
    void (async () => {
      for await (const _ of prompt) prompted = true;
    })();
    return new FakeQuery() as unknown as Record<string, unknown>;
  });
  assert.deepEqual(result, { options: { skipBehaviors: true } });
  assert.equal(closed, true);
  assert.equal(prompted, false);
  assert.equal(seen[0]?.strictMcpConfig, true);
  assert.deepEqual(seen[0]?.settingSources, []);
  assert.equal(seen[0]?.persistSession, false);

  // A renamed method is still found; none at all is reported as unsupported.
  class Renamed {
    async getUsage() {
      return 1;
    }
  }
  assert.ok(findUsageMethod(new Renamed() as unknown as Record<string, unknown>));
  await assert.rejects(
    readClaudeUsageViaSdk(() => ({}) as Record<string, unknown>),
    ClaudeUsageUnsupportedError,
  );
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

test('parseAntigravityUsage turns remaining fractions into used windows, shortest first', async () => {
  const { parseAntigravityUsage } = await import('@/modules/providers/services/provider-usage.service.js');
  const single = parseAntigravityUsage({
    groups: [{
      name: 'Gemini Models',
      buckets: [
        { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-09T05:59:04Z' },
        { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '2026-12-03T13:48:18Z' },
      ],
    }],
  });
  assert.deepEqual(single, [
    { id: 'session', percent: 0, resetsAt: '2026-12-03T13:48:18.000Z', windowMinutes: 300 },
    { id: 'weekly', percent: 25, resetsAt: '2026-12-09T05:59:04.000Z', windowMinutes: 10_080 },
  ]);

  // Several groups keep their names, since one "weekly" would be ambiguous.
  const several = parseAntigravityUsage({
    groups: [
      { name: 'Gemini', buckets: [{ id: 'g-5h', name: '5h', window: '5h', remaining_fraction: 0.5 }] },
      { name: 'Other', buckets: [{ id: 'o-5h', name: '5h', window: '5h', remaining_fraction: 0.9 }] },
    ],
  });
  assert.deepEqual(several.map((window) => [window.id, window.label, Math.round(window.percent)]), [
    ['Gemini:g-5h', 'Gemini · 5h', 50],
    ['Other:o-5h', 'Other · 5h', 10],
  ]);
});

test('readAntigravityUsage runs /usage and /credits in print mode and tolerates a failed /credits', async () => {
  const { readAntigravityUsage, parseAgyCommandOutput } = await import('@/modules/providers/list/antigravity/antigravity-usage.provider.js');
  const commands: string[] = [];
  const result = await readAntigravityUsage(async (command) => {
    commands.push(command);
    if (command === '/credits') throw new Error('offline');
    return `log line\n${JSON.stringify({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [] } } })}`;
  });
  assert.deepEqual(commands.sort(), ['/credits', '/usage']);
  assert.deepEqual(result, { usage: { groups: [] }, credits: null });

  assert.throws(() => parseAgyCommandOutput(JSON.stringify({ status: 'ERROR', response: 'Not signed in' }), '/usage'), /Not signed in/);
});

test('Antigravity usage reads limits, credits and per-turn tokens from CloudCLI ACP transcripts', async () => {
  await withHome(async (home) => {
    const dir = path.join(home, '.cloudcli', 'acp-sessions');
    await mkdir(dir, { recursive: true });
    const status = (id: string, budget: Record<string, number>, provider = 'antigravity') => JSON.stringify({
      kind: 'status', text: 'token_budget', sessionId: 'agy-1', provider, id, timestamp: '2026-12-03T09:00:00.000Z', tokenBudget: budget,
    });
    const file = path.join(dir, 'agy-1.jsonl');
    await writeFile(file, [
      // A context snapshot, not a turn.
      status('s0', { used: 10891, total: 1048576 }),
      status('s1', { used: 313170, total: 0, inputTokens: 47757, outputTokens: 4322, cacheReadTokens: 261091, cacheCreationTokens: 0 }),
      status('s2', { used: 10, total: 0, inputTokens: 5, outputTokens: 5 }, 'other-acp'),
    ].join('\n'));
    await utimes(file, new Date(NOW), new Date(NOW));

    const service = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      getAntigravityPlan: async () => 'Google AI Pro',
      readAntigravityUsage: async () => ({
        usage: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.6 }] }] },
        credits: { remaining_credits: 120 },
      }),
    });
    const usage = await service.getUsage('antigravity', { days: 1 });
    assert.equal(usage.supported, true);
    assert.equal(usage.plan, 'Google AI Pro');
    assert.equal(usage.limits?.credits, 120);
    assert.deepEqual(usage.limits?.windows.map((window) => [window.id, Math.round(window.percent)]), [['session', 40]]);
    assert.deepEqual(usage.stats?.totals, {
      inputTokens: 47757, outputTokens: 4322, cacheReadTokens: 261091, cacheCreationTokens: 0, requests: 1, sessions: 1,
    });

    const failing = createProviderUsageService({
      getHomeDirectory: () => home,
      now: () => NOW,
      getAntigravityPlan: async () => null,
      readAntigravityUsage: async () => {
        throw new Error('agy /usage failed: not signed in');
      },
    });
    const failed = await failing.getUsage('antigravity', { days: 1 });
    assert.equal(failed.limits?.status, 'error');
    assert.match(failed.limits?.message ?? '', /not signed in/);
  });
});
