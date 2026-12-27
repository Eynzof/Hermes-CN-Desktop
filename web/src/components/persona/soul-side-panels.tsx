import {
  ChatCopyIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatMoreIcon,
  CtrlPlusIcon,
  ImRefreshIcon,
  UiEyeIcon,
} from "@hermes/icons";
import { Button, Popover } from "@hermes/shared-ui";
import { formatChars, formatSoulTime } from "@/lib/soul-format";
import {
  SOUL_MAX_VERSIONS,
  SOUL_SOURCE_LABELS,
  type SoulPresetMeta,
  type SoulVersionMeta,
} from "@/lib/soul-store";
import s from "./soul-workbench.module.css";

// ── 预设 ─────────────────────────────────────────────────────

interface PresetsPanelProps {
  presets: readonly SoulPresetMeta[];
  currentHash: string | null;
  busy: boolean;
  onCreate(): void;
  onSwitch(preset: SoulPresetMeta): void;
  onView(preset: SoulPresetMeta): void;
  onOverwrite(preset: SoulPresetMeta): void;
  onRename(preset: SoulPresetMeta): void;
  onDuplicate(preset: SoulPresetMeta): void;
  onDelete(preset: SoulPresetMeta): void;
}

export function SoulPresetsPanel({
  presets,
  currentHash,
  busy,
  onCreate,
  onSwitch,
  onView,
  onOverwrite,
  onRename,
  onDuplicate,
  onDelete,
}: PresetsPanelProps) {
  return (
    <div className={s.sideBody}>
      <div className={s.sideIntro}>
        <p>把调好的人格存成预设，需要时一键切换。</p>
        <Button type="button" variant="outline" size="sm" leadingIcon={<CtrlPlusIcon size={16} />} onClick={onCreate}>
          新建
        </Button>
      </div>

      {presets.length === 0 ? (
        <div className={s.sideEmpty}>
          还没有预设。
          <br />
          可以把编辑器里的内容存进来，也可以在人格市场里把喜欢的人格存为预设。
        </div>
      ) : (
        <ul className={s.itemList} aria-label="人格预设">
          {presets.map((preset) => {
            const active = currentHash !== null && preset.hash === currentHash;
            return (
              <li key={preset.id} className={s.item} data-active={active ? "true" : undefined}>
                <button type="button" className={s.itemMain} onClick={() => onView(preset)}>
                  <span className={s.itemTitle}>
                    <strong>{preset.name}</strong>
                    {active && <span className={s.chip} data-tone="ok">使用中</span>}
                  </span>
                  <span className={s.itemMeta}>
                    {formatChars(preset.chars)} · {formatSoulTime(preset.updatedAt)}更新
                    {preset.origin?.kind === "market" ? " · 来自人格市场" : ""}
                  </span>
                </button>
                <div className={s.itemActions}>
                  {!active && (
                    <Button type="button" variant="soft" tone="accent" size="xs" disabled={busy} onClick={() => onSwitch(preset)}>
                      切换
                    </Button>
                  )}
                  <Popover.Root>
                    <Popover.Trigger asChild>
                      <button type="button" className={s.iconButton} aria-label={`${preset.name} 的更多操作`}>
                        <ChatMoreIcon size={16} />
                      </button>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content className={s.menu} align="end" side="bottom" sideOffset={4} role="menu">
                        <Popover.Close asChild>
                          <button type="button" role="menuitem" onClick={() => onView(preset)}>
                            <UiEyeIcon size={12} /> 查看内容
                          </button>
                        </Popover.Close>
                        <Popover.Close asChild>
                          <button type="button" role="menuitem" onClick={() => onOverwrite(preset)}>
                            <ImRefreshIcon size={12} /> 用编辑器内容更新
                          </button>
                        </Popover.Close>
                        <Popover.Close asChild>
                          <button type="button" role="menuitem" onClick={() => onRename(preset)}>
                            <ChatEditIcon size={12} /> 重命名
                          </button>
                        </Popover.Close>
                        <Popover.Close asChild>
                          <button type="button" role="menuitem" onClick={() => onDuplicate(preset)}>
                            <ChatCopyIcon size={12} /> 复制一份
                          </button>
                        </Popover.Close>
                        <div className={s.menuSep} />
                        <Popover.Close asChild>
                          <button type="button" role="menuitem" data-tone="danger" onClick={() => onDelete(preset)}>
                            <ChatDeleteIcon size={12} /> 删除
                          </button>
                        </Popover.Close>
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ── 历史版本 ─────────────────────────────────────────────────

interface HistoryPanelProps {
  versions: readonly SoulVersionMeta[];
  currentHash: string | null;
  onOpen(version: SoulVersionMeta): void;
}

export function SoulHistoryPanel({ versions, currentHash, onOpen }: HistoryPanelProps) {
  // 只把最新一条与当前内容相同的版本标成「当前」。
  const currentId = currentHash ? versions.find((v) => v.hash === currentHash)?.id : undefined;
  return (
    <div className={s.sideBody}>
      {versions.length === 0 ? (
        <div className={s.sideEmpty}>
          还没有历史版本。
          <br />
          以后每次保存、应用市场人格或切换预设，被替换的内容都会留在这里，随时可以找回。
        </div>
      ) : (
        <ol className={s.itemList} aria-label="历史版本">
          {versions.map((version) => (
            <li key={version.id} className={s.item} data-active={version.id === currentId ? "true" : undefined}>
              <button type="button" className={s.itemMain} onClick={() => onOpen(version)}>
                <span className={s.itemTitle}>
                  <strong>{formatSoulTime(version.createdAt)}</strong>
                  <span className={s.chip} data-source={version.source}>
                    {SOUL_SOURCE_LABELS[version.source]}
                  </span>
                  {version.id === currentId && <span className={s.chip} data-tone="ok">当前</span>}
                </span>
                {version.note && <span className={s.itemNote}>{version.note}</span>}
                <span className={s.itemMeta}>{formatChars(version.chars)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <p className={s.sideFoot}>只保留最近 {SOUL_MAX_VERSIONS} 个版本，更早的会自动清理。</p>
    </div>
  );
}
