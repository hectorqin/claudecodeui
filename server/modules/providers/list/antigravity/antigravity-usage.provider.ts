import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { resolveAntigravityBinary } from '@/modules/providers/list/antigravity/antigravity-preset.js';

/**
 * Reads Antigravity's plan limits with agy's own read-only slash commands in
 * print mode: `agy -p /usage --output-format json` (per-group 5-hour and
 * weekly buckets, as a remaining fraction) and `/credits` (AI credit
 * balance). agy answers these itself without a model turn (`num_turns: 0`, no
 * tokens, no conversation saved), and uses its own stored sign-in.
 *
 * Run from an empty temporary directory so agy has no workspace to pick up.
 */

const COMMAND_TIMEOUT_MS = 30_000;

export type AntigravityUsageCommand = { name: string; data: unknown };

type RunCommand = (slashCommand: string, cwd: string) => Promise<string>;

const runAgy: RunCommand = (slashCommand, cwd) => new Promise((resolve, reject) => {
  execFile(
    resolveAntigravityBinary(),
    ['-p', slashCommand, '--output-format', 'json'],
    { cwd, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: process.env },
    (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`agy ${slashCommand} failed: ${(stderr || error.message).trim().split('\n').slice(-1)[0]}`));
        return;
      }
      resolve(stdout);
    },
  );
});

/** The `command` object of agy's JSON print output, or an error naming why there is none. */
export function parseAgyCommandOutput(stdout: string, slashCommand: string): AntigravityUsageCommand {
  // Anything agy logs before the JSON document is not part of it.
  const start = stdout.indexOf('{');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(start >= 0 ? stdout.slice(start) : stdout) as Record<string, unknown>;
  } catch {
    throw new Error(`agy ${slashCommand} did not print JSON`);
  }
  const command = parsed.command as Record<string, unknown> | undefined;
  if (parsed.status !== 'SUCCESS' || !command || typeof command !== 'object') {
    const response = typeof parsed.response === 'string' ? parsed.response.trim() : '';
    throw new Error(response || `agy ${slashCommand} reported ${String(parsed.status ?? 'no result')}`);
  }
  return { name: String(command.name ?? ''), data: command.data };
}

/** Runs `/usage` and `/credits`. A failed `/credits` leaves `credits` null rather than failing the read. */
export async function readAntigravityUsage(run: RunCommand = runAgy): Promise<{ usage: unknown; credits: unknown }> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-agy-usage-'));
  try {
    const [usage, credits] = await Promise.all([
      run('/usage', cwd).then((stdout) => parseAgyCommandOutput(stdout, '/usage').data),
      run('/credits', cwd).then((stdout) => parseAgyCommandOutput(stdout, '/credits').data).catch(() => null),
    ]);
    return { usage, credits };
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}
