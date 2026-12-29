import { EnvVarsResponse, MutationOkResponse, type EnvVarInfo } from "@hermes/protocol";
import { withProfileQuery } from "./session-profile";
import { fetchJSON, putJSON } from "./transport";
import {
  BUILTIN_PROVIDER_CATALOG, buildCustomProviderDeleteUpdate, buildProviderConfigUpdate,
  buildProviderOrderUpdate, buildProviderSettingsUpdate, configuredProviderBaseUrl,
  desktopRuntimeProvider, getProviderEntry, getStoredProviderApiKey, providerApiKeyLabels,
  type ProviderConfigInput, type ProviderPreset,
} from "./provider-catalog";
import {
  asRecord, inlineProviderApiKey, modelProviderId, normalizeCustomProviderId,
  providerKeyEnv, replaceProviderEntry, withProviderKeyEnv,
} from "./provider-catalog-parts/config-updates";

type Config = Record<string, any>;
export type EnvVars = Record<string, Partial<EnvVarInfo>>;
type EnvWrite = { key: string; value: string };

export interface ProviderWrite {
  patch: Config;
  envUpdates: EnvWrite[];
  // Only the selected credential may follow the default model to other profiles.
  selectedEnv?: EnvWrite;
  deleteEnv?: string;
}

interface ProviderChange {
  preset: ProviderPreset;
  input: ProviderConfigInput;
  current: boolean;
}

interface FollowProvider {
  source: Config;
  providerId: string;
  modelChanged: boolean;
  envUpdates: EnvWrite[];
}

type Action =
  | { update: Config }
  | { follow: FollowProvider }
  | { changes: ProviderChange[]; order?: string[] }
  | { remove: "key" | "provider"; preset: ProviderPreset; current: boolean };

function references(value: unknown, key: string, exclude?: Config, model?: Config): boolean {
  if (typeof value === "string") return value.includes("${" + key + "}");
  if (!value || typeof value !== "object" || value === exclude || value === model) return false;
  return Object.entries(value).some(([field, child]) =>
    (["key_env", "api_key_env", "keyEnv", "apiKeyEnv"].includes(field) && child === key) ||
    references(child, key, exclude, model));
}

function ownModel(config: Config, id: string): Config | undefined {
  const model = asRecord(config.model);
  const current = modelProviderId(config, model.provider);
  return current === desktopRuntimeProvider(id) || current === modelProviderId(config, id) ? model : undefined;
}

function envReference(value: string): string | undefined {
  return /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)?.[1];
}

// A follower owns its existing routes and its .env namespace. The source
// patch can contain many siblings because Core replaces a whole map/list.
function followSelectedProvider(
  target: Config, follow: FollowProvider, env: EnvVars | undefined,
  stage: (id: string, row: Config, value: string) => string, writes: Map<string, string>,
): Config {
  const { source, providerId: id, modelChanged, envUpdates } = follow;
  const row = getProviderEntry(source, id);
  const existing = getProviderEntry(target, id);
  let key = providerKeyEnv(row);
  let next = { ...target };
  if (id.startsWith("custom:") && key) {
    const selected = envUpdates.find(item => item.key === key);
    const sameEndpoint = configuredProviderBaseUrl(existing) === configuredProviderBaseUrl(row);
    const inline = inlineProviderApiKey(existing);
    const existingKey = providerKeyEnv(existing);
    if (selected) {
      key = stage(id, existing, selected.value);
    } else if (sameEndpoint && existingKey && (!inline || env?.[existingKey]?.is_set)) {
      key = existingKey;
    } else if (sameEndpoint && inline) {
      key = envReference(inline) ?? stage(id, existing, inline);
    } else if (env?.[key]?.is_set || references(target, key)) {
      throw new Error("目标档案已将该密钥用于其他端点。");
    }
  } else {
    for (const item of envUpdates) writes.set(item.key, item.value);
  }
  if (Object.keys(row).length) {
    const selected = withProviderKeyEnv(row, key);
    const legacy = Array.isArray(source.custom_providers) && source.custom_providers.includes(row);
    if (legacy && !Object.keys(existing).length) {
      const rows = Array.isArray(target.custom_providers) ? target.custom_providers : [];
      next.custom_providers = [...rows, selected];
    } else {
      next = replaceProviderEntry(next, id, selected);
    }
  }
  if (modelChanged && source.model && typeof source.model === "object") {
    next.model = { ...source.model };
    if (key) next.model.key_env = key;
    if (next.model.api_key) next.model.api_key = null;
    if (typeof source.model_context_length === "number") next.model_context_length = source.model_context_length;
  }
  return next;
}

