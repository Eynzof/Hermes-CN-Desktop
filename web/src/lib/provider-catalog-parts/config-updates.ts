import type {
  CurrentEndpoint,
  CurrentProviderSelection,
  EnvVarPreviewMap,
  ProviderApiMode,
  ProviderCatalogModel,
  ProviderConfigInput,
  ProviderPreset,
} from "./types";

export function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

export function normalizeCustomProviderId(value: unknown): string {
  const name = String(value ?? "")
    .trim()
    .replace(/^custom:/i, "")
    .toLowerCase()
    .replace(/\s+/g, "-");
  return name ? `custom:${name}` : "";
}

/**
 * 把用户在输入框里填的上下文窗口字符串解析成后端要的整数。
 * 空串 / 非数字 / 负数 → 0（= 让后端自动探测）；小数向下取整。
 */
export function parseContextWindowInput(raw: string | undefined): number {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.floor(parsed);
}

function configuredProviderApiMode(entry: Record<string, any>): ProviderApiMode {
  const mode = String(entry.api_mode ?? entry.transport ?? "").trim();
  if (mode === "anthropic_messages" || mode === "codex_responses") return mode;
  return "chat_completions";
}

function configuredProviderModels(entry: Record<string, any>): ProviderCatalogModel[] {
  const models = asRecord(entry.models);
  return Object.entries(models).map(([id, raw]) => {
    const metadata = asRecord(raw);
    const contextWindow = Number(metadata.context_length ?? metadata.contextWindow ?? 0);
    return {
      id,
      ...(Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(typeof metadata.supports_vision === "boolean" ? { supportsVision: metadata.supports_vision } : {}),
      ...(typeof metadata.supports_tools === "boolean" ? { supportsTools: metadata.supports_tools } : {}),
      ...(typeof metadata.supports_reasoning === "boolean" ? { supportsReasoning: metadata.supports_reasoning } : {}),
    };
  });
}

export function configuredProviderBaseUrl(entry: Record<string, any>): string {
  return String(entry.base_url ?? entry.url ?? entry.api ?? "").trim();
}

function isLocalProviderBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "localhost" ||
      host === "127.0.0.1" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local");
  } catch {
    return false;
  }
}

function customProviderPreset(
  id: string,
  entry: Record<string, any>,
  current: CurrentProviderSelection | undefined,
): ProviderPreset {
  const models = configuredProviderModels(entry);
  const currentModel = current?.provider === id ? String(current.model ?? "").trim() : "";
  const defaultModel = String(entry.model ?? entry.default_model ?? "").trim()
    || currentModel
    || models[0]?.id
    || "";
  if (defaultModel && !models.some((model) => model.id === defaultModel)) {
    models.unshift({ id: defaultModel, supportsTools: true });
  }
  const apiMode = configuredProviderApiMode(entry);
  const baseUrl = configuredProviderBaseUrl(entry);

  return {
    id,
    name: String(entry.name ?? "").trim() || id.replace(/^custom:/, ""),
    vendor: isLocalProviderBaseUrl(baseUrl) ? "本地部署" : "自定义",
    region: "cn",
    baseUrl,
    apiMode,
    transport: apiMode === "anthropic_messages"
      ? "anthropic_messages"
      : apiMode === "codex_responses"
        ? "codex_responses"
        : "openai_chat",
    apiKeyLabel: "API Key",
    defaultModel,
    models,
    isCustom: true,
  };
}

/**
 * Build the Models-page custom cards from both Core config generations.
 *
 * CLI-created endpoints still live in the list-shaped `custom_providers`, while
 * newer dashboard saves use the keyed `providers` map. Core deliberately reads
 * both; the desktop must do the same or a working CLI endpoint disappears here.
 */
export function customProviderPresetsFromConfig(
  config: Record<string, any> | undefined,
  catalogProviders: ProviderPreset[],
  current?: CurrentProviderSelection,
): ProviderPreset[] {
  const knownIds = new Set(catalogProviders.map((provider) => provider.id));
  const result = new Map<string, ProviderPreset>();

  for (const [key, raw] of Object.entries(asRecord(config?.providers))) {
    if (knownIds.has(key)) continue;
    const entry = asRecord(raw);
    if (!configuredProviderBaseUrl(entry)) continue;
    const id = normalizeCustomProviderId(key);
    if (!id || knownIds.has(id)) continue;
    result.set(id, customProviderPreset(id, entry, current));
  }

  const legacyProviders = Array.isArray(config?.custom_providers)
    ? config.custom_providers
    : [];
  for (const raw of legacyProviders) {
    const entry = asRecord(raw);
    if (!configuredProviderBaseUrl(entry)) continue;
    const id = normalizeCustomProviderId(entry.provider_key ?? entry.name);
    if (!id || knownIds.has(id) || result.has(id)) continue;
    result.set(id, customProviderPreset(id, entry, current));
  }

  return Array.from(result.values());
}

