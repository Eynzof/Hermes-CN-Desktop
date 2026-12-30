import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  HOME_CHANNEL_CAPABILITY_KEYS,
  type HomeChannelCandidate,
  type HomeChannelCapabilityKey,
  type HomeChannelReachability,
  type HomeChannelReasons,
  type ImPlatform,
} from "@hermes/protocol";
import { ImRefreshIcon, SysFailIcon, SysInfoIcon } from "@hermes/icons";
import {
  captureHomeChannelWriteFence,
  isWriteFenceValid,
  useClearHomeChannel,
  useMessagingChannels,
  useSetHomeChannel,
} from "@/hooks/use-home-channel";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import {
  findHomeChannelCandidate,
  formatHomeChannelLiveStatus,
  hasAnyReachableCapability,
  HOME_CHANNEL_CAPABILITY_LABELS,
  homeChannelReasonText,
  homeChannelSourceLabel,
  homeChannelTargetKey,
  OLD_KERNEL_HOME_CHANNEL_MESSAGE,
  parseHomeChannelError,
  type FormattedLiveStatus,
  type ParsedHomeChannelError,
} from "@/lib/home-channel";
import { IM_PLATFORM_LABELS } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import { useConfirm } from "@/lib/use-confirm";
import s from "./home-channel-card.module.css";

const DISPLAY_CAPABILITY_LABELS: Record<HomeChannelCapabilityKey, string> = {
  cron: HOME_CHANNEL_CAPABILITY_LABELS.cron,
  send_message: HOME_CHANNEL_CAPABILITY_LABELS.send_message,
  notices: "系统通知",
};

