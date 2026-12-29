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
  /** True if an inline secret strictly equaled `${key_env}` and will be stripped on save. */
  strippedInlineSecret?: boolean;
  /** True when migrating/saving this row would leak expanded values or lose/switch credentials. */
  unsafeMigration?: boolean;
  /** Non-allowlisted, nested, or credential-bearing field names detected on disk (never serialized). */
  unsafeFields?: string[];
  /** True when an inline `api_key` did not strictly match `${key_env}`. */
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

const ENV_TEMPLATE_RE = /\$\{[^}]+\}/;
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const URL_USERINFO_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

const INLINE_API_KEY_FIELDS = new Set([
  "api_key",
  "apiKey",
  "api_key_value",
  "apiKeyValue",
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

/**
 * Detect credential-bearing or template-interpolated `base_url` values:
 * `${...}` env templates, URL `userinfo@`, query strings (`?...`), fragments (`#...`),
 * or control characters.
 */
export function isUnsafeFallbackBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  if (CONTROL_CHARS_RE.test(trimmed)) return true;
  if (ENV_TEMPLATE_RE.test(trimmed)) return true;
  if (URL_USERINFO_RE.test(trimmed)) return true;
  if (/[?#]/.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return true;
  } catch {
    // Non-parseable custom URL: already checked template/userinfo/query/hash above.
  }
  return false;
}

/**
 * Mask any credentials, templates, query parameters, or fragments before showing
 * a `base_url` in the UI so expanded or templated secrets never render in DOM.
 */
export function redactFallbackBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let masked = trimmed.replace(/\$\{[^}]+\}/g, "***");
  try {
    const parsed = new URL(masked);
    const hasCreds = Boolean(parsed.username || parsed.password);
    const hasQuery = Boolean(parsed.search);
    const hasHash = Boolean(parsed.hash);
    const base = `${parsed.protocol}//${hasCreds ? "***@" : ""}${parsed.host}${parsed.pathname}`.replace(/\/+$/, "");
    return `${base}${hasQuery ? "?***" : ""}${hasHash ? "#***" : ""}`;
  } catch {
    masked = masked.replace(/(^[a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, "$1***@");
    masked = masked.replace(/\?[^#]*/g, "?***").replace(/#.*/g, "#***");
    return masked.replace(/\/+$/, "");
  }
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

/**
 * Strictly evaluate inline `api_key` fields against `key_env`.
 * Automatic stripping of inline `api_key` is ONLY allowed when `key_env` is a
 * valid env var name AND every non-empty inline `api_key` value in the
 * unexpanded raw config strictly equals `${key_env}`.
 */
function evaluateInlineApiKeyEquivalence(
  raw: Record<string, unknown>,
  keyEnv: string,
): { hasInline: boolean; strictlyEquivalent: boolean } {
  const inlineValues: unknown[] = [];
  for (const key of INLINE_API_KEY_FIELDS) {
    const val = raw[key];
    if (val === undefined || val === null) continue;
    if (typeof val === "string" && val.trim().length === 0) continue;
    inlineValues.push(val);
  }
  if (inlineValues.length === 0) {
    return { hasInline: false, strictlyEquivalent: true };
  }
  if (!keyEnv || !ENV_VAR_NAME_RE.test(keyEnv)) {
    return { hasInline: true, strictlyEquivalent: false };
  }
  const expectedTemplate = `\${${keyEnv}}`;
  const strictlyEquivalent = inlineValues.every(
    (val) => typeof val === "string" && val.trim() === expectedTemplate,
  );
  return { hasInline: true, strictlyEquivalent };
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

function mergeUniqueFields(a?: string[], b?: string[]): string[] | undefined {
  const merged = new Set<string>([...(a ?? []), ...(b ?? [])]);
  return merged.size > 0 ? Array.from(merged).sort() : undefined;
}

/**
 * Read the effective fallback chain from unexpanded Core config, inspecting ALL
 * entries across `fallback_providers` and legacy `fallback_model` BEFORE
 * deduplicating so unsafe duplicate legacy rows are never silently dropped.
 *
 * Enforces strict non-secret allowlist, `base_url` credential redaction/blocking,
 * and strict `${key_env}` equivalence for inline `api_key`.
 */
export function readFallbackChain(config: Record<string, unknown> | undefined): FallbackChainItem[] {
  if (!config) return [];
  const result: FallbackChainItem[] = [];
  const seenIndex = new Map<string, number>();

  const sources: Array<{ raw: unknown; fromLegacy: boolean }> = [
    { raw: config.fallback_providers, fromLegacy: false },
    { raw: config.fallback_model, fromLegacy: true },
  ];

  for (const source of sources) {
    for (const entry of rawFallbackCandidates(source.raw)) {
      const provider = typeof entry.provider === "string" ? entry.provider.trim() : String(entry.provider ?? "").trim();
      const model = typeof entry.model === "string" ? entry.model.trim() : String(entry.model ?? "").trim();
      if (!provider || !model) continue;

      const rawBaseUrl = normalizeBaseUrl(entry.base_url);
      const apiMode = typeof entry.api_mode === "string" ? entry.api_mode.trim() : "";
      const rawKeyEnv = entry.key_env ?? entry.api_key_env ?? entry.keyEnv ?? entry.apiKeyEnv;
      const keyEnv = typeof rawKeyEnv === "string" ? rawKeyEnv.trim() : "";

      const unsupportedFields = findUnsupportedFields(entry);
      const baseUrlUnsafe = isUnsafeFallbackBaseUrl(rawBaseUrl);
      if (baseUrlUnsafe && !unsupportedFields.includes("base_url")) {
        unsupportedFields.push("base_url");
      }
      if (
        ENV_TEMPLATE_RE.test(provider) ||
        ENV_TEMPLATE_RE.test(model) ||
        ENV_TEMPLATE_RE.test(apiMode) ||
        ENV_TEMPLATE_RE.test(keyEnv)
      ) {
        if (!unsupportedFields.includes("env_template")) unsupportedFields.push("env_template");
      }
      unsupportedFields.sort();

      const inlineCheck = evaluateInlineApiKeyEquivalence(entry, keyEnv);
      const inlineSecretMismatch = inlineCheck.hasInline && !inlineCheck.strictlyEquivalent;
      const unsafeMigration = inlineSecretMismatch || unsupportedFields.length > 0;
      const safeDisplayBaseUrl = baseUrlUnsafe ? redactFallbackBaseUrl(rawBaseUrl) : rawBaseUrl;

      const identity = normalizeEntryIdentity({ provider, model, base_url: rawBaseUrl });
      const existingIdx = seenIndex.get(identity);
      if (existingIdx !== undefined) {
        // Merge unsafe/legacy flags from duplicate rows instead of silently swallowing them.
        const existing = result[existingIdx]!;
        if (unsafeMigration) {
          existing.unsafeMigration = true;
          existing.unsafeFields = mergeUniqueFields(existing.unsafeFields, unsupportedFields);
        }
        if (inlineSecretMismatch) existing.inlineSecretWithoutKeyEnv = true;
        if (inlineCheck.hasInline && inlineCheck.strictlyEquivalent) {
          existing.strippedInlineSecret = true;
        }
        if (source.fromLegacy) existing.fromLegacy = true;
        continue;
      }

      seenIndex.set(identity, result.length);
      result.push({
        id: createFallbackRowId(),
        provider,
        model,
        ...(safeDisplayBaseUrl ? { base_url: safeDisplayBaseUrl } : {}),
        ...(apiMode ? { api_mode: apiMode } : {}),
        ...(keyEnv ? { key_env: keyEnv } : {}),
        ...(source.fromLegacy ? { fromLegacy: true } : {}),
        ...(inlineCheck.hasInline && inlineCheck.strictlyEquivalent
          ? { strippedInlineSecret: true }
          : {}),
        ...(unsafeMigration ? { unsafeMigration: true } : {}),
        ...(unsupportedFields.length > 0 ? { unsafeFields: unsupportedFields } : {}),
        ...(inlineSecretMismatch ? { inlineSecretWithoutKeyEnv: true } : {}),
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

export function hasExistingFallbackEntries(config: Record<string, unknown> | undefined): boolean {
  if (!config) return false;
  if (hasLegacyFallbackModel(config)) return true;
  return rawFallbackCandidates(config.fallback_providers).length > 0;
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
 * Strictly follows `#1000` zero-plaintext-secret contract and blocks/redacts
 * credential-bearing `base_url` values.
 */
export function resolveFallbackProviderFields(
  providerId: string,
  config: Record<string, unknown> | undefined,
  providers: readonly ProviderPreset[],
): Pick<FallbackChainItem, "provider" | "base_url" | "api_mode" | "key_env" | "unsafeMigration" | "unsafeFields"> {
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
    const rawBaseUrl = entryBaseUrl || presetBaseUrl;
    const baseUrlUnsafe = isUnsafeFallbackBaseUrl(rawBaseUrl);
    const baseUrl = baseUrlUnsafe ? redactFallbackBaseUrl(rawBaseUrl) : rawBaseUrl;
    const apiMode = entryApiMode || preset.apiMode;
    return {
      provider: runtimeProvider,
      ...(baseUrl ? { base_url: baseUrl } : {}),
      ...(apiMode ? { api_mode: apiMode } : {}),
      ...(keyEnv ? { key_env: keyEnv } : {}),
      ...(baseUrlUnsafe ? { unsafeMigration: true, unsafeFields: ["base_url"] } : {}),
    };
  }

  const hasCustomBaseUrl = Boolean(entryBaseUrl && entryBaseUrl !== presetBaseUrl);
  const baseUrlUnsafe = hasCustomBaseUrl && isUnsafeFallbackBaseUrl(entryBaseUrl);
  const safeBaseUrl = baseUrlUnsafe ? redactFallbackBaseUrl(entryBaseUrl) : entryBaseUrl;
  const hasCustomApiMode = Boolean(entryApiMode && entryApiMode !== preset.apiMode);
  return {
    provider: runtimeProvider,
    ...(hasCustomBaseUrl ? { base_url: safeBaseUrl } : {}),
    ...(hasCustomApiMode ? { api_mode: entryApiMode } : {}),
    ...(keyEnv ? { key_env: keyEnv } : {}),
    ...(baseUrlUnsafe ? { unsafeMigration: true, unsafeFields: ["base_url"] } : {}),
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
 * `key_env`). Rejects unsafe rows, credential-bearing/templated `base_url`s,
 * and unresolved template values.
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

    if (
      (baseUrl && isUnsafeFallbackBaseUrl(baseUrl)) ||
      ENV_TEMPLATE_RE.test(provider) ||
      ENV_TEMPLATE_RE.test(model) ||
      ENV_TEMPLATE_RE.test(apiMode) ||
      ENV_TEMPLATE_RE.test(keyEnv)
    ) {
      throw new Error(`第 ${i + 1} 项回退配置${UNSAFE_FALLBACK_MIGRATION_MESSAGE}。`);
    }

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
