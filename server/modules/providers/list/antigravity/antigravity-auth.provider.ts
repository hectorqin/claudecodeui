import type { IProviderAuth } from '@/shared/interfaces.js';
import type { CliVersionProbe, ProviderAuthStatus } from '@/shared/types.js';
import { isNewerVersion, probeCliVersion } from '@/shared/utils.js';

import { getAntigravityAccount } from './antigravity-account.js';
import { ANTIGRAVITY_MINIMUM_VERSION, resolveAntigravityBinary } from './antigravity-preset.js';

export class AntigravityProviderAuth implements IProviderAuth {
  checkInstalled(): CliVersionProbe {
    return probeCliVersion(resolveAntigravityBinary());
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const { installed, exitCode, version: installedVersion } = this.checkInstalled();
    const versionSupported = Boolean(installedVersion && !isNewerVersion(ANTIGRAVITY_MINIMUM_VERSION, installedVersion));
    if (!installed || exitCode !== 0 || !versionSupported) {
      return {
        provider: 'antigravity', installed, installedVersion, authenticated: false, email: null, method: null,
        error: !installed || exitCode !== 0
          ? 'Antigravity CLI is not installed'
          : `Antigravity CLI ${ANTIGRAVITY_MINIMUM_VERSION} or newer is required`,
      };
    }
    // agy keeps its token in the OS keyring when it can, so ask the agent itself.
    const account = await getAntigravityAccount();
    return {
      provider: 'antigravity', installed, installedVersion,
      authenticated: account.authenticated,
      // agy does not report the account email over ACP; the plan name is the closest identity it gives.
      email: account.tier,
      method: account.authenticated ? 'agy' : null,
      ...(account.authenticated ? {} : { error: account.error ?? 'Not signed in; run agy and sign in first' }),
    };
  }
}
