import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  HOME_CHANNEL_CAPABILITY_KEYS,
  type HomeChannelCandidate,
  type HomeChannelReachability,
  type HomeChannelReasons,
  type ImPlatform,
} from "@hermes/protocol";
import { ImRefreshIcon, SysFailIcon, SysInfoIcon } from "@hermes/icons";
import {
  getHomeChannelConnectionScope,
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
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
} from "@/lib/session-profile";
import { useConfirm } from "@/lib/use-confirm";
import s from "./home-channel-card.module.css";

function ReachabilityStrip({
  reachability,
  reasons,
  label,
}: {
  reachability: HomeChannelReachability;
  reasons: HomeChannelReasons;
  label: string;
}) {
  return (
    <div className={s.capGrid} role="list" aria-label={label}>
      {HOME_CHANNEL_CAPABILITY_KEYS.map((key) => {
        const ok = reachability[key];
        const reason = ok ? null : homeChannelReasonText(reasons[key]);
        return (
          <div className={s.capItem} data-ok={ok ? "true" : "false"} role="listitem" key={key}>
            <div className={s.capHead}>
              <b>{HOME_CHANNEL_CAPABILITY_LABELS[key]}</b>
              <span className={s.capStatus}>{ok ? "可用" : "不可用"}</span>
            </div>
            {reason ? <span className={s.capReason}>{reason}</span> : null}
          </div>
        );
      })}
    </div>
  );
}

