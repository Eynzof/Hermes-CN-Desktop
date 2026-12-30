import type { SessionSummary } from "@hermes/protocol";

export type SourceGroup = "builtin" | "im" | "webhook";
export type SessionOriginCategory = "local" | "im";

export const MOBILE_ORIGIN_LABEL = "手机端";
export const MOBILE_CHANNEL_KEY = "mobile";

export interface SourceMeta {
  key: string;
  label: string;
  group: SourceGroup;
  tone: string;
}

const CHANNEL_ALIASES: Record<string, string> = {
  gui: "desktop",
  desktop: "desktop",
  gateway: "desktop",
  weixin: "wechat",
  wechat: "wechat",
  qqbot: "qq",
  qq: "qq",
  lark: "feishu",
  feishu: "feishu",
  tg: "telegram",
  telegram: "telegram",
  wecom: "wecom",
  dingtalk: "dingtalk",
  slack: "slack",
  discord: "discord",
  whatsapp: "whatsapp",
  mobile: MOBILE_CHANNEL_KEY,
};

const KNOWN: Record<string, Omit<SourceMeta, "key">> = {
  web: { label: "网页", group: "builtin", tone: "web" },
  gui: { label: "桌面端", group: "builtin", tone: "web" },
  desktop: { label: "桌面端", group: "builtin", tone: "web" },
  gateway: { label: "桌面端", group: "builtin", tone: "web" },
  local: { label: "本地", group: "builtin", tone: "web" },
  mobile: { label: MOBILE_ORIGIN_LABEL, group: "builtin", tone: "mobile" },
  cli: { label: "CLI", group: "builtin", tone: "cli" },
  tui: { label: "TUI", group: "builtin", tone: "tui" },
  dashboard: { label: "内置网页", group: "builtin", tone: "dashboard" },
  api: { label: "API", group: "builtin", tone: "cli" },
  cron: { label: "定时任务", group: "builtin", tone: "cli" },
  wechat: { label: "微信", group: "im", tone: "wechat" },
  weixin: { label: "微信", group: "im", tone: "wechat" },
  wecom: { label: "企业微信", group: "im", tone: "wecom" },
  feishu: { label: "飞书", group: "im", tone: "feishu" },
  lark: { label: "飞书", group: "im", tone: "feishu" },
  qq: { label: "QQ", group: "im", tone: "qq" },
  qqbot: { label: "QQ", group: "im", tone: "qq" },
  telegram: { label: "Telegram", group: "im", tone: "tg" },
  slack: { label: "Slack", group: "im", tone: "slack" },
  discord: { label: "Discord", group: "im", tone: "discord" },
  whatsapp: { label: "WhatsApp", group: "im", tone: "whatsapp" },
  dingtalk: { label: "钉钉", group: "im", tone: "dingtalk" },
};

const NON_IM_PLATFORM_KEYS = new Set([
  "api_server",
  "api-server",
  "apiserver",
  "http",
  "ws",
  "websocket",
  "webhook_server",
  "gateway",
  "local",
  "web",
  "gui",
  "desktop",
  "cli",
  "tui",
  "cron",
  "dashboard",
  "api",
  "mobile",
  "unknown",
]);

export function canonicalChannelKey(source: string | undefined | null): string {
  const key = (source ?? "").trim().toLowerCase();
  if (!key) return "unknown";
  return CHANNEL_ALIASES[key] ?? key;
}

/**
 * Parse a `status.gateway_platforms` key (which may be profile-namespaced like
 * `"alpha:weixin"` or `"work:feishu"`) into its canonical IM channel key.
 * Returns `null` for non-IM services such as `api_server`, `web`, or `cli`.
 */
export function parseStatusPlatformChannelKey(rawKey: string | undefined | null): string | null {
  const trimmed = (rawKey ?? "").trim().toLowerCase();
  if (!trimmed) return null;
  const lastColon = trimmed.lastIndexOf(":");
  const bare = lastColon >= 0 ? trimmed.slice(lastColon + 1).trim() : trimmed;
  if (!bare || NON_IM_PLATFORM_KEYS.has(bare)) return null;
  const canonical = canonicalChannelKey(bare);
  if (!canonical || canonical === "unknown" || NON_IM_PLATFORM_KEYS.has(canonical)) return null;
  return getSourceMeta(canonical).group === "im" ? canonical : null;
}

export function getSourceMeta(source: string | undefined | null): SourceMeta {
  const key = (source ?? "").trim().toLowerCase();
  if (!key) return { key: "unknown", label: "未知", group: "builtin", tone: "unknown" };
  const known = KNOWN[key];
  if (known) return { key, ...known };
  return { key, label: source ?? key, group: "webhook", tone: "custom" };
}

