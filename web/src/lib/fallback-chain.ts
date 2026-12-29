import {
  configuredProviderBaseUrl,
  desktopRuntimeProvider,
  getProviderEntry,
  type ProviderPreset,
} from "./provider-catalog";
import { asRecord, providerKeyEnv } from "./provider-catalog-parts/config-updates";

export const UNSAFE_FALLBACK_MIGRATION_MESSAGE =
  "含高级/旧版凭据字段，请在 config.yaml 手动调整或重新添加已配置服务商";

export interface FallbackChainItem {
  id: string;
  provider: string;
  model: string;
  base_url?: string;
  api_mode?: string;
  key_env?: string;
  /** True if loaded from legacy top-level `fallback_model`. */
  fromLegacy?: boolean;
  /** True if an inline secret existed alongside a valid `key_env` and will be stripped on save. */
  strippedInlineSecret?: boolean;
  /** True when migrating/saving this row would leak expanded values or drop credentials. */
  unsafeMigration?: boolean;
  /** Non-allowlisted / nested field names detected on disk (never serialized back out). */
  unsafeFields?: string[];
  /** True when an inline `api_key` was found without a matching `key_env` reference. */
  inlineSecretWithoutKeyEnv?: boolean;
}

/**
 * Strict non-secret allowlist for Core `fallback_providers` entries.
 * Never carries `extra_body`, `headers`, `auth`, unknown nested objects, or `api_key`.
 */
export interface SerializedFallbackEntry {
  provider: string;
  model: string;
  base_url?: string;
  api_mode?: string;
  key_env?: string;
}

const INLINE_API_KEY_FIELDS = new Set([
  "api_key",
  "apiKey",
  "api_key_value",
  "apiKeyValue",
]);

const SECRET_FIELD_KEYS = new Set([
  ...INLINE_API_KEY_FIELDS,
  "secret",
  "token",
  "password",
  "authorization",
  "auth",
]);

const ALLOWED_INPUT_KEYS = new Set([
  "provider",
  "model",
  "base_url",
  "api_mode",
  "key_env",
  "api_key_env",
  "keyEnv",
  "apiKeyEnv",
  ...INLINE_API_KEY_FIELDS,
]);

let nextFallbackRowSeq = 1;

export function createFallbackRowId(): string {
  return `fb-${nextFallbackRowSeq++}`;
}

function normalizeBaseUrl(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}

function normalizeEntryIdentity(entry: {
  provider: string;
  model: string;
  base_url?: string;
}): string {
  return [
    entry.provider.trim().toLowerCase(),
    entry.model.trim().toLowerCase(),
    normalizeBaseUrl(entry.base_url).toLowerCase(),
  ].join("\u0000");
}

function rawFallbackCandidates(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
    );
  }
  if (raw && typeof raw === "object") {
    return [raw as Record<string, unknown>];
  }
  return [];
}

function hasInlineSecret(raw: Record<string, unknown>): boolean {
  for (const key of SECRET_FIELD_KEYS) {
    const val = raw[key];
    if (typeof val === "string" && val.trim().length > 0) return true;
    if (val !== undefined && val !== null && typeof val !== "string") return true;
  }
  return false;
}

function findUnsupportedFields(raw: Record<string, unknown>): string[] {
  const unsupported: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null) continue;
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      unsupported.push(key);
      continue;
    }
    if (
      (key === "base_url" ||
        key === "api_mode" ||
        key === "key_env" ||
        key === "api_key_env" ||
        key === "keyEnv" ||
        key === "apiKeyEnv") &&
      typeof value !== "string"
    ) {
      unsupported.push(key);
    }
  }
  return unsupported.sort();
}

/**
 * Read the effective fallback chain from Core config, merging modern
 * `fallback_providers` (list) and legacy `fallback_model` (single dict or list)
 * in the exact priority order Core's `hermes_cli/fallback_config.py` uses.
 *
 * Strictly enforces the allowlist: unknown/nested objects (e.g. `extra_body`,
 * `headers`) and inline secrets are NEVER copied into UI state. Entries that
 * have an inline secret without `key_env` or contain non-allowlisted fields are
 * marked `unsafeMigration: true` so the UI blocks lossy or leaky migration.
 */
