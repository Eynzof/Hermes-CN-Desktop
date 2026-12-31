import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CtrlCheckIcon,
  CtrlChevronsYIcon,
  CtrlCloseIcon,
  ImConnectIcon,
  ImNetworkIcon,
} from "@hermes/icons";
import { LoadingState, Popover } from "@hermes/shared-ui";
import {
  useActiveProfileName,
  useProfiles,
  useSetActiveProfile,
} from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import { runtime } from "@/lib/runtime";
import s from "./profile-selector.module.css";

type ProfileSelectorVariant = "sidebar" | "topbar" | "compact";

interface ProfileSelectorProps {
  variant?: ProfileSelectorVariant;
}

export function ProfileSelector({ variant = "sidebar" }: ProfileSelectorProps) {
  const navigate = useNavigate();
  const profilesQuery = useProfiles();
  const active = useActiveProfileName();
  const setActive = useSetActiveProfile();
  const profileDisplay = useProfileDisplayResolver();
  const [open, setOpen] = useState(false);
  const [restartHint, setRestartHint] = useState<string | null>(null);

  const profiles = profilesQuery.data ?? [];
  const isLoading = profilesQuery.isLoading;
  const isError = profilesQuery.isError;
  const activeInfo = profileDisplay.resolve(active);
  const restartHintDisplay = restartHint ? profileDisplay.format(restartHint) : null;

  const handlePick = (name: string) => {
    setOpen(false);
    if (name === active) {
      return;
    }
    setActive.mutate(name, {
      onSuccess: (result) => {
        // Electron mode：dashboard 已经重启，切换是即时生效的，不需要提示用户
        // 重启。Web mode 下才需要提示走终端。
        if (result.mode === "web-sticky") {
          setRestartHint(name);
        }
      },
    });
  };

  const handleManage = () => {
    setOpen(false);
    navigate("/profiles");
  };

  // Attached mode: profiles are HERMES_HOME-scoped local state, and the
  // attached agent owns its own home/process — show an indicator instead of a
  // switcher. The backend may still have its own active profile, but the
  // desktop cannot restart it here.
  if (!runtime.isManaged()) {
    const isRemote = runtime.isRemote();
    const Icon = isRemote ? ImNetworkIcon : ImConnectIcon;
    return (
      <button
        type="button"
        className={s.trigger}
        data-variant={variant}
        data-no-drag={variant === "topbar" || variant === "compact" ? true : undefined}
        disabled
        title={`已连接${isRemote ? "远程 Hermes Agent" : "本机 Hermes Agent CLI"}，此时无法在桌面端切换档案。如需切换，请在「高级 → 引擎与连接 → 连接与访问」中改回内置内核。`}
      >
        {variant === "compact" ? (
          <Icon size={12} aria-hidden="true" />
        ) : (
          <span className={s.triggerLabel}>
            <Icon size={12} aria-hidden="true" /> {isRemote ? "远程" : "本地"}
          </span>
        )}
        <span className={s.triggerName}>
          {variant === "compact" ? (isRemote ? "远程" : "本地") : "Hermes Agent"}
        </span>
      </button>
    );
  }

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            className={s.trigger}
            data-variant={variant}
            data-testid="profile-selector-trigger"
            disabled={isError}
            data-state={open ? "open" : undefined}
            data-no-drag={variant === "topbar" || variant === "compact" ? true : undefined}
            aria-label={
              isError
                ? "无法读取档案：内核没有运行，或当前 Hermes 不支持档案"
                : `当前档案：${profileDisplay.format(active)} · 点击切换`
            }
          >
            {activeInfo.avatarAgent ? (
              <span className={s.triggerAvatar} aria-hidden="true">
                <AgentAvatar agent={activeInfo.avatarAgent} size={16} />
              </span>
            ) : variant !== "compact" ? (
              <span className={s.triggerLabel}>档案</span>
            ) : null}
            <span className={s.triggerName}>
              {isError ? "不可用" : activeInfo.label}
            </span>
            <CtrlChevronsYIcon size={12} className={s.triggerChevron} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className={s.menu}
            side="bottom"
            align={variant === "topbar" || variant === "compact" ? "end" : "start"}
            sideOffset={variant === "compact" ? 8 : undefined}
            data-variant={variant}
            data-testid="profile-selector-menu"
          >
            <div className={s.menuTitle}>切换档案</div>
            {isLoading ? (
              <LoadingState variant="inline" label="正在加载档案…" />
            ) : profiles.length === 0 ? (
              <div className={s.menuEmpty}>没有可用的档案</div>
            ) : (
              profiles.map((p) => {
                const isActive = p.name === active;
                const info = profileDisplay.resolve(p.name);
                const avatarAgent = info.avatarAgent ?? {
                  name: p.name,
                  label: info.label,
                  hasAvatar: false,
                };
                return (
                  <button
                    key={p.name}
                    type="button"
                    className={s.menuItem}
                    data-active={isActive ? "true" : undefined}
                    data-profile-slug={p.name}
                    onClick={() => handlePick(p.name)}
                    disabled={setActive.isPending}
                  >
                    <span
                      className={s.menuItemAvatar}
                      data-testid="profile-selector-option-avatar"
                      aria-hidden="true"
                    >
                      <AgentAvatar agent={avatarAgent} size={20} />
                    </span>
                    <span className={s.menuItemCopy}>
                      <span className={s.menuItemName}>{info.label}</span>
                      {info.secondarySlug ? (
                        <span className={s.menuItemSlug}>{info.secondarySlug}</span>
                      ) : null}
                    </span>
                    {isActive && <CtrlCheckIcon size={12} className={s.menuCheck} />}
                  </button>
                );
              })
            )}
            <div className={s.menuFoot}>
              <button
                type="button"
                className={s.menuFootLink}
                onClick={handleManage}
              >
                管理档案…
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {restartHintDisplay && (
        <div className={s.restartHint} data-variant={variant}>
          <div className={s.restartHintBody}>
            已切换到 <strong>{restartHintDisplay}</strong>。
            重启内核后才会载入这个档案的配置和对话。
          </div>
          <button
            type="button"
            className={s.restartHintDismiss}
            onClick={() => setRestartHint(null)}
            aria-label="关闭提示"
          >
            <CtrlCloseIcon size={12} />
          </button>
        </div>
      )}
    </>
  );
}
