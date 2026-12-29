import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HOME_CHANNEL_CAPABILITY_KEYS,
  type HomeChannelCandidate,
  type HomeChannelPlatformRow,
  type SessionDetail,
  type SessionSummary,
} from "@hermes/protocol";
import { ChatPinIcon, ChatStarIcon } from "@hermes/icons";
import {
  captureHomeChannelWriteFence,
  isFenceAbortError,
  isWriteFenceValid,
  useMessagingChannels,
  useSetHomeChannel,
} from "@/hooks/use-home-channel";
import {
  formatHomeChannelLiveStatus,
  hasAnyReachableCapability,
  HOME_CHANNEL_CAPABILITY_LABELS,
  homeChannelReasonText,
  homeChannelSourceLabel,
  homeChannelTargetKey,
  parseHomeChannelError,
} from "@/lib/home-channel";
import { runtime } from "@/lib/runtime";
import { isImSession } from "@/lib/source-meta";
import s from "./detail-home-channel-action.module.css";

const CORE_HOME_PLATFORM_ALIASES: Record<string, string> = {
  lark: "feishu",
  wechat: "weixin",
  qq: "qqbot",
  tg: "telegram",
};
const NON_MESSAGING_HOME_SURFACES = new Set([
  "acp",
  "tool",
  "oneshot",
  "relay",
  "subagent",
  "local",
  "gui",
  "cli",
  "web",
  "webapp",
  "desktop",
  "gateway",
  "cron",
  "api",
]);
const VALID_PLATFORM_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const MAX_HOME_CHANNEL_NAME_LEN = 256;

/**
 * Sanitizes a fallback Home channel display name against Core's `HomeSelection`
 * Pydantic validator (rejects `${`, control chars/newlines, or >256 chars with 422).
 * Returns `null` when invalid so the caller omits `name` and Core fills the default.
 */
function sanitizeHomeChannelName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (raw.includes("${")) return null;
  const cleaned = raw
    .replace(/[\r\n]+/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_HOME_CHANNEL_NAME_LEN);
}

export interface HomeChannelActionFeedback {
  tone: "ok" | "info" | "warn" | "error";
  text: string;
}

export interface DetailHomeChannelActionProps {
  sessionId?: string | null;
  ownerProfile: string;
  sessionData?: SessionDetail | null;
  sessionSummary?: SessionSummary | null;
  sessionTitle?: string;
  hidden?: boolean;
  onFeedback?: (feedback: HomeChannelActionFeedback) => void;
}

/**
 * Maps session `source` aliases (`lark`, `wechat`, `qq`, `tg`) to the Core
 * `/api/messaging/channels` platform identifier (`feishu`, `weixin`, `qqbot`, `telegram`).
 */
export function normalizeHomeChannelPlatform(source?: string | null): string | null {
  const raw = typeof source === "string" ? source.trim().toLowerCase() : "";
  if (!raw || NON_MESSAGING_HOME_SURFACES.has(raw) || !isImSession({ source: raw })) return null;
  const normalized = CORE_HOME_PLATFORM_ALIASES[raw] ?? raw;
  if (NON_MESSAGING_HOME_SURFACES.has(normalized)) return null;
  return VALID_PLATFORM_RE.test(normalized) ? normalized : null;
}

interface ResolvedSessionTarget {
  chatId: string;
  threadId: string | null;
  name: string | null;
  candidate: HomeChannelCandidate | null;
}

function resolveSessionHomeTarget(
  platform: string,
  row: HomeChannelPlatformRow,
  sessionId: string | null | undefined,
  sessionData: SessionDetail | null | undefined,
  sessionSummary: SessionSummary | null | undefined,
  sessionTitle: string | undefined,
): ResolvedSessionTarget | null {
  const ids = new Set(
    [sessionId, sessionData?.id, sessionSummary?.id]
      .map((v) => (typeof v === "string" ? v.trim() : ""))
      .filter(Boolean),
  );
  const directChatId =
    sessionData?.chat_id?.trim() || sessionSummary?.chat_id?.trim() || "";
  const directThreadId =
    sessionData?.thread_id?.trim() || sessionSummary?.thread_id?.trim() || null;

  const bySession = row.candidates.find(
    (candidate) => candidate.session_id && ids.has(candidate.session_id.trim()),
  );
  const byTarget =
    !bySession && directChatId
      ? row.candidates.find(
          (candidate) =>
            homeChannelTargetKey(platform, candidate.chat_id, candidate.thread_id) ===
            homeChannelTargetKey(platform, directChatId, directThreadId),
        )
      : undefined;
  const matched = bySession ?? byTarget ?? null;

  if (matched) {
    return {
      chatId: matched.chat_id,
      threadId: matched.thread_id ?? null,
      name: sanitizeHomeChannelName(matched.name) ?? sanitizeHomeChannelName(sessionTitle),
      candidate: matched,
    };
  }

  if (directChatId) {
    const fallbackName =
      sanitizeHomeChannelName(sessionData?.display_name) ??
      sanitizeHomeChannelName(sessionSummary?.display_name) ??
      sanitizeHomeChannelName(sessionTitle);
    return {
      chatId: directChatId,
      threadId: directThreadId,
      name: fallbackName,
      candidate: null,
    };
  }

  return null;
}