export function readFallbackChain(config: Record<string, unknown> | undefined): FallbackChainItem[] {
  if (!config) return [];
  const result: FallbackChainItem[] = [];
  const seen = new Set<string>();

  const sources: Array<{ raw: unknown; fromLegacy: boolean }> = [
    { raw: config.fallback_providers, fromLegacy: false },
    { raw: config.fallback_model, fromLegacy: true },
  ];

  for (const source of sources) {
    for (const entry of rawFallbackCandidates(source.raw)) {
      const provider = String(entry.provider ?? "").trim();
      const model = String(entry.model ?? "").trim();
      if (!provider || !model) continue;

      const baseUrl = normalizeBaseUrl(entry.base_url);
      const apiMode = typeof entry.api_mode === "string" ? entry.api_mode.trim() : "";
      const rawKeyEnv = entry.key_env ?? entry.api_key_env ?? entry.keyEnv ?? entry.apiKeyEnv;
      const keyEnv = typeof rawKeyEnv === "string" ? rawKeyEnv.trim() : "";

      const identity = normalizeEntryIdentity({ provider, model, base_url: baseUrl });
      if (seen.has(identity)) continue;
      seen.add(identity);

      const inlineSecret = hasInlineSecret(entry);
      const unsupportedFields = findUnsupportedFields(entry);
      const inlineSecretWithoutKeyEnv = inlineSecret && !keyEnv;
      const unsafeMigration = inlineSecretWithoutKeyEnv || unsupportedFields.length > 0;

      result.push({
        id: createFallbackRowId(),
        provider,
        model,
        ...(baseUrl ? { base_url: baseUrl } : {}),
        ...(apiMode ? { api_mode: apiMode } : {}),
        ...(keyEnv ? { key_env: keyEnv } : {}),
        ...(source.fromLegacy ? { fromLegacy: true } : {}),
        ...(inlineSecret && !inlineSecretWithoutKeyEnv ? { strippedInlineSecret: true } : {}),
        ...(unsafeMigration ? { unsafeMigration: true } : {}),
        ...(unsupportedFields.length > 0 ? { unsafeFields: unsupportedFields } : {}),
        ...(inlineSecretWithoutKeyEnv ? { inlineSecretWithoutKeyEnv: true } : {}),
      });
    }
  }

  return result;
}

export function hasLegacyFallbackModel(config: Record<string, unknown> | undefined): boolean {
  if (!config || config.fallback_model === undefined || config.fallback_model === null) {
    return false;
  }
  if (Array.isArray(config.fallback_model) && config.fallback_model.length === 0) {
    return false;
  }
  return true;
}

export function findProviderPresetForFallback(
  providerId: string,
  providers: readonly ProviderPreset[],
): ProviderPreset | undefined {
  const trimmed = providerId.trim();
  if (!trimmed) return undefined;
  return providers.find(
    (preset) => preset.id === trimmed || desktopRuntimeProvider(preset.id) === trimmed,
  );
}

/**
 * Resolve non-secret routing metadata (`provider`, `base_url`, `api_mode`, `key_env`)
 * when selecting a configured provider in the fallback chain editor.
 * Strictly follows `#1000` zero-plaintext-secret contract: never emits `api_key`.
 */
export function resolveFallbackProviderFields(
  providerId: string,
  config: Record<string, unknown> | undefined,
  providers: readonly ProviderPreset[],
): Pick<FallbackChainItem, "provider" | "base_url" | "api_mode" | "key_env"> {
  const trimmed = providerId.trim();
  const preset = findProviderPresetForFallback(trimmed, providers);
  if (!preset) {
    return { provider: trimmed };
  }

  const runtimeProvider = desktopRuntimeProvider(preset.id);
  const entry = asRecord(getProviderEntry(config as Record<string, any> | undefined, preset.id));
  const entryBaseUrl = normalizeBaseUrl(configuredProviderBaseUrl(entry));
  const presetBaseUrl = normalizeBaseUrl(preset.baseUrl);
  const entryApiMode = String(entry.api_mode ?? "").trim();
  const keyEnv = providerKeyEnv(entry);

  if (preset.isCustom || runtimeProvider.startsWith("custom:")) {
    const baseUrl = entryBaseUrl || presetBaseUrl;
    const apiMode = entryApiMode || preset.apiMode;
    return {
      provider: runtimeProvider,
      ...(baseUrl ? { base_url: baseUrl } : {}),
      ...(apiMode ? { api_mode: apiMode } : {}),
      ...(keyEnv ? { key_env: keyEnv } : {}),
    };
  }

  // Built-in provider: keep entry minimal so Core resolves credentials from .env
  // automatically, carrying overrides only when the user customized endpoint/key_env.
  const hasCustomBaseUrl = Boolean(entryBaseUrl && entryBaseUrl !== presetBaseUrl);
  const hasCustomApiMode = Boolean(entryApiMode && entryApiMode !== preset.apiMode);
  return {
    provider: runtimeProvider,
    ...(hasCustomBaseUrl ? { base_url: entryBaseUrl } : {}),
    ...(hasCustomApiMode ? { api_mode: entryApiMode } : {}),
    ...(keyEnv ? { key_env: keyEnv } : {}),
  };
}

