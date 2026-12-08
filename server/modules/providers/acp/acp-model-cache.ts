import type { ProviderModelsDefinition } from '@/shared/types.js';

export type AcpModelCache = {
  get(): ProviderModelsDefinition;
  update(values: Array<{ value: string; label: string }>, selected?: string): void;
};

/**
 * ACP agents report their models from `session/new` (some also from a listing
 * command, see AcpProviderDefinition.listModels), so each ACP provider keeps
 * the last list it saw, starting from a built-in default.
 */
export function createAcpModelCache(initial: ProviderModelsDefinition): AcpModelCache {
  let models = initial;
  return {
    get: () => models,
    update(values, selected) {
      if (values.length === 0) return;
      // A listing command does not name the agent's current model: without a
      // selection the current default stays while it is still offered.
      const preferred = selected ?? models.DEFAULT;
      models = {
        OPTIONS: values,
        DEFAULT: preferred && values.some((entry) => entry.value === preferred) ? preferred : values[0]!.value,
      };
    },
  };
}
