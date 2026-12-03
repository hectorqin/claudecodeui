import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, type ChildProcess } from 'node:child_process';

import spawn from 'cross-spawn';

import { AcpJsonRpcClient } from '@/modules/providers/acp/acp-json-rpc.client.js';
import { extractAcpModels } from '@/modules/providers/acp/acp-runtime.js';
import type { AcpSessionResult } from '@/modules/providers/acp/acp.types.js';

import { antigravityPreset } from './antigravity-preset.js';

/**
 * Whether agy is signed in. agy keeps its OAuth token in the OS keyring when
 * one answers and only falls back to a file, so no path on disk says whether
 * it is signed in. The one reliable check is the agent itself: `session/new`
 * succeeds (and names the account tier) only for a signed-in agent. Creating a
 * session runs no model turn, so the check costs no quota.
 *
 * agy saves every session as a conversation, even one that never ran a turn,
 * and `session/close` does not remove it. The probe's session is therefore
 * deleted with `agy conversations clean` once the agent has exited, or each
 * probe would leave an empty "(untitled)" conversation behind.
 */
export type AntigravityAccount = {
  authenticated: boolean;
  /** Plan name from `session/new` `_meta.antigravity.tier.name`, e.g. "Google AI Pro". */
  tier: string | null;
  error: string | null;
};

type ProbeDependencies = {
  spawnProcess?: (command: string, args: string[], options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdio: ['pipe', 'pipe', 'pipe'];
  }) => ChildProcess;
  now?: () => number;
  timeoutMs?: number;
  /** Deletes one saved agy conversation by id. */
  deleteConversation?: (conversationId: string) => Promise<void>;
};

const deleteAgyConversation = (conversationId: string): Promise<void> => new Promise((resolve, reject) => {
  execFile(
    antigravityPreset.command(),
    ['conversations', 'clean', '--yes', conversationId],
    { timeout: 15_000, env: process.env },
    (error) => (error ? reject(error) : resolve()),
  );
});

/** Resolves once the child has exited, or after `ms` if it never says so. */
const waitForExit = (child: ChildProcess, ms: number): Promise<void> => new Promise((resolve) => {
  if (child.exitCode !== null && child.exitCode !== undefined) {
    resolve();
    return;
  }
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
  child.once('exit', () => {
    clearTimeout(timer);
    resolve();
  });
});

/** A signed-in result stays good for a while; a signed-out one is retried soon so a fresh login shows up quickly. */
const SIGNED_IN_TTL_MS = 5 * 60_000;
const SIGNED_OUT_TTL_MS = 15_000;

let cached: { value: AntigravityAccount; at: number } | null = null;
let inflight: Promise<AntigravityAccount> | null = null;

const NOT_SIGNED_IN = /not (logged|signed) in|authenticat|auth_required|login/i;

async function runProbe(dependencies: ProbeDependencies): Promise<AntigravityAccount> {
  const timeoutMs = dependencies.timeoutMs ?? 30_000;
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-agy-probe-'));
  const child = (dependencies.spawnProcess ?? spawn)(antigravityPreset.command(), antigravityPreset.args, {
    cwd,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr?.on('data', () => undefined);
  const client = new AcpJsonRpcClient(child);
  // The agent may ask the client things while it starts; a probe answers none of them.
  client.on('request', (message: { id?: string | number; method?: string }) => {
    if (message.id !== undefined) client.respondError(message.id, -32601, `Not supported: ${message.method ?? ''}`);
  });
  let probeSessionId: string | null = null;
  try {
    const init = await client.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cloudcli-account-probe', version: '1' },
    }, timeoutMs) as { agentCapabilities?: { sessionCapabilities?: { close?: unknown } } };
    const session = await client.call('session/new', { cwd, mcpServers: [] }, timeoutMs) as AcpSessionResult & {
      _meta?: { antigravity?: { tier?: { name?: unknown } } };
    };
    probeSessionId = typeof session.sessionId === 'string' && session.sessionId ? session.sessionId : null;
    extractAcpModels(session, antigravityPreset);
    const tierName = session._meta?.antigravity?.tier?.name;
    if (session.sessionId && init.agentCapabilities?.sessionCapabilities?.close) {
      await client.call('session/close', { sessionId: session.sessionId }, 5_000).catch(() => undefined);
    }
    return { authenticated: Boolean(session.sessionId), tier: typeof tierName === 'string' ? tierName : null, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      authenticated: false,
      tier: null,
      error: NOT_SIGNED_IN.test(message) ? 'Not signed in; run agy and sign in first' : message,
    };
  } finally {
    client.close();
    const exited = waitForExit(child, 3_000);
    child.kill();
    await exited;
    if (probeSessionId) {
      // Best effort: a conversation left behind is clutter, not a failed probe.
      await (dependencies.deleteConversation ?? deleteAgyConversation)(probeSessionId).catch(() => undefined);
    }
    await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Probes agy's sign-in through ACP, cached, with concurrent callers sharing one probe. */
export async function getAntigravityAccount(
  options: { force?: boolean } = {},
  dependencies: ProbeDependencies = {},
): Promise<AntigravityAccount> {
  const now = (dependencies.now ?? Date.now)();
  if (!options.force && cached) {
    const ttl = cached.value.authenticated ? SIGNED_IN_TTL_MS : SIGNED_OUT_TTL_MS;
    if (now - cached.at < ttl) return cached.value;
  }
  inflight ??= runProbe(dependencies)
    .then((value) => {
      cached = { value, at: (dependencies.now ?? Date.now)() };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Test hook. */
export function resetAntigravityAccountCache(): void {
  cached = null;
  inflight = null;
}
