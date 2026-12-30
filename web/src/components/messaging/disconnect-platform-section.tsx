import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MessagingPlatformInfo } from "@hermes/protocol";
import { SysFailIcon, SysSuccessIcon, SysWarnIcon } from "@hermes/icons";
import {
  captureHomeChannelWriteFence,
  isWriteFenceValid,
  useDisconnectMessagingPlatform,
  useHomeChannelConnectionScope,
} from "@/hooks/use-home-channel";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { IM_PLATFORM_LABELS, type ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";
import { classifyOperationError } from "@/lib/error-normalizer";
import { runtime } from "@/lib/runtime";
import { useConfirm } from "@/lib/use-confirm";
import s from "./disconnect-platform-section.module.css";

export interface DisconnectPlatformSectionProps {
  platform: ImOnboardingPlatform;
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
    if (isRemote) return;
    const originFence = captureHomeChannelWriteFence(() => mountedRef.current);
    const originProfile = activeProfile;

    const ok = await confirm({
      title: `停用${label}并清除凭证？`,
      body: (
        <>
          将停用档案「{displayProfile}」下的 {label} 接入，清除已保存的账号凭证与相关配置，并清空默认通知频道绑定。此操作不会删除历史对话记录。
          {platform === "weixin"
            ? "（如之前曾手动配置过本地文件，停用后不会自动重连。）"
            : null}
        </>
      ),
      confirmLabel: "停用并清除",
      cancelLabel: "取消",
      danger: true,
      focusMessage: true,
    });

    if (!ok || !isWriteFenceValid(originFence)) {
      return;
    }

    setFeedback(null);
    setErrorText(null);
    try {
      const outcome = await disconnect.mutateAsync({
        platformInfo,
        profile: originProfile,
        fence: originFence,
      });
      if (!isWriteFenceValid(originFence)) {
        return;
      }
      onDisconnected?.();
      const hotApplied = Boolean(outcome.updateResult.hot_served || outcome.updateResult.live?.applied);
      const weixinScopeNote =
        platform === "weixin"
          ? "（如之前曾手动配置过本地文件，停用后不会自动重连。）"
          : "";
      const partialWarnings: string[] = [];
      if (!outcome.homeChannelCleared) {
        partialWarnings.push(`未能清空默认通知频道绑定：${outcome.homeChannelWarning ?? "未知原因"}`);
      }
      if (outcome.hiddenEnvCleared === false) {
        partialWarnings.push(outcome.hiddenEnvWarning ?? "部分隐藏配置项未能清理");
      }
      if (partialWarnings.length > 0) {
        setFeedback({
          tone: "warn",
          text: `已停用${label}并清除已保存的凭证配置，但${partialWarnings.join("；")}${weixinScopeNote}`,
        });
      } else if (hotApplied) {
        setFeedback({
          tone: platform === "weixin" ? "warn" : "ok",
          text: `已停用${label}、清除凭证配置并清空默认通知频道绑定，新设置已生效。${weixinScopeNote}`,
        });
      } else {
        setFeedback({
          tone: "warn",
          text: `已停用${label}、清除凭证配置并清空默认通知频道绑定；若网关正在运行，重启网关后将彻底断开。${weixinScopeNote}`,
        });
      }
    } catch (error) {
      if (!isWriteFenceValid(originFence)) {
        return;
      }
      setErrorText(
        classifyOperationError(error, {
          domain: "operation",
          action: `停用${label}`,
        }).title,
      );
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
            停用档案「{displayProfile}」下的 {label} 机器人，清除已保存的账号凭证与相关配置，并清空默认通知频道绑定，不影响历史对话记录。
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
          {feedback.tone === "warn" ? (
            <SysWarnIcon size={16} aria-hidden="true" />
          ) : (
            <SysSuccessIcon size={16} aria-hidden="true" />
          )}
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