export function resolveSelectedProvider(
  providers: ProviderPreset[],
  selectedProviderId: string,
  currentProviderId: string,
): ProviderPreset | undefined {
  return providers.find((provider) => provider.id === selectedProviderId)
    ?? providers.find((provider) => provider.id === currentProviderId)
    ?? providers[0];
}

function cleanModels(models: ProviderCatalogModel[]): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    models.map((model) => [
      model.id,
      {
        ...(model.contextWindow ? { context_length: model.contextWindow } : {}),
        ...(model.supportsVision != null ? { supports_vision: model.supportsVision } : {}),
        ...(model.supportsTools != null ? { supports_tools: model.supportsTools } : {}),
        ...(model.supportsReasoning != null ? { supports_reasoning: model.supportsReasoning } : {}),
      },
    ]),
  );
}

function providerConfigKey(config: Record<string, any> | undefined, providerId: string): string | undefined {
  const providers = asRecord(config?.providers);
  if (Object.hasOwn(providers, providerId)) return providerId;
  const bareId = providerId.replace(/^custom:/i, "");
  if (bareId !== providerId && Object.hasOwn(providers, bareId)) return bareId;
  return undefined;
}

function legacyCustomProviderIndex(config: Record<string, any> | undefined, providerId: string): number {
  const providers = Array.isArray(config?.custom_providers) ? config.custom_providers : [];
  return providers.findIndex((raw) => {
    const entry = asRecord(raw);
    return normalizeCustomProviderId(entry.provider_key ?? entry.name) === providerId;
  });
}

export function getProviderEntry(config: Record<string, any> | undefined, providerId: string): Record<string, any> {
  const configKey = providerConfigKey(config, providerId);
  if (configKey) return asRecord(asRecord(config?.providers)[configKey]);
  const legacyIndex = legacyCustomProviderIndex(config, providerId);
  return legacyIndex >= 0 ? asRecord(config?.custom_providers[legacyIndex]) : {};
}

function isStepfunPaygUrl(url: unknown): boolean {
  return typeof url === "string" && url.trim().replace(/\/+$/, "") === "https://api.stepfun.com/v1";
}

// cn.19 reserves the bare "stepfun" identity for the CLI Step Plan.
export function desktopRuntimeProvider(catalogId: string): string {
  return catalogId === "stepfun" ? "custom:stepfun" : catalogId;
}

/** Only reuse a top-level credential when the current model belongs to this provider. */
export function getStoredProviderApiKey(config: Record<string, any>, providerId: string): string {
  const entryKey = getProviderEntry(config, providerId).api_key;
  if (typeof entryKey === "string" && entryKey.trim()) return entryKey.trim();
  const model = asRecord(config.model);
  if ((model.provider !== providerId && model.provider !== desktopRuntimeProvider(providerId)) || typeof model.api_key !== "string") return "";
  if (providerId === "stepfun" && !isStepfunPaygUrl(model.base_url)) return "";
  return model.api_key.trim();
}

function bindStepfunPaygKey(entry: Record<string, any>): void {
  delete entry.api_key_env;
  if (entry.api_key) delete entry.key_env;
  else entry.key_env = "STEP_API_KEY";
}

export function needsStepfunPaygRepair(config: Record<string, any> | undefined, current?: CurrentEndpoint): boolean {
  return current?.provider === "stepfun" && Boolean(current.model) &&
    isStepfunPaygUrl(current.base_url) && isStepfunPaygUrl(getProviderEntry(config, "stepfun").base_url);
}

function stepfunPaygProviderUpdate(config: Record<string, any>): Record<string, any> {
  const entry = getProviderEntry(config, "stepfun");
  if (!entry.base_url) return {};
  const expectedEnv = entry.api_key ? undefined : "STEP_API_KEY";
  if (entry.key_env === expectedEnv && !entry.api_key_env) return {};
  const updated = { ...entry };
  bindStepfunPaygKey(updated);
  return { providers: { ...config.providers, stepfun: updated } };
}