export function isMobileClientKind(kind: string | undefined | null): boolean {
  return typeof kind === "string" && kind.trim().toLowerCase() === MOBILE_CHANNEL_KEY;
}

export function isMobileInitiatedSession(
  session: Pick<SessionSummary, "initiated_client_kind" | "source"> | null | undefined,
): boolean {
  if (!session) return false;
  return (
    isMobileClientKind(session.initiated_client_kind) ||
    (session.source ?? "").trim().toLowerCase() === MOBILE_CHANNEL_KEY
  );
}

export function isMobileLastActiveSession(
  session: Pick<SessionSummary, "last_client_kind"> | null | undefined,
): boolean {
  return Boolean(session && isMobileClientKind(session.last_client_kind));
}

export function isMobileSession(
  session:
    | Pick<SessionSummary, "initiated_client_kind" | "last_client_kind" | "source">
    | null
    | undefined,
): boolean {
  return isMobileInitiatedSession(session) || isMobileLastActiveSession(session);
}

export function hasMobilePendingClient(pending: readonly unknown[] | null | undefined): boolean {
  if (!Array.isArray(pending)) return false;
  for (const item of pending) {
    if (!item || typeof item !== "object") continue;
    const client = (item as { client?: unknown }).client;
    if (client && typeof client === "object") {
      if (isMobileClientKind((client as { kind?: unknown }).kind as string | undefined)) {
        return true;
      }
    }
  }
  return false;
}

export function mobileSessionTooltip(
  session:
    | Pick<SessionSummary, "initiated_client_kind" | "last_client_kind" | "source">
    | null
    | undefined,
): string {
  const initiated = isMobileInitiatedSession(session);
  const lastActive = isMobileLastActiveSession(session);
  if (initiated && lastActive) return "由手机端发起，最近也在手机端活跃";
  if (initiated) return "由手机端发起";
  if (lastActive) return "最近在手机端活跃";
  return "来自手机端";
}

export function isImSession(session: Pick<SessionSummary, "source"> | null | undefined): boolean {
  if (!session?.source) return false;
  const meta = getSourceMeta(session.source);
  return meta.group === "im" || meta.group === "webhook";
}

export function sessionOriginCategory(
  session: Pick<SessionSummary, "source"> | null | undefined,
): SessionOriginCategory {
  return isImSession(session) ? "im" : "local";
}

/**
 * Canonical channel key for filtering & badges:
 * - IM/webhook sessions resolve to their canonical platform key (`feishu`, `wechat`, `qq`, ...).
 * - Mobile sessions (non-IM) resolve to `"mobile"`.
 * - Other sessions resolve to their normalized source key.
 */
export function sessionChannelKey(
  session: Pick<SessionSummary, "source" | "initiated_client_kind" | "last_client_kind">,
): string {
  if (isImSession(session)) return canonicalChannelKey(session.source);
  if (isMobileSession(session)) return MOBILE_CHANNEL_KEY;
  return canonicalChannelKey(session.source);
}

/**
 * Every source/channel filter key that matches `session` under
 * `sessionMatchesChannelFilter`. Ensures filter chips and list filtering
 * always use the exact same predicate.
 */
export function sessionSourceFilterKeys(
  session: Pick<SessionSummary, "source" | "initiated_client_kind" | "last_client_kind">,
): string[] {
  const primary = canonicalChannelKey(session.source);
  const keys = [primary];
  if (isMobileSession(session) && primary !== MOBILE_CHANNEL_KEY) {
    keys.push(MOBILE_CHANNEL_KEY);
  }
  return keys;
}

export function sessionMatchesChannelFilter(
  session: Pick<SessionSummary, "source" | "initiated_client_kind" | "last_client_kind">,
  channelKey: string | null | undefined,
): boolean {
  if (!channelKey) return true;
  const target = canonicalChannelKey(channelKey);
  return sessionSourceFilterKeys(session).includes(target);
}

export function groupSourcesByCategory(
  sources: ReadonlyArray<{ key: string; count: number }>,
): Array<{ group: SourceGroup; label: string; items: SourceMeta[] }> {
  const groupOrder: SourceGroup[] = ["builtin", "im", "webhook"];
  const groupLabels: Record<SourceGroup, string> = {
    builtin: "内置",
    im: "消息平台",
    webhook: "自定义 Webhook",
  };
  const buckets: Record<SourceGroup, SourceMeta[]> = {
    builtin: [],
    im: [],
    webhook: [],
  };
  for (const { key } of sources) {
    const meta = getSourceMeta(key);
    buckets[meta.group].push(meta);
  }
  return groupOrder
    .filter((g) => buckets[g].length > 0)
    .map((g) => ({ group: g, label: groupLabels[g], items: buckets[g] }));
}