function formatCapabilityTooltip(
  platformName: string,
  source: string | null | undefined,
  reachability: HomeChannelPlatformRow["reachability"],
  reasons: HomeChannelPlatformRow["reasons"],
): string {
  const caps = HOME_CHANNEL_CAPABILITY_KEYS.map((key) => {
    const label = HOME_CHANNEL_CAPABILITY_LABELS[key];
    if (reachability[key]) return `${label}可用`;
    const reason = homeChannelReasonText(reasons[key]);
    return reason ? `${label}不可用（${reason}）` : `${label}不可用`;
  });
  return `当前已是${platformName}的 Home 频道（${homeChannelSourceLabel(source)}）。${caps.join("；")}`;
}

function formatUnreachableTooltip(candidate: HomeChannelCandidate): string {
  const parts = HOME_CHANNEL_CAPABILITY_KEYS.map((key) => {
    const reason = homeChannelReasonText(candidate.reasons[key]);
    return reason ? `${HOME_CHANNEL_CAPABILITY_LABELS[key]}：${reason}` : null;
  }).filter(Boolean);
  return parts.length > 0
    ? `当前会话暂不可设为 Home 频道（${parts.join("；")}）`
    : "当前会话暂不可设为 Home 频道";
}

export function DetailHomeChannelAction({
  sessionId,
  ownerProfile,
  sessionData,
  sessionSummary,
  sessionTitle,
  hidden = false,
  onFeedback,
}: DetailHomeChannelActionProps) {
  const source = sessionData?.source ?? sessionSummary?.source;
  const platform = useMemo(
    () => (hidden ? null : normalizeHomeChannelPlatform(source)),
    [hidden, source],
  );
  const enabled = Boolean(!hidden && platform && sessionId);
  const mountedRef = useRef(true);
  const sessionKey = `${ownerProfile}\0${platform ?? ""}\0${sessionId ?? ""}`;
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setLocalError(null);
  }, [ownerProfile, platform, sessionId]);

  const channelsQuery = useMessagingChannels({
    profile: ownerProfile,
    platform: platform ?? undefined,
    enabled,
  });
  const setHomeChannel = useSetHomeChannel({ profile: ownerProfile });

  const platformRow = useMemo(() => {
    if (!platform || !channelsQuery.data) return null;
    return (
      channelsQuery.data.platforms.find((row) => row.platform === platform) ?? null
    );
  }, [channelsQuery.data, platform]);

  const target = useMemo(() => {
    if (!platform || !platformRow) return null;
    return resolveSessionHomeTarget(
      platform,
      platformRow,
      sessionId,
      sessionData,
      sessionSummary,
      sessionTitle,
    );
  }, [platform, platformRow, sessionData, sessionId, sessionSummary, sessionTitle]);

  const isCurrentHome = useMemo(() => {
    if (!platform || !platformRow?.home_channel || !target) return false;
    return (
      homeChannelTargetKey(
        platform,
        platformRow.home_channel.chat_id,
        platformRow.home_channel.thread_id,
      ) === homeChannelTargetKey(platform, target.chatId, target.threadId)
    );
  }, [platform, platformRow, target]);

  const handleSetHome = useCallback(async () => {
    if (!platform || !target || setHomeChannel.isPending || runtime.isRemote()) return;
    setLocalError(null);
    const expectedKey = sessionKey;
    const fence = captureHomeChannelWriteFence(
      () => mountedRef.current && sessionKeyRef.current === expectedKey,
    );
    try {
      const result = await setHomeChannel.mutateAsync({
        platform,
        chat_id: target.chatId,
        thread_id: target.threadId,
        ...(target.name ? { name: target.name } : {}),
        profile: ownerProfile,
        fence,
      });
      if (!mountedRef.current || !isWriteFenceValid(fence)) return;
      const status = formatHomeChannelLiveStatus(result, "save");
      onFeedback?.({ tone: status.tone, text: status.text });
    } catch (error) {
      if (!mountedRef.current || isFenceAbortError(error) || !isWriteFenceValid(fence)) {
        return;
      }
      const parsed = parseHomeChannelError(error);
      if (parsed.unsupported) return;
      setLocalError(parsed.message);
      onFeedback?.({ tone: "error", text: parsed.message });
    }
  }, [onFeedback, ownerProfile, platform, sessionKey, setHomeChannel, target]);

  // Degrade silently on non-IM sessions, loading, old Core cn.16 (404/405), or unresolved target.
  if (!enabled || channelsQuery.unsupported || !platformRow || !target) {
    return null;
  }

  if (isCurrentHome && platformRow.home_channel) {
    return (
      <span
        className={s.homeBadge}
        data-testid="detail-home-channel-badge"
        title={formatCapabilityTooltip(
          platformRow.name || platformRow.platform,
          platformRow.home_channel.source,
          platformRow.reachability,
          platformRow.reasons,
        )}
      >
        <ChatStarIcon size={12} aria-hidden="true" />
        <span>Home 频道</span>
      </span>
    );
  }

  // Remote mode is read-only for Home channel writes.
  if (runtime.isRemote()) {
    return null;
  }

  const unreachable =
    target.candidate !== null && !hasAnyReachableCapability(target.candidate.reachability);

  return (
    <button
      type="button"
      className={s.setHomeBtn}
      data-testid="detail-set-home-channel-btn"
      disabled={setHomeChannel.isPending || unreachable}
      title={
        localError ??
        (unreachable && target.candidate
          ? formatUnreachableTooltip(target.candidate)
          : `将此会话设为档案「${ownerProfile}」的 ${platformRow.name || platformRow.platform} Home 频道`)
      }
      onClick={() => void handleSetHome()}
    >
      <ChatPinIcon size={12} aria-hidden="true" />
      <span>{setHomeChannel.isPending ? "正在设置…" : "设为 Home 频道"}</span>
    </button>
  );
}