export function fallbackModelOptionsForProvider(
  providerId: string,
  config: Record<string, unknown> | undefined,
  providers: readonly ProviderPreset[],
  currentModel: string,
): string[] {
  const options = new Set<string>();
  const preset = findProviderPresetForFallback(providerId, providers);
  if (preset) {
    const entry = asRecord(getProviderEntry(config as Record<string, any> | undefined, preset.id));
    const savedModel = String(entry.model ?? entry.default_model ?? "").trim();
    if (savedModel) options.add(savedModel);
    if (preset.defaultModel) options.add(preset.defaultModel);
    for (const model of preset.models) {
      if (model.id.trim()) options.add(model.id.trim());
    }
  }
  if (currentModel.trim()) options.add(currentModel.trim());
  return Array.from(options);
}

export function defaultModelForFallbackProvider(
  providerId: string,
  config: Record<string, unknown> | undefined,
  providers: readonly ProviderPreset[],
): string {
  const preset = findProviderPresetForFallback(providerId, providers);
  if (!preset) return "";
  const entry = asRecord(getProviderEntry(config as Record<string, any> | undefined, preset.id));
  const savedModel = String(entry.model ?? entry.default_model ?? "").trim();
  return savedModel || preset.defaultModel || preset.models[0]?.id || "";
}

/**
 * Serialize UI rows into Core's `fallback_providers` list using a strict
 * non-secret field allowlist (`provider`, `model`, `base_url`, `api_mode`,
 * `key_env`). Rejects any row flagged `unsafeMigration` so expanded secrets or
 * unrecoverable legacy references are never silently leaked or dropped.
 */
export function serializeFallbackChain(items: readonly FallbackChainItem[]): SerializedFallbackEntry[] {
  const serialized: SerializedFallbackEntry[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.unsafeMigration) {
      throw new Error(`第 ${i + 1} 项回退配置${UNSAFE_FALLBACK_MIGRATION_MESSAGE}。`);
    }

    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    const model = typeof item.model === "string" ? item.model.trim() : "";
    if (!provider) {
      throw new Error(`第 ${i + 1} 项回退模型缺少服务商，请选择服务商或删除该项。`);
    }
    if (!model) {
      throw new Error(`第 ${i + 1} 项回退模型缺少模型 ID，请填写模型名称或删除该项。`);
    }

    const baseUrl = normalizeBaseUrl(item.base_url);
    const apiMode = typeof item.api_mode === "string" ? item.api_mode.trim() : "";
    const keyEnv = typeof item.key_env === "string" ? item.key_env.trim() : "";
    const identity = normalizeEntryIdentity({ provider, model, base_url: baseUrl });
    if (seen.has(identity)) {
      throw new Error(`回退链中存在重复项：${provider} / ${model}，请删除重复项后再保存。`);
    }
    seen.add(identity);

    const out: SerializedFallbackEntry = {
      provider,
      model,
      ...(baseUrl ? { base_url: baseUrl } : {}),
      ...(apiMode ? { api_mode: apiMode } : {}),
      ...(keyEnv ? { key_env: keyEnv } : {}),
    };
    serialized.push(out);
  }

  return serialized;
}

/**
 * Build a sparse `PUT /api/config` patch that updates `fallback_providers`
 * without touching unrelated config keys. When legacy `fallback_model` exists on
 * disk (dict or list), writes `fallback_model: []` so Core's `_deep_merge`
 * replaces dict-shaped legacy entries cleanly and prevents legacy resurrection.
 */
export function buildFallbackChainPatch(
  config: Record<string, unknown> | undefined,
  items: readonly FallbackChainItem[],
): Record<string, unknown> {
  const serialized = serializeFallbackChain(items);
  const patch: Record<string, unknown> = {
    fallback_providers: serialized,
  };
  if (hasLegacyFallbackModel(config)) {
    patch.fallback_model = [];
  }
  return patch;
}

export function fallbackChainFingerprint(items: readonly FallbackChainItem[]): string {
  return JSON.stringify(
    items.map((item) => ({
      provider: item.provider.trim(),
      model: item.model.trim(),
      base_url: normalizeBaseUrl(item.base_url),
      api_mode: item.api_mode?.trim() ?? "",
      key_env: item.key_env?.trim() ?? "",
      unsafeMigration: Boolean(item.unsafeMigration),
    })),
  );
}
