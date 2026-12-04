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
    return "所选模型属于 OpenCode Free，与当前服务商不一致。";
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
  return advertised ? null : "当前内核没有提供已保存的 OpenCode Free 服务。";
}
