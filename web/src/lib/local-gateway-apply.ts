import { planProviderWrite, type ProviderWrite } from "./provider-settings-write";
import { inlineProviderApiKey, providerKeyEnv } from "./provider-catalog-parts/config-updates";
import type {
  EnvVarInfo,
  DiscoveredEnvKey,
  DiscoveredGatewayApiMode,
  DiscoveredGatewayRoute,
  DiscoveredLocalGateway,
} from "@hermes/protocol";
import {
  customProviderPresetsFromConfig,
  desktopRuntimeProvider,
  getProviderEntry,
  sortProvidersForModelsPage,
  type ProviderApiMode,
  type ProviderPreset,
  type ProviderTransport,
} from "@/lib/provider-catalog";

const MIN_RECOMMENDED_CONTEXT_WINDOW = 64_000;

export interface AppliedLocalGatewayPlan {
  nextConfig: Record<string, unknown>;
  envUpdates: ProviderWrite["envUpdates"];
  primaryProviderId: string;
  primaryProviderName: string;
  primaryModel: string;
  routeCount: number;
  savedProviderIds: string[];
}

export interface AppliedEnvKeyPlan {
  nextConfig: Record<string, unknown>;
  envUpdates: ProviderWrite["envUpdates"];
  providerId: string;
  runtimeProviderId: string;
  providerName: string;
  model: string;
  envKeyToWrite: string;
}

function transportForApiMode(apiMode: DiscoveredGatewayApiMode): ProviderTransport {
  switch (apiMode) {
    case "anthropic_messages":
      return "anthropic_messages";
    case "codex_responses":
      return "codex_responses";
    default:
      return "openai_chat";
  }
}

function placeholderApiKeyForGateway(kind: DiscoveredLocalGateway["kind"]): string {
  switch (kind) {
    case "magpie":
      return "magpie-local";
    case "ollama":
      return "ollama";
    default:
      return "local";
  }
}

function routeToProviderPreset(route: DiscoveredGatewayRoute): ProviderPreset {
  const apiMode: ProviderApiMode = route.apiMode;
  const defaultModel = route.models[0]?.id ?? "";
  return {
    id: route.providerId,
    name: route.label,
    vendor: "本地部署",
    region: "cn",
    baseUrl: route.baseUrl,
    apiMode,
    transport: transportForApiMode(route.apiMode),
    apiKeyLabel: "API Key",
    defaultModel,
    models: route.models.map((item) => ({
      id: item.id,
      ...(typeof item.contextLength === "number" && item.contextLength > 0
        ? { contextWindow: item.contextLength }
        : {}),
      supportsTools: true,
    })),
    isCustom: true,
  };
}

/**
 * 将已发现的本机网关路由写入 `config.yaml` 更新对象：
 * - 多协议网关（如 Magpie）拆成多条自定义服务商路由（Anthropic / Responses / OpenAI），
 *   各自保留原生端点、模型列表与 `context_length` 元数据；
 * - 若该路由已存过自定义 `api_key`，保留用户原值，不覆盖；
 * - 将第一条有模型的路由设为当前活跃模型，并置顶新写入的服务商排序。
 */
export function buildLocalGatewayConfigUpdate(
  config: Record<string, unknown>,
  gateway: DiscoveredLocalGateway,
  catalogProviders: ProviderPreset[],
  env?: Record<string, EnvVarInfo>,
): AppliedLocalGatewayPlan | null {
  const usableRoutes = gateway.routes.filter(
    (route) => route.baseUrl.trim() && route.models.length > 0 && route.models[0].id.trim(),
  );
  if (usableRoutes.length === 0) return null;

  const placeholderKey = placeholderApiKeyForGateway(gateway.kind);
  const routePresets = usableRoutes.map(routeToProviderPreset);
  const primaryPreset = routePresets[0];
  const primaryRoute = usableRoutes[0];
  const primaryModel = primaryRoute.models[0];
  const contextWindow =
    typeof primaryModel.contextLength === "number" &&
    primaryModel.contextLength >= MIN_RECOMMENDED_CONTEXT_WINDOW
      ? String(primaryModel.contextLength)
      : "";

  const existingCustom = customProviderPresetsFromConfig(config, catalogProviders);
  const existingOrderedIds = sortProvidersForModelsPage(
    [...catalogProviders, ...existingCustom],
    config,
  ).map((item) => item.id);
  const savedProviderIds = routePresets.map((preset) => preset.id);
  const savedSet = new Set(savedProviderIds);
  const nextOrder = [
    ...savedProviderIds,
    ...existingOrderedIds.filter((id) => !savedSet.has(id)),
  ];
  const plan = planProviderWrite(config, catalogProviders, env, {
    order: nextOrder,
    changes: routePresets.map((preset, index) => {
      const entry = getProviderEntry(config, preset.id);
      const apiKey = inlineProviderApiKey(entry) || providerKeyEnv(entry) ? "" : placeholderKey;
      return { preset, current: index === 0, input: {
        apiKey, baseUrl: preset.baseUrl, model: preset.defaultModel, contextWindow,
      } };
    }),
  });

  return {
    nextConfig: plan.patch,
    envUpdates: plan.envUpdates,
    primaryProviderId: primaryPreset.id,
    primaryProviderName: primaryPreset.name,
    primaryModel: primaryModel.id,
    routeCount: routePresets.length,
    savedProviderIds,
  };
}

/** 按白名单环境变量条目匹配内置目录预设（先按 providerId，再按 apiKeyLabel/aliases）。 */
export function resolveEnvKeyTargetPreset(
  envKey: DiscoveredEnvKey,
  catalogProviders: ProviderPreset[],
): ProviderPreset | undefined {
  const byId = catalogProviders.find((item) => item.id === envKey.providerId);
  if (byId) return byId;
  return catalogProviders.find(
    (item) =>
      item.apiKeyLabel === envKey.envVar ||
      Boolean(item.apiKeyAliases?.includes(envKey.envVar)),
  );
}

/** 构造显式导入环境变量 API Key 后的配置更新对象。 */
export function buildEnvKeyConfigUpdate(
  config: Record<string, unknown>,
  preset: ProviderPreset,
  importedApiKey: string,
  catalog: ProviderPreset[] = [preset],
  env?: Record<string, EnvVarInfo>,
): AppliedEnvKeyPlan {
  const plan = planProviderWrite(config, catalog, env, {
    changes: [{ preset, current: true, input: {
      apiKey: importedApiKey, baseUrl: preset.baseUrl, model: preset.defaultModel,
    } }],
  });
  return {
    nextConfig: plan.patch,
    envUpdates: plan.envUpdates,
    providerId: preset.id,
    runtimeProviderId: desktopRuntimeProvider(preset.id),
    providerName: preset.name,
    model: preset.defaultModel,
    envKeyToWrite: preset.apiKeyLabel,
  };
}