function candidateOptionLabel(candidate: HomeChannelCandidate): string {
  const parts = [candidate.name];
  if (candidate.name !== candidate.chat_id) {
    parts.push(candidate.chat_id);
  }
  if (candidate.thread_id) {
    parts.push(`话题 ${candidate.thread_id}`);
  }
  if (candidate.chat_type === "route") {
    parts.push("精确路由");
  }
  if (!hasAnyReachableCapability(candidate.reachability)) {
    parts.push("当前不可达");
  }
  return parts.join(" · ");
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
  const explicitOverride = Boolean(profile?.trim());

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
    Boolean(selectedCandidate) &&
    hasAnyReachableCapability(selectedCandidate!.reachability) &&
    !busy;
  const displayProfile = profileDisplay.format(channelsQuery.targetProfile);

  const handleSave = async () => {
    if (!selectedCandidate) return;
    const originGen = getProfileSwitchGeneration();
    const originConn = getHomeChannelConnectionScope();
    const originProfile = channelsQuery.targetProfile;
    setActionError(null);
    setFeedback(null);
    try {
      const response = await setHome.mutateAsync({
        platform,
        chat_id: selectedCandidate.chat_id,
        thread_id: selectedCandidate.thread_id,
        name: selectedCandidate.name,
        profile: originProfile,
        expectedGeneration: originGen,
        expectedConnectionScope: originConn,
      });
      if (
        !mountedRef.current ||
        getHomeChannelConnectionScope() !== originConn ||
        (!explicitOverride && !isCurrentProfileGeneration(originGen))
      ) {
        return;
      }
      setFeedback(formatHomeChannelLiveStatus(response, "save"));
    } catch (error) {
      if (
        !mountedRef.current ||
        getHomeChannelConnectionScope() !== originConn ||
        (!explicitOverride && !isCurrentProfileGeneration(originGen))
      ) {
        return;
      }
      setActionError(parseHomeChannelError(error));
    }
  };

  const handleClear = async () => {
    if (!currentHome) return;
    const originGen = getProfileSwitchGeneration();
    const originConn = getHomeChannelConnectionScope();
    const originProfile = channelsQuery.targetProfile;
    const ok = await confirm({
      title: `清空${label} Home 频道？`,
      body: (
        <>
          将清空档案「{displayProfile}」下 {label} 的默认 Home 频道绑定及旧环境变量。
          清空后不会删除任何历史对话，后续符合条件的首条获准私聊仍可自动设为 Home 频道。
        </>
      ),
      confirmLabel: "清空",
      cancelLabel: "取消",
      danger: true,
    });
    if (
      !ok ||
      !mountedRef.current ||
      getHomeChannelConnectionScope() !== originConn ||
      (!explicitOverride && !isCurrentProfileGeneration(originGen))
    ) {
      return;
    }
    setActionError(null);
    setFeedback(null);
    try {
      const response = await clearHome.mutateAsync({
        platform,
        profile: originProfile,
        expectedGeneration: originGen,
        expectedConnectionScope: originConn,
      });
      if (
        !mountedRef.current ||
        getHomeChannelConnectionScope() !== originConn ||
        (!explicitOverride && !isCurrentProfileGeneration(originGen))
      ) {
        return;
      }
      setFeedback(formatHomeChannelLiveStatus(response, "clear"));
    } catch (error) {
      if (
        !mountedRef.current ||
        getHomeChannelConnectionScope() !== originConn ||
        (!explicitOverride && !isCurrentProfileGeneration(originGen))
      ) {
        return;
      }
      setActionError(parseHomeChannelError(error));
    }
  };

  return (
    <section
      className={s.card}
      aria-label={`${label} Home 频道配置`}
      data-testid={`home-channel-card-${platform}`}
    >
      <div className={s.head}>
        <div className={s.headCopy}>
          <h3>默认通知频道（Home 频道）</h3>
          <p>
            决定定时任务汇报、主动消息与系统通知默认发往哪个 {label} 会话（当前档案：{displayProfile}）。
          </p>
        </div>
        {!channelsQuery.unsupported ? (
          <button
            type="button"
            className={s.btn}
            onClick={() => void channelsQuery.refetch()}
            disabled={channelsQuery.isFetching || busy}
          >
            <ImRefreshIcon size={16} aria-hidden="true" />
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
          <span>正在读取 {label} 的 Home 频道与候选会话…</span>
        </div>
      ) : channelsQuery.isError ? (
        <div className={s.notice} data-tone="error" role="alert">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>{channelsQuery.parsedError?.message ?? "读取 Home 频道失败，请稍后重试。"}</span>
        </div>
      ) : (
        <>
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
                    className={`${s.btn} ${s.danger}`}
                    onClick={() => void handleClear()}
                    disabled={busy}
                  >
                    {clearHome.isPending ? "正在清空…" : "清空 Home 频道"}
                  </button>
                </div>
                <div className={s.idRow}>
                  <span>
                    会话 ID：<code>{currentHome.chat_id}</code>
                  </span>
                  {currentHome.thread_id ? (
                    <span>
                      话题 ID：<code>{currentHome.thread_id}</code>
                    </span>
                  ) : null}
                </div>
                {row ? (
                  <ReachabilityStrip
                    reachability={row.reachability}
                    reasons={row.reasons}
                    label="当前 Home 频道能力可达性"
                  />
                ) : null}
                {!currentHomeInCandidates ? (
                  <p className={s.footnote}>
                    当前 Home 频道未出现在近期候选列表中（可能超出列表上限），仍保持当前绑定，可直接保留或清空。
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
                  未配置时，首条获准的私聊会自动设为 Home 频道；你也可以在下方直接选择目标会话保存。
                </p>
              </>
            )}
          </div>

          <div className={s.pickerBlock}>
            {candidates.length > 0 ? (
              <>
                <label className={s.pickerLabel}>
                  <span>选择或更换 Home 频道</span>
                  <select
                    className={s.select}
                    aria-label={`${label} Home 频道候选目标`}
                    value={effectiveSelectedKey}
                    onChange={(event) => {
                      setSelectedKey(event.target.value);
                      setActionError(null);
                    }}
                    disabled={busy}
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
                </label>

                {selectedCandidate ? (
                  <ReachabilityStrip
                    reachability={selectedCandidate.reachability}
                    reasons={selectedCandidate.reasons}
                    label="所选候选目标能力可达性"
                  />
                ) : null}

                <div className={s.actions}>
                  <button
                    type="button"
                    className={`${s.btn} ${s.primary}`}
                    onClick={() => void handleSave()}
                    disabled={!canSaveSelected}
                  >
                    {setHome.isPending ? "正在保存…" : "设为 Home 频道"}
                  </button>
                  {selectedCandidate && !hasAnyReachableCapability(selectedCandidate.reachability) ? (
                    <span className={s.footnote}>
                      该候选的三项能力均不可用，暂时不能设为 Home 频道。
                    </span>
                  ) : null}
                </div>
              </>
            ) : (
              <p className={s.footnote}>
                暂无可选的 {label} 会话或精确路由。先在 {label} 里向机器人发送一条消息后点击刷新。
              </p>
            )}
          </div>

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
                  <ReachabilityStrip
                    reachability={actionError.reachability}
                    reasons={actionError.reasons}
                    label="失败原因能力明细"
                  />
                ) : null}
              </div>
            </div>
          ) : null}

          <p className={s.footnote}>
            能力状态来自当前网关与本机配置预检，不保证外部消息平台最终送达。
          </p>
        </>
      )}
    </section>
  );
}
