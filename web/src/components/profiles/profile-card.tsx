import { useEffect, useRef } from "react";
import { Badge, Button, StatusDot } from "@hermes/shared-ui";
import { CtrlSwapIcon, NavArtifactsIcon } from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import { resolveProfileDisplay, type ProfileDisplayInfo } from "@/lib/profile-display";
import { ProfileActionsMenu } from "./profile-actions-menu";
import s from "./profiles.module.css";

export interface ProfileCardProps {
  profile: ProfileSummary;
  /** Optional pre-resolved localized display info (bots + custom labels). */
  display?: ProfileDisplayInfo;
  isActive: boolean;
  isSwitching: boolean;
  switchDisabled: boolean;
  onSetActive: () => void;
  onEditModel: () => void;
  onEditDescription: () => void;
  onEditSoul: () => void;
  onManageSkills: () => void;
  onRename: () => void;
  onDelete: () => void;
  fetchSetupCommand: (name: string) => Promise<string>;
  /** 从别处（资料卡的「档案设置」）点进来要找的档案：滚到它并高亮。 */
  focused?: boolean;
}

/**
 * 单个档案卡片：名称 + 状态 badges（当前/默认/alias/.env/distribution）、gateway 运行
 * 状态点、描述（自动生成时带「待复核」标）、底部模型/技能/路径，以及切换/⋯ 操作。
 * 对齐官方桌面端 ProfilesPage 的卡片信息密度，同时优先展示中文档案名与智能体头像。
 */
export function ProfileCard({
  profile: p,
  display,
  isActive,
  isSwitching,
  switchDisabled,
  onSetActive,
  onEditModel,
  onEditDescription,
  onEditSoul,
  onManageSkills,
  onRename,
  onDelete,
  fetchSetupCommand,
  focused = false,
}: ProfileCardProps) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) root.current?.scrollIntoView?.({ block: "center" });
  }, [focused]);
  const info = display ?? resolveProfileDisplay(p.name);
  const distribution = p.distribution_name
    ? p.distribution_version
      ? `${p.distribution_name}@${p.distribution_version}`
      : p.distribution_name
    : null;

  return (
    <div
      ref={root}
      className={s.card}
      data-active={isActive ? "true" : undefined}
      data-focused={focused ? "true" : undefined}
      data-profile={p.name}
    >
      <div className={s.cardHead}>
        <div className={s.cardHeadMain}>
          {info.avatarAgent ? (
            <span className={s.cardAvatar} aria-hidden="true">
              <AgentAvatar agent={info.avatarAgent} size={24} />
            </span>
          ) : null}
          <span className={s.nameBlock}>
            <span className={s.name} title={info.secondarySlug ? `${info.label} (${info.secondarySlug})` : info.label}>
              {info.label}
            </span>
            {info.secondarySlug ? (
              <span className={s.slugTag} title={`底层目录标识：${info.secondarySlug}`}>
                {info.secondarySlug}
              </span>
            ) : null}
          </span>
          {isActive && (
            <Badge tone="success" size="sm">
              当前
            </Badge>
          )}
          {p.is_default && (
            <Badge tone="neutral" size="sm">
              默认
            </Badge>
          )}
          {p.has_alias && (
            <Badge variant="outline" size="sm">
              alias
            </Badge>
          )}
          {p.has_env && (
            <Badge variant="outline" size="sm">
              .env
            </Badge>
          )}
          {distribution && (
            <Badge variant="outline" size="sm" title={p.distribution_source ?? undefined}>
              <NavArtifactsIcon size={12} /> {distribution}
            </Badge>
          )}
        </div>
        <div className={s.cardActions}>
          {!isActive && (
            <Button
              variant="soft"
              tone="accent"
              size="sm"
              leadingIcon={<CtrlSwapIcon size={16} />}
              loading={isSwitching}
              disabled={switchDisabled}
              aria-label={`切换到 ${p.name} 档案`}
              onClick={onSetActive}
            >
              {isSwitching ? "切换中…" : "切换"}
            </Button>
          )}
          <ProfileActionsMenu
            profile={p}
            isActive={isActive}
            onEditModel={onEditModel}
            onEditDescription={onEditDescription}
            onEditSoul={onEditSoul}
            onManageSkills={onManageSkills}
            onRename={onRename}
            onDelete={onDelete}
            fetchSetupCommand={fetchSetupCommand}
          />
        </div>
      </div>

      <span className={s.gatewayRow} data-running={p.gateway_running ? "true" : undefined}>
        <StatusDot tone={p.gateway_running ? "success" : "neutral"} size="sm" />
        {p.gateway_running ? "网关运行中" : "网关已停止"}
      </span>

      <div className={s.descRow}>
        {p.description ? (
          <span className={s.desc}>{p.description}</span>
        ) : (
          <span className={s.descMuted}>无描述</span>
        )}
        {p.description && p.description_auto && (
          <Badge tone="warning" variant="soft" size="sm" title="自动生成，建议人工复核">
            待复核
          </Badge>
        )}
      </div>

      <div className={s.cardFoot}>
        {p.model ? (
          <span>
            模型 <code>{p.model}</code>
            {p.provider ? ` · ${p.provider}` : ""}
          </span>
        ) : (
          <span>未配置模型</span>
        )}
        <span>{p.skill_count} 个技能</span>
        <span className={s.path} title={p.path}>
          {p.path}
        </span>
      </div>
    </div>
  );
}
