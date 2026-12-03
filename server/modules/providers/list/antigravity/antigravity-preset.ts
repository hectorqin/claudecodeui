import { accessSync, constants } from 'node:fs';
import { access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { AcpProviderPreset } from '@/modules/providers/acp/acp-runtime.js';
import { isNewerVersion, probeCliVersion } from '@/shared/utils.js';

import { antigravityModelCache } from './antigravity-model-cache.js';

export const ANTIGRAVITY_MINIMUM_VERSION = '1.5.12';

type BinaryResolutionDependencies = {
  env?: NodeJS.ProcessEnv;
  homeDirectory?: string;
  isExecutable?: (filePath: string) => boolean;
};

export const resolveAntigravityBinary = (dependencies: BinaryResolutionDependencies = {}): string => {
  const env = dependencies.env ?? process.env;
  const configured = env.ANTIGRAVITY_BINARY_PATH?.trim() || env.AGY_BINARY_PATH?.trim();
  if (configured) return configured;

  const isExecutable = dependencies.isExecutable ?? ((filePath: string) => {
    try {
      accessSync(filePath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  const extensions = process.platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')
    : [''];
  const pathHasAgy = (env.PATH ?? '').split(path.delimiter).some((directory) =>
    directory && extensions.some((extension) => isExecutable(path.join(directory, `agy${extension.toLowerCase()}`))));
  if (pathHasAgy) return 'agy';

  const userBinary = path.join(dependencies.homeDirectory ?? os.homedir(), '.local', 'bin', 'agy');
  return isExecutable(userBinary) ? userBinary : 'agy';
};

export async function hasAntigravityCredential(): Promise<boolean> {
  try {
    await access(path.join(os.homedir(), '.gemini', 'antigravity-cli', 'antigravity-oauth-token'));
    return true;
  } catch {
    return false;
  }
}

export function assertAntigravityVersion(): void {
  const probe = probeCliVersion(resolveAntigravityBinary());
  if (!probe.installed || probe.exitCode !== 0 || !probe.version) {
    throw new Error('Antigravity CLI (agy) is not installed or did not report a version');
  }
  if (isNewerVersion(ANTIGRAVITY_MINIMUM_VERSION, probe.version)) {
    throw new Error(`Antigravity CLI ${ANTIGRAVITY_MINIMUM_VERSION} or newer is required (found ${probe.version})`);
  }
}

export const antigravityPreset: AcpProviderPreset = {
  provider: 'antigravity',
  command: resolveAntigravityBinary,
  args: ['acp'],
  minimumVersion: ANTIGRAVITY_MINIMUM_VERSION,
  updateModels: antigravityModelCache.update,
  async assertAvailable() {
    assertAntigravityVersion();
    // OAuth presence is reported by the auth endpoint, but absence must not
    // prevent API-key/agent-platform auth methods negotiated by initialize.
  },
  mapPermissionMode(mode) {
    if (mode === 'acceptEdits') return { modeId: 'accept-edits', autoApprove: false };
    if (mode === 'plan') return { modeId: 'plan', autoApprove: false };
    if (mode === 'bypassPermissions') return { modeId: 'default', autoApprove: true };
    return { modeId: 'default', autoApprove: false };
  },
  mapConfigOptions(model, effort) {
    const selectedModel = typeof model === 'string' && model !== 'default' ? model : undefined;
    const suffix = selectedModel?.match(/-(low|medium|high|xhigh)$/)?.[1];
    return {
      model: suffix ? selectedModel!.slice(0, -(suffix.length + 1)) : selectedModel,
      effort: typeof effort === 'string' && effort !== 'default' ? effort : suffix,
    };
  },
};