export function stepfunPaygRepairUpdate(config: Record<string, any>): Record<string, any> {
  return { ...stepfunPaygProviderUpdate(config), model: { provider: desktopRuntimeProvider("stepfun") } };
}

export function buildPickerDefaultUpdate(
  config: Record<string, any>,
  selection: { provider?: string; model: string },
): Record<string, any> {
  const { provider } = selection;
  const model = { ...asRecord(config.model), provider, default: selection.model };
  if (provider === "stepfun") {
    // The bare CLI identity resolves its URL and subscription key from Core.
    return { model: { ...model, base_url: null, api_key: null } };
  }
  if (provider !== "custom:stepfun" && provider !== "stepfun-step-plan") return { ...config, model };
  const entry = getProviderEntry(config, provider);
  // Dashboard merges model fields. Replace the previous endpoint and credential
  // together when the same model is offered by both billing plans.
  return {
    ...(provider === "custom:stepfun" ? stepfunPaygProviderUpdate(config) : {}),
    model: { ...model, base_url: entry.base_url || null, api_key: entry.api_key || null },
  };
}

function providerKeyForSave(config: Record<string, any>, id: string, entry: Record<string, any>): string {
  if (id === "stepfun" || id === "stepfun-step-plan") return getStoredProviderApiKey(config, id);
  return String(entry.api_key || asRecord(config.model).api_key || "");
}

export function maskSecretPreview(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length < 12) return "***";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function envPreview(envVars: EnvVarPreviewMap | undefined, key: string | undefined): string | undefined {
  const envKey = key?.trim();
  if (!envKey) return undefined;
  const info = envVars?.[envKey];
  if (!info?.is_set) return undefined;
  const preview = info.redacted_value?.trim();
  return preview || undefined;
}

export function providerApiKeyLabels(provider: ProviderPreset): string[] {
  const labels = [provider.apiKeyLabel, ...(provider.apiKeyAliases ?? [])]
    .map((key) => key.trim())
    .filter(Boolean);
  return Array.from(new Set(labels));
}

export function getProviderCredentialPreview(
  config: Record<string, any> | undefined,
  envVars: EnvVarPreviewMap | undefined,
  provider: ProviderPreset,
): string | undefined {
  const entry = getProviderEntry(config, provider.id);
  for (const key of providerApiKeyLabels(provider)) {
    const previewFromProviderEnv = envPreview(envVars, key);
    if (previewFromProviderEnv) return previewFromProviderEnv;
  }

  const previewFromEntryEnv = envPreview(envVars, String(entry.key_env || ""));
  if (previewFromEntryEnv) return previewFromEntryEnv;

  const rawApiKey = typeof entry.api_key === "string" ? entry.api_key : "";
  return rawApiKey.trim() ? maskSecretPreview(rawApiKey) : undefined;
}

export function providerHasSavedCredentials(
  config: Record<string, any> | undefined,
  providerId: string,
  envVars?: EnvVarPreviewMap,
  provider?: ProviderPreset,
): boolean {
  const entry = getProviderEntry(config, providerId);
  if (provider && providerApiKeyLabels(provider).some((key) => envVars?.[key]?.is_set)) return true;
  const keyEnv = typeof entry.key_env === "string" ? entry.key_env : "";
  if (keyEnv && envVars?.[keyEnv]?.is_set) return true;
  const baseUrl = typeof entry.base_url === "string" ? entry.base_url : provider?.baseUrl ?? "";
  const model = typeof entry.model === "string" ? entry.model : provider?.defaultModel ?? "";
  if (provider?.isCustom && baseUrl && model && isLocalProviderBaseUrl(baseUrl)) return true;
  return Boolean(entry.api_key || entry.key_env);
}

export function buildProviderConfigUpdate(
  config: Record<string, any>,
  preset: ProviderPreset,
  input: ProviderConfigInput,
): Record<string, any> {
  const configWithProvider = buildProviderSettingsUpdate(config, preset, input);
  return buildCurrentModelConfigUpdate(configWithProvider, preset, input);
}

