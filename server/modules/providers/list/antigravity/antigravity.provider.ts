import { listModelsFromCli } from '@/modules/providers/acp/acp-cli-models.js';
import { AcpProvider, type AcpProviderDefinition } from '@/modules/providers/acp/acp-provider.js';

import { antigravityAccountProbe } from './antigravity-account.js';
import { antigravityModelCache } from './antigravity-model-cache.js';
import { antigravityPreset, resolveAntigravityBinary } from './antigravity-preset.js';

export const antigravityDefinition: AcpProviderDefinition = {
  preset: antigravityPreset,
  label: 'Antigravity CLI',
  models: antigravityModelCache,
  // `agy models` prints `<id>\t<label>` lines for the signed-in account (about 1.5 s).
  listModels: () => listModelsFromCli(resolveAntigravityBinary(), ['models']),
  account: antigravityAccountProbe,
  authMethod: 'agy',
  mcpConfig: ['.gemini', 'config', 'mcp_config.json'],
  skillDirs: { project: ['.agents', 'skills'], user: ['.agents', 'skills'] },
};

export class AntigravityProvider extends AcpProvider {
  constructor() { super(antigravityDefinition); }
}
