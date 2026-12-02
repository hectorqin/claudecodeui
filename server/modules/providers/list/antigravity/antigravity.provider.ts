import { createAcpRuntime } from '@/modules/providers/acp/acp-runtime.js';
import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';

import { AntigravityProviderAuth } from './antigravity-auth.provider.js';
import { AntigravityMcpProvider } from './antigravity-mcp.provider.js';
import { AntigravityProviderModels } from './antigravity-models.provider.js';
import { antigravityPreset } from './antigravity-preset.js';
import { AntigravitySessionSynchronizer } from './antigravity-session-synchronizer.provider.js';
import { AntigravitySessionsProvider } from './antigravity-sessions.provider.js';
import { AntigravitySkillsProvider } from './antigravity-skills.provider.js';

export class AntigravityProvider extends AbstractProvider {
  readonly runtime = createAcpRuntime(antigravityPreset);
  readonly models = new AntigravityProviderModels();
  readonly mcp = new AntigravityMcpProvider();
  readonly auth = new AntigravityProviderAuth();
  readonly skills = new AntigravitySkillsProvider();
  readonly sessions = new AntigravitySessionsProvider();
  readonly sessionSynchronizer = new AntigravitySessionSynchronizer();
  constructor() { super('antigravity'); }
}
