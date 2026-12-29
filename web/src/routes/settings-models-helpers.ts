import { useEffect, useState } from "react";
import {
  desktopRuntimeProvider,
  providerHasSavedConfigEntry,
  providerHasSavedCredentials,
  type EnvVarPreviewMap,
  type ProviderGroup,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import { downloadExternalImageFile } from "@/lib/transport";

const SUBSCRIPTION_PLAN_PROVIDER_IDS = new Set([
  "alibaba-coding-cn",
  "zai-coding-cn",
  "zai-coding-global",
  "volcengine-ark-coding",
  "minimax-cn",
  "stepfun-step-plan",
  "xiaomi-token-plan",
  "cp.compshare.cn",
  "opencode-go",
]);

const RELAY_PROVIDER_IDS = new Set([
  "openrouter",
  "siliconflow",
  "modelscope",
  "modelverse",
  "packycode",
  "ccsub",
  "apikeyfun",
  "aigocode",
  "rightcode",
  "aicodemirror",
  "sssaicode",
  "micu",
  "nekocode",
  "cubence",
]);

/**
 * Classifies a provider into display groups (`official | plan | relay`),
 * preferring explicit `provider.group` from unified remote config before
 * falling back to built-in heuristics.
 */
export function classifyProviderGroup(provider: ProviderPreset): ProviderGroup {
  if (provider.isCustom) return "official";
  if (provider.group === "official" || provider.group === "plan" || provider.group === "relay") {
    return provider.group;
  }
  if (SUBSCRIPTION_PLAN_PROVIDER_IDS.has(provider.id)) return "plan";
  if (RELAY_PROVIDER_IDS.has(provider.id)) return "relay";
  if (
    /\b(plan|coding)\b/i.test(provider.name) ||
    provider.id.includes("coding") ||
    provider.id.includes("plan")
  ) {
    return "plan";
  }
  if (provider.promotion?.badge && provider.apiMode !== "chat_completions") return "relay";
  return "official";
}

export function groupProvidersForDisplay(
  providers: ProviderPreset[],
): Array<{ id: ProviderGroup; label: string; items: ProviderPreset[] }> {
  const official: ProviderPreset[] = [];
  const plan: ProviderPreset[] = [];
  const relay: ProviderPreset[] = [];
  for (const provider of providers) {
    const group = classifyProviderGroup(provider);
    if (group === "plan") plan.push(provider);
    else if (group === "relay") relay.push(provider);
    else official.push(provider);
  }
  return [
    { id: "official" as const, label: "官方直连", items: official },
    { id: "plan" as const, label: "按月套餐（API Key）", items: plan },
    { id: "relay" as const, label: "中转与聚合", items: relay },
  ].filter((group) => group.items.length > 0);
}

/**
 * Applies `hiddenProviderIds` from unified remote config while guaranteeing
 * configured or currently active providers are never hidden from users.
 */
export function filterVisibleCatalogProviders(
  providers: readonly ProviderPreset[],
  hiddenProviderIds: readonly string[] | undefined,
  config: Record<string, any> | undefined,
  resolvedEnvVars: EnvVarPreviewMap,
  currentProviderId: string,
): ProviderPreset[] {
  if (!hiddenProviderIds || hiddenProviderIds.length === 0) {
    return [...providers];
  }
  const hiddenSet = new Set(hiddenProviderIds);
  return providers.filter((provider) => {
    if (!hiddenSet.has(provider.id)) return true;
    if (
      currentProviderId === provider.id ||
      currentProviderId === desktopRuntimeProvider(provider.id)
    ) {
      return true;
    }
    return (
      providerHasSavedCredentials(config, provider.id, resolvedEnvVars, provider) ||
      providerHasSavedConfigEntry(config, provider.id)
    );
  });
}

const remoteProviderIconCache = new Map<string, string | null>();
const remoteProviderIconPending = new Map<string, Promise<string | null>>();

function loadRemoteProviderIconDataUrl(url: string): Promise<string | null> {
  if (remoteProviderIconCache.has(url)) {
    return Promise.resolve(remoteProviderIconCache.get(url) ?? null);
  }
  let pending = remoteProviderIconPending.get(url);
  if (!pending) {
    pending = downloadExternalImageFile(url)
      .then(
        (file) =>
          new Promise<string | null>((resolve) => {
            if (!file.type.startsWith("image/")) {
              resolve(null);
              return;
            }
            const reader = new FileReader();
            reader.addEventListener(
              "load",
              () => {
                resolve(
                  typeof reader.result === "string" && reader.result.startsWith("data:image/")
                    ? reader.result
                    : null,
                );
              },
              { once: true },
            );
            reader.addEventListener("error", () => resolve(null), { once: true });
            reader.readAsDataURL(file);
          }),
      )
      .catch(() => null)
      .then((dataUrl) => {
        remoteProviderIconCache.set(url, dataUrl);
        remoteProviderIconPending.delete(url);
        return dataUrl;
      });
    remoteProviderIconPending.set(url, pending);
  }
  return pending;
}

export function useRemoteProviderIcon(iconUrl: string | undefined): string | null {
  const [dataUrl, setDataUrl] = useState<string | null>(() =>
    iconUrl && remoteProviderIconCache.has(iconUrl)
      ? (remoteProviderIconCache.get(iconUrl) ?? null)
      : null,
  );
  useEffect(() => {
    if (!iconUrl) {
      setDataUrl(null);
      return;
    }
    let alive = true;
    void loadRemoteProviderIconDataUrl(iconUrl).then((resolved) => {
      if (alive) setDataUrl(resolved);
    });
    return () => {
      alive = false;
    };
  }, [iconUrl]);
  return dataUrl;
}
