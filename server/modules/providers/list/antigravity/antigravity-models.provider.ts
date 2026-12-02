import type { IProviderModels } from '@/shared/interfaces.js';
import type { ProviderCurrentActiveModel, ProviderModelsDefinition } from '@/shared/types.js';

import { antigravityModelCache } from './antigravity-model-cache.js';

export class AntigravityProviderModels implements IProviderModels {
  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    return antigravityModelCache.get();
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    return { model: antigravityModelCache.get().DEFAULT };
  }
}
