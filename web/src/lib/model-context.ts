import { BUILTIN_PROVIDER_CATALOG } from "./provider-catalog";

type ConfigRecord = Record<string, unknown>;

export interface ModelContextSelection {
  model: string;
  provider?: string;
  providerName?: string;
  contextWindow?: number;
}

function asRecord(value: unknown): ConfigRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as ConfigRecord
    : {};
}

function positiveNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function normalizeProviderId(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/^custom:/i, "")
    .toLowerCase();
}

function providerMatches(
  entry: ConfigRecord,
  entryKey: string,
  selection: ModelContextSelection,
): boolean {
  const providerCandidates = [
    selection.provider,
    selection.providerName,
  ]
    .map(normalizeProviderId)
    .filter(Boolean);

  if (!providerCandidates.length) return true;

  const entryCandidates = [
    entryKey,
    entry.id,
    entry.slug,
    entry.name,
    entry.provider,
  ]
    .map(normalizeProviderId)
    .filter(Boolean);

  return providerCandidates.some((candidate) => entryCandidates.includes(candidate));
}

function modelContextFromModels(models: unknown, model: string): number | undefined {
  if (Array.isArray(models)) {
    const match = models.find((item) => {
      if (typeof item === "string") return item === model;
      const record = asRecord(item);
      return record.id === model || record.name === model || record.model === model;
    });
    if (!match || typeof match === "string") return undefined;
    const record = asRecord(match);
    return positiveNumber(record.context_length ?? record.contextWindow ?? record.context_window);
  }

  const modelEntry = asRecord(models)[model];
  if (!modelEntry) return undefined;
  const record = asRecord(modelEntry);
  return positiveNumber(record.context_length ?? record.contextWindow ?? record.context_window);
}

function modelContextFromProviderEntry(
  entry: ConfigRecord,
  selection: ModelContextSelection,
): number | undefined {
  return (
    modelContextFromModels(entry.models, selection.model) ??
    (entry.model === selection.model ? positiveNumber(entry.context_length) : undefined)
  );
}

function modelContextFromConfiguredProviders(
  config: ConfigRecord | undefined,
  selection: ModelContextSelection,
): number | undefined {
  const providers = asRecord(config?.providers);
  for (const [key, value] of Object.entries(providers)) {
    const entry = asRecord(value);
    if (!providerMatches(entry, key, selection)) continue;
    const context = modelContextFromProviderEntry(entry, selection);
    if (context) return context;
  }

  const customProviders = Array.isArray(config?.custom_providers)
    ? config.custom_providers
    : [];
  for (const provider of customProviders) {
    const entry = asRecord(provider);
    if (!providerMatches(entry, "", selection)) continue;
    const context = modelContextFromProviderEntry(entry, selection);
    if (context) return context;
  }

  return undefined;
}

const LEGACY_BUILTIN_MODEL_ALIASES: Record<string, Record<string, string>> = {
  deepseek: {
    "deepseek-v4-flash": "deepseek-flash",
    "deepseek-v4.1-flash": "deepseek-flash",
    "deepseek-v4-flash-vision-exp": "deepseek-flash",
  },
};

/**
 * Retired or plan-excluded model IDs removed from new-user dropdowns still retain
 * built-in context window resolution for users with saved legacy configs.
 */
const LEGACY_BUILTIN_CONTEXT_WINDOWS: Record<string, Record<string, number>> = {
  alibaba: {
    "qwen3-coder-plus": 1_000_000,
    "qwen3-max": 262_144,
    "qwen-vl-max": 131_072,
  },
  "alibaba-coding-cn": {
    "qwen3.8-max": 1_000_000,
    "qwen3.8-flash": 1_000_000,
    "qwen3-coder-plus": 1_000_000,
    "qwen3-coder-next": 262_144,
    "glm-4.7": 202_752,
  },
  ccsub: {
    "gpt-6.3-astra": 1_050_000,
    "gpt-6.2-astra": 1_050_000,
    "gpt-6.2-sol": 1_050_000,
    "gpt-6.1-terra": 1_050_000,
    "gpt-5.6-sol": 1_050_000,
  },
  "kimi-for-coding": {
    "kimi-k2-0905-preview": 262_144,
    "kimi-latest": 131_072,
    "moonshot-v1-128k": 131_072,
    "moonshot-v1-32k": 32_768,
  },
  "minimax-cn": {
    "MiniMax-M4-Highspeed": 1_000_000,
  },
  "opencode-go": {
    "glm-5.2": 204_800,
    "glm-5.1": 204_800,
    "kimi-k2.7-code": 262_144,
    "mimo-v2.5-pro": 1_048_576,
  },
  "zai-coding-cn": {
    "glm-5.3-flashx": 1_000_000,
  },
  siliconflow: {
    "Qwen/Qwen3-Coder-480B-A35B-Instruct": 262_144,
  },
};

function ownNestedLookup<T>(
  table: Record<string, Record<string, T>>,
  providerKey: string,
  modelId: string,
): T | undefined {
  if (!Object.hasOwn(table, providerKey)) return undefined;
  const providerMap = table[providerKey];
  if (!providerMap || !Object.hasOwn(providerMap, modelId)) return undefined;
  return providerMap[modelId];
}

function modelContextFromBuiltinCatalog(selection: ModelContextSelection): number | undefined {
  const matchingProviders = BUILTIN_PROVIDER_CATALOG.providers.filter(
    (provider) =>
      !selection.provider ||
      normalizeProviderId(selection.provider) === normalizeProviderId(provider.id) ||
      normalizeProviderId(selection.provider) === normalizeProviderId(provider.name),
  );

  for (const provider of matchingProviders) {
    const model = provider.models.find((item) => item.id === selection.model);
    if (model?.contextWindow) return model.contextWindow;
  }

  for (const provider of matchingProviders) {
    const providerKey = normalizeProviderId(provider.id);
    const canonicalModelId = ownNestedLookup(LEGACY_BUILTIN_MODEL_ALIASES, providerKey, selection.model);
    if (typeof canonicalModelId === "string" && canonicalModelId) {
      const aliased = provider.models.find((item) => item.id === canonicalModelId);
      if (aliased?.contextWindow) return aliased.contextWindow;
    }

    const legacyContext = ownNestedLookup(LEGACY_BUILTIN_CONTEXT_WINDOWS, providerKey, selection.model);
    if (typeof legacyContext === "number" && Number.isFinite(legacyContext) && legacyContext > 0) {
      return legacyContext;
    }
  }
  return undefined;
}

export function resolveModelContextWindow(
  config: ConfigRecord | undefined,
  selection: ModelContextSelection | null | undefined,
): number | undefined {
  if (!selection?.model) return undefined;
  return (
    selection.contextWindow ??
    modelContextFromConfiguredProviders(config, selection) ??
    modelContextFromBuiltinCatalog(selection)
  );
}