export function buildProviderSettingsUpdate(
  config: Record<string, any>,
  preset: ProviderPreset,
  input: ProviderConfigInput,
): Record<string, any> {
  const providers = asRecord(config.providers);
  const configKey = providerConfigKey(config, preset.id);
  const legacyIndex = configKey ? -1 : legacyCustomProviderIndex(config, preset.id);
  const existingProvider = getProviderEntry(config, preset.id);
  const nextApiKey = input.apiKey.trim() || providerKeyForSave(config, preset.id, existingProvider);
  const baseUrl = input.baseUrl.trim() || preset.baseUrl;
  const model = input.model.trim() || preset.defaultModel;
  const providerEntry: Record<string, any> = {
    ...existingProvider,
    name: preset.name,
    base_url: baseUrl,
    api_mode: preset.apiMode,
    transport: preset.transport,
    model,
    models: cleanModels(preset.models),
  };

  if (nextApiKey) providerEntry.api_key = nextApiKey;
  else delete providerEntry.api_key;
  if (preset.id === "stepfun") bindStepfunPaygKey(providerEntry);

  if (legacyIndex >= 0) {
    const customProviders = [...config.custom_providers];
    customProviders[legacyIndex] = providerEntry;
    return {
      ...config,
      custom_providers: customProviders,
    };
  }

  return {
    ...config,
    providers: {
      ...providers,
      [configKey ?? preset.id]: providerEntry,
    },
  };
}

export function buildCurrentModelConfigUpdate(
  config: Record<string, any>,
  preset: ProviderPreset,
  input: ProviderConfigInput,
): Record<string, any> {
  const existingProvider = getProviderEntry(config, preset.id);
  const existingModel = asRecord(config.model);
  const nextApiKey = input.apiKey.trim() || providerKeyForSave(config, preset.id, existingProvider);
  const baseUrl = input.baseUrl.trim() || String(existingProvider.base_url || preset.baseUrl);
  const model = input.model.trim() || String(existingProvider.model || preset.defaultModel);

  // The Dashboard merges model subkeys. An env-only selection must clear the previous inline key.
  const modelCredentials: Record<string, unknown> = {};
  if (nextApiKey) modelCredentials.api_key = nextApiKey;
  else if (preset.id === "stepfun" || preset.id === "stepfun-step-plan") modelCredentials.api_key = null;

  return {
    ...config,
    model: {
      ...existingModel,
      provider: desktopRuntimeProvider(preset.id),
      default: model,
      base_url: baseUrl,
      api_mode: preset.apiMode,
      ...modelCredentials,
    },
    // 顶层字段，由后端 _denormalize_config_from_web() 落盘为 model.context_length。
    // 覆盖值绑定「当前模型」语义：切到新模型时用户没填即写回 0，自动重置旧覆盖，
    // 避免把上一个模型的窗口串到新模型。
    model_context_length: parseContextWindowInput(input.contextWindow),
  };
}

export function shouldPromoteProviderOnSave(
  modelInfo: { model?: string | null; provider?: string | null } | null | undefined,
): boolean {
  if (!modelInfo) return false;
  return !modelInfo.model?.trim() || !modelInfo.provider?.trim();
}

export function shouldUpdateDefaultModelOnSave(params: {
  currentProviderId: string;
  selectedProviderId: string;
  modelInfo?: { model?: string | null; provider?: string | null } | null;
}): boolean {
  if (shouldPromoteProviderOnSave(params.modelInfo)) return true;
  return Boolean(
    params.selectedProviderId &&
      params.currentProviderId &&
      params.currentProviderId === params.selectedProviderId,
  );
}

export function modelLifecycleNotice(providerId: string, model: string): string | undefined {
  if (providerId === "xiaomi" || providerId === "xiaomi-token-plan") {
    if (model === "mimo-v2.5-pro") return "小米已下线这个型号，请换用 MiMo V2.6 Pro。";
    if (model === "mimo-v2.5") return "小米已下线这个型号，请换用 MiMo V2.6 Flash。";
  }
  if (providerId !== "gemini") return;
  if (model === "gemini-2.5-pro" || model === "gemini-2.5-flash") {
    const replacement = model === "gemini-2.5-pro" ? "gemini-3.8-flash" : "gemini-3.5-flash-lite";
    return `Google 已弃用这个型号，2026 年 12 月 1 日起，使用它的请求会自动转到 ${replacement}。`;
  }
  if (model === "gemini-3.5-flash") return "Google 已把这个型号的请求自动转到 gemini-3.6-flash。";
}