/** A single plan covers the whole map/list Core replaces. Plan everything
 * first, then commit .env writes serially before sending the sparse patch. */
export function planProviderWrite(
  config: Config, catalog: ProviderPreset[], env: EnvVars | undefined, action: Action,
): ProviderWrite {
  // A model-only picker update never touches provider credentials. All
  // other writes must distinguish an empty .env from an unreadable one.
  const modelOnly = "update" in action && !action.update.providers && !action.update.custom_providers;
  if (!env && !modelOnly) {
    throw new Error("环境变量尚未读取成功，请刷新后重试。");
  }
  const providers = [...BUILTIN_PROVIDER_CATALOG.providers, ...catalog].filter(p => !p.isCustom);
  const reserved = new Set(providers.flatMap(providerApiKeyLabels));
  const writes = new Map<string, string>();
  const plan: ProviderWrite = { patch: {}, envUpdates: [] };
  let next = config;

  function configuredKey(existing: string, canonical?: string) {
    // Even when an obsolete alias is unset, the canonical key may have
    // already been rotated. Never stage an inline mirror over either one.
    return [existing, canonical].find(key => key && env?.[key]?.is_set);
  }

  function exclusive(key: string, entry: Config, id: string): boolean {
    const row = env?.[key];
    return /^[A-Z_][A-Z0-9_]*$/.test(key) && !reserved.has(key) && !row?.provider && !row?.channel_managed &&
      (/^HERMES_(CUSTOM|PROVIDER)_[A-Z0-9_]+_API_KEY$/.test(key) ||
        (row?.custom === true && key.endsWith("_API_KEY"))) &&
      !references(config, key, entry, ownModel(config, id));
  }

  function customKey(id: string, entry: Config): string {
    if (!env) throw new Error("环境变量尚未读取成功，请刷新后重试。");
    const existing = providerKeyEnv(entry);
    if (exclusive(existing, entry, id) && !writes.has(existing)) return existing;
    const slug = id.replace(/^custom:/i, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "ENDPOINT";
    for (let i = 1; ; i++) {
      const key = `HERMES_CUSTOM_${slug}${i === 1 ? "" : `_${i}`}_API_KEY`;
      if (!reserved.has(key) && !Object.hasOwn(env, key) && !writes.has(key) && !references(config, key)) return key;
    }
  }

  function stage(id: string, entry: Config, value: string, builtin?: ProviderPreset): string {
    const key = builtin ? builtin.apiKeyLabel.trim() : customKey(id, entry);
    if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error("服务商没有有效的密钥环境变量。");
    if (writes.has(key) && writes.get(key) !== value) {
      throw new Error(`多个服务商为 ${key} 配置了不同的密钥，请先检查配置。`);
    }
    writes.set(key, value);
    return key;
  }

  if ("follow" in action) {
    next = followSelectedProvider(config, action.follow, env, stage, writes);
  } else if ("update" in action) {
    const { update } = action;
    next = { ...config, ...update };
    if (update.providers) {
      // Keep any legacy inline value available for the migration below,
      // never in the sparse picker / StepFun repair update itself.
      const rows = { ...config.providers };
      for (const [id, row] of Object.entries(update.providers)) {
        const inline = inlineProviderApiKey(rows[id]);
        rows[id] = inline ? { ...asRecord(row), api_key: inline } : row;
      }
      next.providers = rows;
    }
  } else if ("changes" in action) {
    for (const { preset, input, current } of action.changes) {
      const entry = getProviderEntry(config, preset.id);
      const oldEnv = providerKeyEnv(entry) || providerKeyEnv(ownModel(config, preset.id) ?? {});
      const inline = getStoredProviderApiKey(config, preset.id);
      const typed = input.apiKey.trim();
      const savedUrl = configuredProviderBaseUrl(entry) || preset.baseUrl;
      const url = (input.baseUrl.trim() || preset.baseUrl).replace(/\/+$/, "");
      const canonical = preset.isCustom ? undefined : preset.apiKeyLabel.trim();
      if (!typed && url !== savedUrl.replace(/\/+$/, "") && (oldEnv || inline || (canonical && env?.[canonical]?.is_set))) {
        throw new Error("修改 Base URL 后请先输入新的 API Key，不会向新地址发送旧端点密钥。");
      }
      const reference = envReference(inline);
      const configured = configuredKey(oldEnv, canonical);
      const value = typed || (reference || configured ? "" : inline);
      let keyEnv = configured || oldEnv || reference || null;
      if (value) {
        keyEnv = stage(preset.id, entry, value, preset.isCustom ? undefined : preset);
        if (current || action.changes.length === 1) plan.selectedEnv = { key: keyEnv, value };
      }
      if (preset.id === "stepfun") keyEnv = "STEP_API_KEY";
      const build = current ? buildProviderConfigUpdate : buildProviderSettingsUpdate;
      next = build(next, preset, { ...input, apiKey: "", keyEnv });
    }
    if (action.order) next = buildProviderOrderUpdate(next, action.order);
  } else {
    const { preset, remove } = action;
    const model = ownModel(config, preset.id);
    const current = action.current || Boolean(model);
    const entry = getProviderEntry(config, preset.id);
    const key = providerKeyEnv(entry) || providerKeyEnv(model ?? {});
    if (!preset.isCustom || (current && remove === "provider")) throw new Error("无法删除该服务商。");
    if (remove === "key") {
      next = replaceProviderEntry(config, preset.id, withProviderKeyEnv(entry));
      if (current) next.model = { api_key: null, api_key_env: null, key_env: null };
    } else {
      next = buildCustomProviderDeleteUpdate(config, preset.id);
      // Only remove the exact row being edited. The bare id can be a
      // separate built-in, and a legacy row can coexist with a keyed one.
      const rows = Object.entries(asRecord(config.providers));
      const match = rows.find(([, row]) => row === entry);
      next.providers = match ? Object.fromEntries(rows.filter(([id]) => id !== match[0])) : config.providers;
      next.custom_providers = !match && Array.isArray(config.custom_providers)
        ? config.custom_providers.filter(row => row !== entry) : config.custom_providers;
    }
    if (key && exclusive(key, entry, preset.id) && env?.[key]?.is_set) plan.deleteEnv = key;
  }

  function migrate(id: string, entry: Config, builtin?: ProviderPreset) {
    if (entry?.api_key == null && entry?.apiKey == null) return entry;
    const inline = inlineProviderApiKey(entry);
    const existing = providerKeyEnv(entry);
    const configured = configuredKey(existing, builtin?.apiKeyLabel.trim());
    if (configured || !inline) return withProviderKeyEnv(entry, configured || existing);
    return withProviderKeyEnv(entry, envReference(inline) ?? stage(id, entry, inline, builtin));
  }

  // providers is replace_keys in Core, custom_providers is a YAML list.
  // Every sibling in a replaced block must survive without echoing plaintext.
  const patch = plan.patch;
  if (next.providers !== config.providers) {
    patch.providers = Object.fromEntries(Object.entries(asRecord(next.providers)).map(([id, entry]) =>
      [id, migrate(id, entry, providers.find(p => p.id === id))]));
  }
  if (next.custom_providers !== config.custom_providers) {
    patch.custom_providers = next.custom_providers.map((entry: Config) =>
      migrate(normalizeCustomProviderId(entry?.provider_key ?? entry?.name), entry));
  }
  if (next.model !== config.model) {
    patch.model = next.model;
    if (Object.hasOwn(asRecord(config.model), "apiKey") || Object.hasOwn(asRecord(next.model), "apiKey")) {
      patch.model = { ...next.model, apiKey: null };
    }
    if (next.model.default && "model_context_length" in next &&
        ("changes" in action || ("follow" in action && "model_context_length" in action.follow.source))) {
      patch.model_context_length = next.model_context_length;
    }
  }
  if (next.desktop !== config.desktop) patch.desktop = { models: { provider_order: next.desktop.models.provider_order } };
  if (next.auxiliary !== config.auxiliary) {
    patch.auxiliary = Object.fromEntries(Object.entries(asRecord(next.auxiliary))
      .filter(([id, slot]) => slot !== config.auxiliary[id])
      .map(([id, slot]) => [id, { ...slot, api_key: null, key_env: null, api_key_env: null }]));
  }
  plan.envUpdates = Array.from(writes, ([key, value]) => ({ key, value }));
  return plan;
}

export async function writeProviderEnv(
  plan: Pick<ProviderWrite, "envUpdates">, write: (update: EnvWrite) => Promise<unknown>, active: () => boolean,
): Promise<boolean> {
  for (const update of plan.envUpdates) {
    if (!active()) return false;
    const result = await write(update);
    if (asRecord(result).ok === false) throw new Error(`保存 ${update.key} 失败，未提交模型配置。`);
  }
  return active();
}

// These callers can address another profile or run without an active settings page.
export function readProviderEnv(profile: string) {
  return fetchJSON(withProfileQuery("/api/env", profile), undefined, EnvVarsResponse);
}

export function putProviderEnv(profile: string, update: EnvWrite) {
  return putJSON(withProfileQuery("/api/env", profile), update, MutationOkResponse);
}
