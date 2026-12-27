import { useEffect, useRef, useState } from "react";
import { Badge, Button, StatusDot } from "@hermes/shared-ui";
import {
  AiProfilesIcon,
  AiTerminalIcon,
  ChatCopyIcon,
  ChatDeleteIcon,
  CtrlCheckIcon,
  CtrlSwapIcon,
  NavArtifactsIcon,
} from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import type { ProfileDisplayInfo } from "@/lib/profile-display";
import s from "./profile-detail-workbench.module.css";

type CopyState = "idle" | "copied" | "error";

export interface ProfileIdentityHeaderProps {
  profile: ProfileSummary;
  display: ProfileDisplayInfo;
  isActive: boolean;
  isSwitching: boolean;
  switchDisabled: boolean;
  isAttached: boolean;
  onRequestSwitchActive: () => void;
  onManageSkills: () => void;
  onRequestDelete: () => void;
  fetchSetupCommand: (name: string) => Promise<string>;
}

/**
 * 右侧工作台顶部身份头：头像 + 标题 + slug + 运行态 + 核心操作按钮 + 只读路径与复制按钮。
 */
export function ProfileIdentityHeader({
  profile,
  display,
  isActive,
  isSwitching,
  switchDisabled,
  isAttached,
  onRequestSwitchActive,
  onManageSkills,
  onRequestDelete,
  fetchSetupCommand,
}: ProfileIdentityHeaderProps) {
  const [pathCopy, setPathCopy] = useState<CopyState>("idle");
  const [cliCopy, setCliCopy] = useState<CopyState>("idle");
  const pathTimer = useRef<number | null>(null);
  const cliTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pathTimer.current !== null) window.clearTimeout(pathTimer.current);
      if (cliTimer.current !== null) window.clearTimeout(cliTimer.current);
    };
  }, []);

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(profile.path);
      setPathCopy("copied");
    } catch {
      setPathCopy("error");
    }
    if (pathTimer.current !== null) window.clearTimeout(pathTimer.current);
    pathTimer.current = window.setTimeout(() => setPathCopy("idle"), 1800);
  };

  const handleCopyCli = async () => {
    try {
      const cmd = await fetchSetupCommand(profile.name);
      await navigator.clipboard.writeText(cmd);
      setCliCopy("copied");
    } catch {
      setCliCopy("error");
    }
    if (cliTimer.current !== null) window.clearTimeout(cliTimer.current);
    cliTimer.current = window.setTimeout(() => setCliCopy("idle"), 1800);
  };

  const distribution = profile.distribution_name
    ? profile.distribution_version
      ? `${profile.distribution_name}@${profile.distribution_version}`
      : profile.distribution_name
    : null;

  return (
    <header className={s.identityHeader}>
      <div className={s.identityTop}>
        <div className={s.identityLeft}>
          {display.avatarAgent ? (
            <span className={s.identityAvatar} aria-hidden="true">
              <AgentAvatar agent={display.avatarAgent} size={40} />
            </span>
          ) : (
            <span className={s.identityAvatarFallback} aria-hidden="true">
              <AiProfilesIcon size={20} />
            </span>
          )}

          <div className={s.identityMeta}>
            <div className={s.identityTitleRow}>
              <h2 className={s.identityTitle}>{display.label}</h2>
              <span
                className={s.identitySlug}
                title={`底层目录标识：${profile.name}`}
              >
                {profile.name}
              </span>
              {isActive ? (
                <Badge tone="success" variant="soft" size="sm">
                  当前
                </Badge>
              ) : null}
              {profile.is_default ? (
                <Badge tone="neutral" variant="soft" size="sm">
                  默认
                </Badge>
              ) : null}
              {profile.has_alias ? (
                <Badge variant="outline" size="sm">
                  alias
                </Badge>
              ) : null}
              {distribution ? (
                <Badge
                  variant="outline"
                  size="sm"
                  title={profile.distribution_source ?? undefined}
                >
                  {distribution}
                </Badge>
              ) : null}
            </div>

            <span
              className={s.gatewayPill}
              data-running={profile.gateway_running ? "true" : undefined}
            >
              <StatusDot
                tone={profile.gateway_running ? "success" : "neutral"}
                size="xs"
              />
              {profile.gateway_running ? "网关运行中" : "网关已停止"}
            </span>
          </div>
        </div>

        <div className={s.identityActions}>
          {!isActive ? (
            <>
              <Button
                variant="solid"
                tone="accent"
                size="sm"
                leadingIcon={<CtrlSwapIcon size={16} />}
                loading={isSwitching}
                disabled={switchDisabled || isAttached}
                title={
                  isAttached
                    ? "当前正在使用外部 Hermes，桌面端无法替它切换档案"
                    : undefined
                }
                onClick={onRequestSwitchActive}
              >
                {isSwitching ? "切换中…" : "切换为当前档案"}
              </Button>
              {isAttached ? (
                <span className={s.attachedHint}>外部 Hermes 不可代切</span>
              ) : null}
            </>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            leadingIcon={<NavArtifactsIcon size={16} />}
            onClick={onManageSkills}
          >
            管理技能
          </Button>
          {!profile.is_default ? (
            <Button
              variant="ghost"
              tone="danger"
              size="sm"
              leadingIcon={<ChatDeleteIcon size={16} />}
              disabled={isActive}
              title={
                isActive
                  ? "正在使用的档案不能删除，请先切换到其他档案"
                  : undefined
              }
              onClick={onRequestDelete}
            >
              删除档案
            </Button>
          ) : null}
        </div>
      </div>

      <div className={s.pathBar}>
        <span className={s.pathText} title={profile.path}>
          {profile.path}
        </span>
        <div className={s.pathButtons}>
          <Button
            variant="ghost"
            size="xs"
            leadingIcon={
              pathCopy === "copied" ? (
                <CtrlCheckIcon size={12} />
              ) : (
                <ChatCopyIcon size={12} />
              )
            }
            onClick={handleCopyPath}
            aria-label="复制路径"
          >
            {pathCopy === "copied"
              ? "已复制"
              : pathCopy === "error"
                ? "复制失败"
                : "复制路径"}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            leadingIcon={
              cliCopy === "copied" ? (
                <CtrlCheckIcon size={12} />
              ) : (
                <AiTerminalIcon size={12} />
              )
            }
            onClick={handleCopyCli}
            aria-label="复制 CLI 命令"
          >
            {cliCopy === "copied"
              ? "已复制"
              : cliCopy === "error"
                ? "复制失败"
                : "复制 CLI 命令"}
          </Button>
        </div>
      </div>
    </header>
  );
}
