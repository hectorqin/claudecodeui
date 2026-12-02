import type { ProviderModelsDefinition } from '@/shared/types.js';

let models: ProviderModelsDefinition = {
  OPTIONS: [{ value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (high)' }],
  DEFAULT: 'gemini-4-hydrogen-high',
};

export const antigravityModelCache = {
  get(): ProviderModelsDefinition {
    return models;
  },
  update(values: Array<{ value: string; label: string }>, selected?: string): void {
    if (values.length === 0) return;
    models = {
      OPTIONS: values,
      DEFAULT: selected && values.some((entry) => entry.value === selected) ? selected : values[0]!.value,
    };
  },
};
