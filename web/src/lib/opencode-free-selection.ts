import type { ModelOptionsResult } from "@hermes/protocol";

const freeProviderNames = new Set(["opencode-free", "opencode_free", "free"]);

export function freeSelectionProblem(
  provider: string | undefined,
  model: string | undefined,
  options: ModelOptionsResult | null,
): string | null {
  const owner = provider?.trim().toLowerCase() ?? "";
  const prefix = model?.match(/^([^/]+)\/.+/)?.[1].toLowerCase();
  const builtin = freeProviderNames.has(owner);
  const customOwner = owner.startsWith("custom:") ? owner.slice("custom:".length) : "";
  const retiredPrefix = prefix && freeProviderNames.has(prefix) && (prefix !== "free" || !owner || owner === "auto");
  if (retiredPrefix && !builtin && customOwner !== prefix) {
    return "模型指定了 OpenCode Free，当前服务与它不一致。";
  }
  if (!builtin) return null;
  if (!options) return "正在确认当前内核是否提供 OpenCode Free。";
  const advertised = options.providers.some(row => {
    const slug = row.slug.toLowerCase();
    if (row.authenticated === false || row.route_conflict) return false;
    if (row.is_user_defined || row.source === "user-config" || slug.startsWith("custom:")) {
      return slug === owner || slug === `custom:${owner}`;
    }
    return freeProviderNames.has(slug);
  });
  return advertised ? null : "当前内核未提供已保存的 OpenCode Free 免费服务。";
}
