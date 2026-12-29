import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ImPlatform, MessagingPlatformInfo } from "@hermes/protocol";
import { SysFailIcon, SysSuccessIcon } from "@hermes/icons";
import {
  getHomeChannelConnectionScope,
  useDisconnectMessagingPlatform,
  useHomeChannelConnectionScope,
} from "@/hooks/use-home-channel";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { IM_PLATFORM_LABELS } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
} from "@/lib/session-profile";
import { useConfirm } from "@/lib/use-confirm";
import s from "./disconnect-platform-section.module.css";

export interface DisconnectPlatformSectionProps {
  platform: ImPlatform;
  platformLabel?: string;
  platformInfo?: MessagingPlatformInfo | null;
  hasSavedCredentials: boolean;
  onDisconnected?: () => void;
}

export function DisconnectPlatformSection({
  platform,
  platformLabel,
  platformInfo,
  hasSavedCredentials,
  onDisconnected,
}: DisconnectPlatformSectionProps) {
  const label = platformLabel ?? IM_PLATFORM_LABELS[platform];
  const activeProfile = useActiveProfileName();
  const connectionScope = useHomeChannelConnectionScope();
  const profileDisplay = useProfileDisplayResolver();
  const { confirm } = useConfirm();
  const disconnect = useDisconnectMessagingPlatform(platform);

  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setFeedback(null);
    setErrorText(null);
  }, [activeProfile, connectionScope, platform]);

  const isRemote = runtime.isRemote();
  const hasActiveSetup =
    hasSavedCredentials ||
    Boolean(platformInfo?.enabled) ||
    Boolean(platformInfo?.configured) ||
    platformInfo?.state === "connected" ||
    Boolean(platformInfo?.home_channel?.chat_id);
  const displayProfile = profileDisplay.format(activeProfile);

  const handleDisconnect = async () => {
    const originGen = getProfileSwitchGeneration();
    const originConn = getHomeChannelConnectionScope();
    const originProfile = activeProfile;

    const ok = await confirm({
      title: `停用${label}并清除凭证？`,
      body: (
        <>
          将停用档案「{displayProfile}」下的 {label} 接入，清除本档案保存的机器人密钥、凭据与 Home
          频道绑定。此操作不会影响或删除历史对话记录。
        </>
      ),
      confirmLabel: "停用并清除",
      cancelLabel: "取消",
      danger: true,
      focusMessage: true,
    });

    if (
      !ok ||
      !mountedRef.current ||
      !isCurrentProfileGeneration(originGen) ||
      getHomeChannelConnectionScope() !== originConn
    ) {
      return;
    }

    setFeedback(null);
    setErrorText(null);
    try {
      const outcome = await disconnect.mutateAsync({
        platformInfo,
        profile: originProfile,
        expectedGeneration: originGen,
        expectedConnectionScope: originConn,
      });
      if (
        !mountedRef.current ||
        !isCurrentProfileGeneration(originGen) ||
        getHomeChannelConnectionScope() !== originConn
      ) {
        return;
      }
      onDisconnected?.();
      const hotApplied = Boolean(outcome.updateResult.hot_served || outcome.updateResult.live?.applied);
      if (outcome.homeChannelWarning) {
        setFeedback({
          tone: "warn",
          text: `${label}已停用并清除本档案凭证，但清空 Home 频道绑定未完成：${outcome.homeChannelWarning}`,
        });
      } else if (hotApplied) {
        setFeedback({
          tone: "ok",
          text: `已停用${label}、清除本档案凭证与 Home 频道绑定，并已通知运行中的网关生效。`,
        });
      } else {
        setFeedback({
          tone: "warn",
          text: `已停用${label}、清除本档案凭证与 Home 频道绑定；若网关正在运行，重启网关后将彻底断开。`,
        });
      }
    } catch (error) {
      if (
        !mountedRef.current ||
        !isCurrentProfileGeneration(originGen) ||
        getHomeChannelConnectionScope() !== originConn
      ) {
        return;
      }
      setErrorText(error instanceof Error ? error.message : String(error || "停用失败，请稍后重试。"));
    }
  };

  return (
    <section
      className={s.card}
      aria-label={`停用${label}并清除凭证`}
      data-testid={`disconnect-platform-${platform}`}
    >
      <div className={s.row}>
        <div className={s.copy}>
          <h3>停用并清除{label}凭证</h3>
          <p>
            停用档案「{displayProfile}」下的 {label} 机器人，清除本档案保存的密钥/凭据与 Home
            频道绑定，不影响历史对话记录。
          </p>
        </div>
        <button
          type="button"
          className={s.dangerBtn}
          onClick={() => void handleDisconnect()}
          disabled={isRemote || disconnect.isPending || !hasActiveSetup}
        >
          {disconnect.isPending ? "正在停用并清除…" : "停用并清除凭证"}
        </button>
      </div>

      {feedback ? (
        <div className={s.notice} data-tone={feedback.tone} role="status">
          <SysSuccessIcon size={16} aria-hidden="true" />
          <span>{feedback.text}</span>
        </div>
      ) : null}

      {errorText ? (
        <div className={s.notice} data-tone="error" role="alert">
          <SysFailIcon size={16} aria-hidden="true" />
          <span>{errorText}</span>
        </div>
      ) : null}
    </section>
  );
}
