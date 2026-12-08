import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import TOML from '@iarna/toml';

import { createCodexProcessEnv, resolveCodexCli } from '@/modules/providers/list/codex/codex-cli.js';
import { CachedModelListing } from '@/modules/providers/shared/models/cached-model-listing.js';
import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

/** Curated Codex catalog shipped as immutable CloudCLI defaults. */
export const CODEX_PREDEFINED_MODELS: ProviderModelsDefinition = {
  // Chats run the bundled `@openai/codex` CLI (or the user's own Codex when it
  // is newer), which takes model metadata from its own bundled catalog
  // (`codex debug models --bundled`), from a slug-prefix match against that
  // catalog, or (signed in to ChatGPT) from OpenAI's remote catalog; anything
  // else runs on fallback metadata. So every entry must be one of the bundled
  // catalog's exact slugs, which codex-models.test.ts checks.
  OPTIONS: [
    {
      value: 'gpt-6-astra',
      label: 'GPT-6 Astra',
      description: 'Our most capable model for complex, demanding work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-sol',
      label: 'GPT-6.1 Sol',
      description: 'Latest workhorse model for coding and everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6.1-terra',
      label: 'GPT-6.1 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-sol',
      label: 'GPT-6 Sol',
      description: 'Workhorse model for coding and everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-6-luna',
      label: 'GPT-6 Luna',
      description: 'Fast and affordable model for easier tasks.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'gpt-5.6-sol',
      label: 'GPT-5.6 Sol',
      description: 'Latest frontier agentic coding model.',
      effort: {
        default: 'low',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-terra',
      label: 'GPT-5.6 Terra',
      description: 'Balanced agentic coding model for everyday work.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
          { value: 'ultra' },
        ],
      },
    },
    {
      value: 'gpt-5.6-luna',
      label: 'GPT-5.6 Luna',
      description: 'Fast and affordable agentic coding model.',
      effort: {
        default: 'medium',
        values: [
          { value: 'low' },
          { value: 'medium' },
          { value: 'high' },
          { value: 'xhigh' },
          { value: 'max' },
        ],
      },
    },
    {
      value: 'gpt-5.5',
      label: 'GPT-5.5',
      description: 'Frontier model for complex coding, research, and real-world work.',
      effort: {
        default: 'medium',
        values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    },
  ],
  DEFAULT: 'gpt-5.6-sol',
};

const CODEX_CONFIG_PATH = path.join(os.homedir(), '.codex', 'config.toml');

/** How long `codex debug models` may take before the curated catalog stands in. */
const CODEX_MODELS_TIMEOUT_MS = 15_000;
const CODEX_MODEL_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/**
 * Turns `codex debug models` JSON into picker options: the models Codex's own
 * picker lists (`visibility: "list"`), in its priority order, with their
 * reasoning levels. The output is untrusted: malformed entries are dropped.
 */
export function parseCodexModelCatalog(stdout: string): ProviderModelOption[] {
  const parsed = readObjectRecord(JSON.parse(stdout));
  const models = Array.isArray(parsed?.models) ? parsed.models : [];
  const listed: Array<{ priority: number; option: ProviderModelOption }> = [];
  for (const raw of models) {
    const model = readObjectRecord(raw);
    const slug = readOptionalString(model?.slug);
    if (!model || !slug || !CODEX_MODEL_SLUG_PATTERN.test(slug) || model.visibility !== 'list') continue;
    if (listed.some((entry) => entry.option.value === slug)) continue;
    const levels = (Array.isArray(model.supported_reasoning_levels) ? model.supported_reasoning_levels : [])
      .map((level) => readOptionalString(readObjectRecord(level)?.effort))
      .filter((level): level is string => Boolean(level));
    const defaultLevel = readOptionalString(model.default_reasoning_level);
    const description = readOptionalString(model.description);
    listed.push({
      priority: typeof model.priority === 'number' ? model.priority : Number.MAX_SAFE_INTEGER,
      option: {
        value: slug,
        label: readOptionalString(model.display_name) ?? slug,
        ...(description ? { description } : {}),
        ...(levels.length > 0 ? {
          effort: {
            ...(defaultLevel && levels.includes(defaultLevel) ? { default: defaultLevel } : {}),
            values: levels.map((value) => ({ value })),
          },
        } : {}),
      },
    });
  }
  return listed.sort((a, b) => a.priority - b.priority).map((entry) => entry.option);
}

/**
 * Reads the model catalog of the Codex install chats run (see resolveCodexCli).
 * Signed in to ChatGPT, `codex debug models` returns the account's remote
 * catalog, which lists models newer than the curated one below; otherwise the
 * CLI's bundled one. Any failure yields [], so the curated catalog stands in.
 */
const readInstalledCodexModels = (): Promise<ProviderModelOption[]> => {
  const cli = resolveCodexCli();
  if (!cli) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(cli.command, [...cli.commandArgs, 'debug', 'models'], {
      env: createCodexProcessEnv(cli),
      timeout: CODEX_MODELS_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      shell: false,
    }, (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      try {
        resolve(parseCodexModelCatalog(String(stdout)));
      } catch {
        resolve([]);
      }
    });
  });
};

/**
 * Provider registry model adapter for Codex models and active config. The
 * picker shows the installed CLI's catalog when it can be read, and the
 * curated catalog otherwise.
 */
export class CodexProviderModels implements IProviderModels {
  private readonly listing: CachedModelListing<ProviderModelOption>;

  constructor(
    readModels: () => Promise<ProviderModelOption[]> = readInstalledCodexModels,
    now: () => number = Date.now,
  ) {
    this.listing = new CachedModelListing(readModels, now);
  }

  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    const listed = await this.listing.read();
    if (!listed) return CODEX_PREDEFINED_MODELS;
    // The curated default stays while the CLI still lists it; else Codex's top model.
    const DEFAULT = listed.some((option) => option.value === CODEX_PREDEFINED_MODELS.DEFAULT)
      ? CODEX_PREDEFINED_MODELS.DEFAULT
      : listed[0]!.value;
    return { OPTIONS: listed, DEFAULT };
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    try {
      const raw = await readFile(CODEX_CONFIG_PATH, 'utf8');
      const parsed = readObjectRecord(TOML.parse(raw));
      const model = readOptionalString(parsed?.model);
      if (!model) {
        return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
      }

      return {
        model,
      };
    } catch {
      return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
    }
  }
}
