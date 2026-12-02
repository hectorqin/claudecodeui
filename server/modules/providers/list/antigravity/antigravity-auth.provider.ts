import type { IProviderAuth } from '@/shared/interfaces.js';
import type { CliVersionProbe, ProviderAuthStatus } from '@/shared/types.js';
import { isNewerVersion, probeCliVersion } from '@/shared/utils.js';

import {
  ANTIGRAVITY_MINIMUM_VERSION,
  hasAntigravityCredential,
  resolveAntigravityBinary,
} from './antigravity-preset.js';

export class AntigravityProviderAuth implements IProviderAuth {
  checkInstalled(): CliVersionProbe {
    return probeCliVersion(resolveAntigravityBinary());
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const { installed, exitCode, version: installedVersion } = this.checkInstalled();
    const versionSupported = Boolean(installedVersion && !isNewerVersion(ANTIGRAVITY_MINIMUM_VERSION, installedVersion));
    const authenticated = installed && exitCode === 0 && versionSupported && await hasAntigravityCredential();
    return {
      provider: 'antigravity', installed, installedVersion, authenticated,
      email: null,
      method: authenticated ? 'credentials_file' : null,
      error: !installed
        ? 'Antigravity CLI is not installed'
        : !versionSupported
          ? `Antigravity CLI ${ANTIGRAVITY_MINIMUM_VERSION} or newer is required`
          : authenticated ? undefined : 'Not authenticated; run agy and sign in first',
    };
  }
}
