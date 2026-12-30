import type { ImRedactedValue } from "@hermes/protocol";
import {
  last,
  splitAllowedUsers,
  uniqueAllowedUserCount,
  type DmPolicy,
} from "./shared";

export function resolveWeixinSavedDmPolicy(
  configured: Record<string, ImRedactedValue>,
  lastSavedDmPolicy: DmPolicy | null,
): DmPolicy {
  const raw = (configured.WEIXIN_DM_POLICY?.value ?? configured.WEIXIN_DM_POLICY?.redactedValue)
    ?.trim()
    .toLowerCase();
  if (raw === "open" || configured.WEIXIN_ALLOW_ALL_USERS?.value?.trim().toLowerCase() === "true") {
    return "open";
  }
  if (raw === "allowlist") return "allowlist";
  return lastSavedDmPolicy ?? "pairing";
}

export function hasExplicitWeixinSavedPolicy(
  configured: Record<string, ImRedactedValue>,
  lastSavedDmPolicy: DmPolicy | null,
): boolean {
  return Boolean(
    configured.WEIXIN_DM_POLICY?.isSet ||
      configured.WEIXIN_ALLOW_ALL_USERS?.value?.trim().toLowerCase() === "true" ||
      lastSavedDmPolicy !== null,
  );
}

export function formatWeixinAllowlistSummary(
  allowedUsers?: ImRedactedValue | null,
): string | null {
  if (!allowedUsers?.isSet) return null;
  const raw = allowedUsers.value?.trim();
  if (raw) {
    const count = uniqueAllowedUserCount(raw);
    if (count > 1) return `已允许 ${count} 位成员私聊`;
    if (count === 1) return `白名单（${last(allowedUsers)}）`;
  }
  const redacted = allowedUsers.redactedValue?.trim();
  if (redacted) {
    const parts = splitAllowedUsers(redacted);
    if (parts.length > 1) return `已允许 ${parts.length} 位成员私聊`;
    return `白名单（${redacted}）`;
  }
  return "已配置私聊白名单";
}