function CapabilityDotsStrip({
  reachability,
  reasons,
  label,
}: {
  reachability: HomeChannelReachability;
  reasons: HomeChannelReasons;
  label: string;
}) {
  const unavailableReasons = HOME_CHANNEL_CAPABILITY_KEYS.flatMap((key) => {
    if (reachability[key]) return [];
    const reason = homeChannelReasonText(reasons[key]);
    return reason ? [{ key, label: DISPLAY_CAPABILITY_LABELS[key], reason }] : [];
  });

  return (
    <div className={s.capBlock}>
      <div className={s.capRow} role="list" aria-label={label}>
        {HOME_CHANNEL_CAPABILITY_KEYS.map((key) => {
          const ok = reachability[key];
          return (
            <span
              className={s.capBadge}
              data-ok={ok ? "true" : "false"}
              role="listitem"
              key={key}
            >
              <span
                className={s.capDot}
                data-tone={ok ? "ok" : "warn"}
                aria-hidden="true"
              />
              <span>{DISPLAY_CAPABILITY_LABELS[key]}</span>
            </span>
          );
        })}
      </div>
      {unavailableReasons.length > 0 ? (
        <ul className={s.reasonList}>
          {unavailableReasons.map((item) => (
            <li key={item.key}>
              <b>{item.label}：</b>
              <span>{item.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function candidateOptionLabel(candidate: HomeChannelCandidate): string {
  const parts = [candidate.name];
  if (candidate.thread_id) {
    parts.push(`话题 ${candidate.thread_id}`);
  } else if (candidate.name !== candidate.chat_id && candidate.chat_type === "route") {
    parts.push("精确路由");
  }
  if (!hasAnyReachableCapability(candidate.reachability)) {
    parts.push("当前不可达");
  }
  return parts.join(" · ");
}

function hasAnyUnavailableCapability(reachability: HomeChannelReachability): boolean {
  return !reachability.cron || !reachability.send_message || !reachability.notices;
}

export interface HomeChannelCardProps {
  platform: ImPlatform | string;
  platformLabel?: string;
  profile?: string;
}

export function HomeChannelCard({ platform, platformLabel, profile }: HomeChannelCardProps) {
  const label =
    platformLabel ?? IM_PLATFORM_LABELS[platform as ImPlatform] ?? platform;
  const { confirm } = useConfirm();
  const profileDisplay = useProfileDisplayResolver();
  const channelsQuery = useMessagingChannels({ platform, profile });
  const setHome = useSetHomeChannel({ profile });
  const clearHome = useClearHomeChannel({ profile });
  const isRemote = runtime.isRemote();

  const scopeKey = `${channelsQuery.connectionScope}:${channelsQuery.targetProfile}:${platform}`;
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [feedback, setFeedback] = useState<FormattedLiveStatus | null>(null);
  const [actionError, setActionError] = useState<ParsedHomeChannelError | null>(null);
  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setSelectedKey("");
    setFeedback(null);
    setActionError(null);
  }, [scopeKey]);

  const row = useMemo(() => {
    const list = channelsQuery.data?.platforms ?? [];
    return list.find((item) => item.platform === platform) ?? list[0] ?? null;
  }, [channelsQuery.data?.platforms, platform]);

  const candidates = row?.candidates ?? [];
  const currentHome = row?.home_channel ?? null;

  const currentHomeKey = currentHome
    ? homeChannelTargetKey(platform, currentHome.chat_id, currentHome.thread_id)
    : null;
  const currentHomeInCandidates = currentHomeKey
    ? Boolean(findHomeChannelCandidate(platform, candidates, currentHomeKey))
    : false;

  const defaultCandidateKey = useMemo(() => {
    if (currentHomeKey && currentHomeInCandidates) return currentHomeKey;
    const firstReachable = candidates.find((item) => hasAnyReachableCapability(item.reachability));
    if (firstReachable) {
      return homeChannelTargetKey(platform, firstReachable.chat_id, firstReachable.thread_id);
    }
    const first = candidates[0];
    return first ? homeChannelTargetKey(platform, first.chat_id, first.thread_id) : "";
  }, [candidates, currentHomeInCandidates, currentHomeKey, platform]);

  const effectiveSelectedKey =
    selectedKey && findHomeChannelCandidate(platform, candidates, selectedKey)
      ? selectedKey
      : defaultCandidateKey;

  const selectedCandidate = useMemo(
    () =>
      effectiveSelectedKey
        ? findHomeChannelCandidate(platform, candidates, effectiveSelectedKey) ?? null
        : null,
    [candidates, effectiveSelectedKey, platform],
  );

  const busy = setHome.isPending || clearHome.isPending;
  const canSaveSelected =
    !isRemote &&
    Boolean(selectedCandidate) &&
    hasAnyReachableCapability(selectedCandidate!.reachability) &&
    !busy;
  const displayProfile = profileDisplay.format(channelsQuery.targetProfile);

  const handleSave = async () => {
    if (isRemote || !selectedCandidate) return;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const originProfile = channelsQuery.targetProfile;
    setActionError(null);
    setFeedback(null);
    try {
      // Omit optional `name` for unedited candidates so Core safely falls back without
      // rejecting long (>256-char) or `${...}` interpolation-like channel names (HTTP 422).
      const response = await setHome.mutateAsync({
        platform,
        chat_id: selectedCandidate.chat_id,
        thread_id: selectedCandidate.thread_id,
        profile: originProfile,
        fence: originFence,
      });
      if (!isWriteFenceValid(originFence)) {
        return;
      }
      setFeedback(formatHomeChannelLiveStatus(response, "save"));
    } catch (error) {
      if (!isWriteFenceValid(originFence)) {
        return;
      }
      setActionError(parseHomeChannelError(error));
    }
  };

  const handleClear = async () => {
    if (isRemote || !currentHome) return;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const originProfile = channelsQuery.targetProfile;
    const ok = await confirm({
      title: `清空${label}默认通知频道？`,
      body: (
        <>
          将清空档案「{displayProfile}」下 {label} 的默认通知频道绑定。
          清空后不会删除任何历史对话，后续首条获准的私聊仍可自动设为默认通知频道。
        </>
      ),
      confirmLabel: "清空",
      cancelLabel: "取消",
      danger: true,
    });
    if (!ok || !isWriteFenceValid(originFence)) {
      return;
    }
    setActionError(null);
    setFeedback(null);
    try {
      const response = await clearHome.mutateAsync({
        platform,
        profile: originProfile,
        fence: originFence,
      });
      if (!isWriteFenceValid(originFence)) {
        return;
      }
      setFeedback(formatHomeChannelLiveStatus(response, "clear"));
    } catch (error) {
      if (!isWriteFenceValid(originFence)) {
        return;
      }
      setActionError(parseHomeChannelError(error));
    }
  };

  const showSelectedReachability =
    Boolean(selectedCandidate) &&
    (effectiveSelectedKey !== currentHomeKey ||
      !currentHome ||
      hasAnyUnavailableCapability(selectedCandidate!.reachability));

  return (
    <section
      className={s.card}
      aria-label={`${label} 默认通知频道配置`}
      data-testid={`home-channel-card-${platform}`}
    >
      <div className={s.head}>
        <div className={s.titleGroup}>
          <h3>默认主通道</h3>
          <code className={s.codeTag}>/sethome</code>
        </div>
        {!channelsQuery.unsupported ? (
          <button
            type="button"
            className={`${s.btn} ${s.ghost}`}
            onClick={() => void channelsQuery.refetch()}
            disabled={channelsQuery.isFetching || busy}
          >
            <ImRefreshIcon size={12} aria-hidden="true" />
            刷新
          </button>
        ) : null}
      </div>

      {channelsQuery.unsupported ? (
        <div className={s.notice} data-tone="info" role="status" data-testid="home-channel-unsupported">
          <SysInfoIcon size={16} aria-hidden="true" />
          <span>{OLD_KERNEL_HOME_CHANNEL_MESSAGE}</span>
        </div>
      ) : channelsQuery.isLoading ? (
        <div className={s.notice} role="status">
          <span>正在读取 {label} 的默认主通道与候选对话…</span>
        </div>
      ) : channelsQuery.isError ? (
        <div className={s.notice} data-tone="error" role="alert">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>{channelsQuery.parsedError?.message ?? "读取默认主通道失败，请稍后重试。"}</span>
        </div>
      ) : (
        <>
          {isRemote ? (
            <div className={s.notice} data-tone="info" role="status" data-testid="home-channel-remote-readonly">
              <SysInfoIcon size={16} aria-hidden="true" />
              <span>
                当前连接的是远程 Hermes，本页为只读状态；如需修改请在远程主机或网页端操作。
              </span>
            </div>
          ) : null}
          <div className={s.currentBox}>
            {currentHome ? (
              <>
                <div className={s.currentHead}>
                  <div className={s.currentTitle}>
                    <b>{currentHome.name}</b>
                    <span className={s.sourceBadge} data-source={currentHome.source}>
                      {homeChannelSourceLabel(currentHome.source)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`${s.btn} ${s.clearBtn}`}
                    aria-label="清空默认通知频道"
                    onClick={() => void handleClear()}
                    disabled={isRemote || busy}
                  >
                    {clearHome.isPending ? "清空中…" : "清空"}
                  </button>
                </div>
                {currentHome.thread_id || !currentHomeInCandidates ? (
                  <div className={s.idRow}>
                    <span>
                      会话：<code>{currentHome.chat_id}</code>
                    </span>
                    {currentHome.thread_id ? (
                      <span>
                        话题：<code>{currentHome.thread_id}</code>
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {row ? (
                  <CapabilityDotsStrip
                    reachability={row.reachability}
                    reasons={row.reasons}
                    label="当前默认通知频道能力状态"
                  />
                ) : null}
                {!currentHomeInCandidates ? (
                  <p className={s.footnote}>
                    当前默认主通道未出现在近期候选列表中（可能超出列表上限），仍保持当前绑定，可直接保留或清空。
                  </p>
                ) : null}
              </>
            ) : (
              <>
                <div className={s.currentHead}>
                  <div className={s.currentTitle}>
                    <b>尚未设置</b>
                  </div>
                </div>
                <p className={s.footnote}>
                  未配置时，首条获准的私聊会自动设为默认通知频道；你也可以在下方直接选择目标对话保存。
                </p>
              </>
            )}
          </div>

          <div className={s.pickerBlock}>
            {candidates.length > 0 ? (
              <>
                <div className={s.pickerRow}>
                  <select
                    className={s.select}
                    aria-label={`${label} 默认通知频道候选目标`}
                    value={effectiveSelectedKey}
                    onChange={(event) => {
                      setSelectedKey(event.target.value);
                      setActionError(null);
                    }}
                    disabled={isRemote || busy}
                  >
                    {candidates.map((candidate) => {
                      const key = homeChannelTargetKey(
                        platform,
                        candidate.chat_id,
                        candidate.thread_id,
                      );
                      return (
                        <option key={key} value={key}>
                          {candidateOptionLabel(candidate)}
                        </option>
                      );
                    })}
                  </select>
                  <button
                    type="button"
                    className={`${s.btn} ${s.primary}`}
                    aria-label="设为默认通知频道"
                    onClick={() => void handleSave()}
                    disabled={!canSaveSelected}
                  >
                    {setHome.isPending ? "保存中…" : "保存"}
                  </button>
                </div>

                {showSelectedReachability && selectedCandidate ? (
                  <CapabilityDotsStrip
                    reachability={selectedCandidate.reachability}
                    reasons={selectedCandidate.reasons}
                    label="所选候选目标能力状态"
                  />
                ) : null}

                {selectedCandidate && !hasAnyReachableCapability(selectedCandidate.reachability) ? (
                  <span className={s.footnote}>
                    该候选的三项能力均不可用，暂时不能设为默认主通道。
                  </span>
                ) : null}
              </>
            ) : (
              <p className={s.footnote}>
                暂无可选的 {label} 对话。先在 {label} 里向机器人发送一条消息后点击刷新。
              </p>
            )}
          </div>

          <p className={s.tipLine}>
            定时任务汇报与主动通知发往这里，也可在{label}对话中发 <code>/sethome</code> 切换。
          </p>

          {feedback ? (
            <div className={s.notice} data-tone={feedback.tone} role="status">
              <span>{feedback.text}</span>
            </div>
          ) : null}

          {actionError ? (
            <div className={s.notice} data-tone="error" role="alert">
              <SysFailIcon size={16} aria-hidden="true" />
              <div className={s.headCopy}>
                <span>{actionError.message}</span>
                {actionError.reachability && actionError.reasons ? (
                  <CapabilityDotsStrip
                    reachability={actionError.reachability}
                    reasons={actionError.reasons}
                    label="失败原因能力明细"
                  />
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
