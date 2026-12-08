import { execFile } from 'node:child_process';

export type AcpModelEntry = { value: string; label: string };

/** How long a model-listing CLI may run before the cached list stands in. */
export const ACP_CLI_MODELS_TIMEOUT_MS = 15_000;

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/;

/**
 * Parses `<id>\t<label>` lines (the `agy models` layout). The output is
 * untrusted: lines without a plausible model id are dropped, and a missing
 * label falls back to the id.
 */
export function parseTabSeparatedModels(output: string): AcpModelEntry[] {
  const models: AcpModelEntry[] = [];
  for (const line of output.split(/\r?\n/)) {
    const [rawId, ...rest] = line.split('\t');
    const value = rawId?.trim() ?? '';
    if (!MODEL_ID_PATTERN.test(value) || models.some((entry) => entry.value === value)) continue;
    models.push({ value, label: rest.join('\t').trim() || value });
  }
  return models;
}

/**
 * Runs an agent's model-listing command without a shell and parses its
 * stdout. Any failure (missing CLI, non-zero exit, timeout) yields an empty
 * list, so the caller keeps whatever it already had.
 */
export function listModelsFromCli(
  command: string,
  args: string[],
  parse: (stdout: string) => AcpModelEntry[] = parseTabSeparatedModels,
  timeoutMs = ACP_CLI_MODELS_TIMEOUT_MS,
): Promise<AcpModelEntry[]> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, shell: false }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      try {
        resolve(parse(String(stdout)));
      } catch {
        resolve([]);
      }
    });
  });
}
