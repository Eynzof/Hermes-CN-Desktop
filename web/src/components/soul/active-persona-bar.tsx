import {
  CtrlChevronDownIcon,
  NavHistoryIcon,
  UiEyeIcon,
} from "@hermes/icons";
import { Badge, Button, Popover } from "@hermes/shared-ui";
import { formatChars } from "@/lib/soul-format";
import { getPersonaCategoryIcon } from "@/lib/soul-persona-icons";
import type { ActivePersonaIdentity, SoulStatusBadgeInfo } from "@/lib/soul-persona-identity";
import type { SoulPresetMeta } from "@/lib/soul-store";
import s from "./active-persona-bar.module.css";

interface ActivePersonaBarProps {
  identity: ActivePersonaIdentity;
  statusBadge: SoulStatusBadgeInfo | null;
  presets: readonly SoulPresetMeta[];
  versionCount: number;
  currentHash: string | null;
  busy: boolean;
  hasUnsavedWork: boolean;
  onEdit(): void;
  onOpenHistory(): void;
  onSwitchPreset(preset: SoulPresetMeta): void;
}

export function ActivePersonaBar({
  identity,
  statusBadge,
  presets,
  versionCount,
  currentHash,
  busy,
  hasUnsavedWork,
  onEdit,
  onOpenHistory,
  onSwitchPreset,
}: ActivePersonaBarProps) {
  const Icon = getPersonaCategoryIcon(identity.category);
  const primaryLabel =
    hasUnsavedWork
      ? "继续编辑"
      : identity.source === "empty"
        ? "新建人格"
        : "编辑人格";

  return (
    <section className={s.bar} aria-label="当前人格" data-testid="active-persona-bar">
      <div className={s.main}>
        <span className={s.iconBox} aria-hidden="true">
          <Icon size={20} />
        </span>
        <div className={s.body}>
          <div className={s.titleRow}>
            <strong className={s.title}>{identity.title}</strong>
            {identity.badgeLabel && (
              <Badge tone="neutral" variant="soft" size="sm">
                {identity.badgeLabel}
              </Badge>
            )}
            {statusBadge && (
              <Badge tone={statusBadge.tone} variant="soft" size="sm" role="status">
                {statusBadge.label}
              </Badge>
            )}
            {identity.chars > 0 && (
              <span className={s.chars}>{formatChars(identity.chars)}</span>
            )}
          </div>
          <p className={s.summary}>{identity.summary}</p>
        </div>
      </div>

      <div className={s.actions}>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              trailingIcon={<CtrlChevronDownIcon size={12} />}
              aria-label={`预设 ${presets.length}`}
            >
              预设 {presets.length}
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content className={s.presetPopover} align="end" side="bottom" sideOffset={8}>
              <div className={s.popoverHead}>
                <span>已存预设</span>
                <span className={s.popoverCount}>{presets.length}</span>
              </div>
              {presets.length === 0 ? (
                <div className={s.popoverEmpty}>
                  <p>暂无预设，可保存当前人格或从人格库收藏。</p>
                  <Popover.Close asChild>
                    <Button type="button" variant="outline" size="xs" onClick={onEdit}>
                      前往编辑
                    </Button>
                  </Popover.Close>
                </div>
              ) : (
                <ul className={s.presetList} aria-label="快速切换预设">
                  {presets.map((preset) => {
                    const active = currentHash !== null && preset.hash === currentHash;
                    return (
                      <li key={preset.id}>
                        <Popover.Close asChild>
                          <button
                            type="button"
                            className={s.presetOption}
                            data-active={active ? "true" : undefined}
                            disabled={busy || active}
                            onClick={() => onSwitchPreset(preset)}
                          >
                            <span className={s.presetName}>{preset.name}</span>
                            <span className={s.presetMeta}>
                              {active ? "使用中" : formatChars(preset.chars)}
                            </span>
                          </button>
                        </Popover.Close>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <Button
          type="button"
          variant="outline"
          size="sm"
          leadingIcon={<NavHistoryIcon size={16} />}
          onClick={onOpenHistory}
        >
          历史 {versionCount}
        </Button>

        <Button
          type="button"
          variant="solid"
          tone="accent"
          size="sm"
          leadingIcon={hasUnsavedWork ? <UiEyeIcon size={16} /> : undefined}
          onClick={onEdit}
        >
          {primaryLabel}
        </Button>
      </div>
    </section>
  );
}
