import { useState } from "react";
import { CtrlCheckIcon, CtrlChevronDownIcon } from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import menu from "@/components/sidebar/profile-selector.module.css";
import s from "./new-chat-profile-picker.module.css";

interface NewChatProfilePickerProps {
  /** 可选的档案名，第一个之外的顺序照内核给的。 */
  profiles: string[];
  /** 当前档案（内核启动时绑定的那个，设置页按它）。 */
  launchProfile: string;
  /** 新对话现在发给哪个档案。 */
  value: string;
  onChange: (profile: string) => void;
  disabled?: boolean;
}

/**
 * 新对话发给哪个档案。只在有两个以上档案时出现。
 * 选别的档案不会切换当前档案、不重启内核：对话直接在那个档案里新建，设置页仍是当前档案。
 */
export function NewChatProfilePicker({ profiles, launchProfile, value, onChange, disabled }: NewChatProfilePickerProps) {
  const [open, setOpen] = useState(false);
  const profileDisplay = useProfileDisplayResolver();
  if (profiles.length < 2) return null;
  const isOther = value !== launchProfile;
  const currentInfo = profileDisplay.resolve(value);
  const currentAvatarAgent = currentInfo.avatarAgent ?? {
    name: value,
    label: currentInfo.label,
    hasAvatar: false,
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.trigger}
          data-other={isOther ? "true" : undefined}
          data-state={open ? "open" : undefined}
          disabled={disabled}
          aria-label={`新对话发给档案 ${value}，点击更换`}
        >
          <span className={s.label}>档案</span>
          <span
            className={s.triggerAvatar}
            data-testid="new-chat-profile-trigger-avatar"
            aria-hidden="true"
          >
            <AgentAvatar agent={currentAvatarAgent} size={16} />
          </span>
          <span className={s.name}>{currentInfo.label}</span>
          <CtrlChevronDownIcon size={12} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={menu.menu} side="bottom" align="start">
          <div className={menu.menuTitle}>新对话发给</div>
          {profiles.map((name) => {
            const info = profileDisplay.resolve(name);
            const avatarAgent = info.avatarAgent ?? {
              name,
              label: info.label,
              hasAvatar: false,
            };
            return (
              <button
                key={name}
                type="button"
                className={menu.menuItem}
                data-active={name === value ? "true" : undefined}
                onClick={() => {
                  onChange(name);
                  setOpen(false);
                }}
              >
                <span
                  className={menu.menuItemAvatar}
                  data-testid="new-chat-profile-option-avatar"
                  aria-hidden="true"
                >
                  <AgentAvatar agent={avatarAgent} size={20} />
                </span>
                <span className={menu.menuItemCopy}>
                  <span className={menu.menuItemName}>{info.label}</span>
                  {info.secondarySlug ? (
                    <span className={menu.menuItemSlug}>{info.secondarySlug}</span>
                  ) : null}
                </span>
                {name === launchProfile && <span className={menu.menuItemBadge}>当前</span>}
                {name === value && <CtrlCheckIcon size={12} className={menu.menuCheck} />}
              </button>
            );
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
