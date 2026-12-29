import { useMemo, useSyncExternalStore } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import { CtrlCloseIcon } from "@hermes/icons";
import { Button, Dialog } from "@hermes/shared-ui";
import {
  composerModifiedEnterLabel,
  composerSubmitShortcutHint,
} from "@/lib/composer-submit-shortcut";
import { detectHostOS, type HostOS } from "@/lib/runtime";
import {
  getRegisteredShortcuts,
  getShortcutRegistryVersion,
  subscribeShortcutRegistry,
  type RegisteredShortcutMeta,
  type ShortcutGroup,
} from "@/lib/shortcut-registry";
import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import s from "./shortcut-cheatsheet-dialog.module.css";

interface CheatsheetRow {
  id: string;
  label: string;
  keys: string;
}

interface CheatsheetSection {
  group: ShortcutGroup;
  title: string;
  rows: CheatsheetRow[];
}

const GROUP_ORDER: ReadonlyArray<{ group: ShortcutGroup; title: string }> = [
  { group: "navigation", title: "全局导航" },
  { group: "chat", title: "对话与阅读" },
  { group: "panels", title: "面板与视图" },
];

function splitAlternatives(combo: string): string[] {
  return combo
    .split(/\s+\/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function buildCheatsheetSections(
  registered: readonly RegisteredShortcutMeta[],
  options: {
    hostOS: HostOS;
    submitShortcut: "enter" | "ctrl-enter";
  },
): CheatsheetSection[] {
  const isMac = options.hostOS === "macos";
  const buckets: Record<ShortcutGroup, CheatsheetRow[]> = {
    navigation: [],
    chat: [],
    panels: [],
  };

  for (const item of registered) {
    if (!item.label || !item.group || !item.keys) continue;
    buckets[item.group].push({
      id: item.id,
      label: item.label,
      keys: isMac ? item.keys.mac : item.keys.other,
    });
  }

  // Always include the user's live send-key preference in「对话与阅读」so it stays discoverable.
  const sendKey =
    options.submitShortcut === "ctrl-enter"
      ? composerModifiedEnterLabel(options.hostOS)
      : "Enter";
  const newlineKey = options.submitShortcut === "ctrl-enter" ? "Enter" : "Shift+Enter";
  buckets.chat.unshift(
    { id: "composer.send", label: "发送消息", keys: sendKey },
    { id: "composer.newline", label: "换行", keys: newlineKey },
  );

  // If the user opened ⌘/ outside a chat detail route, still list the in-chat find/preview shortcuts.
  const hasDetailFind = registered.some((item) => item.id === "detail.preview-and-find");
  if (!hasDetailFind) {
    buckets.chat.push(
      {
        id: "chat.find",
        label: "对话内查找",
        keys: isMac ? "⌘F" : "Ctrl+F",
      },
      {
        id: "chat.toggle-preview",
        label: "切换右侧预览分栏",
        keys: isMac ? "⌘B" : "Ctrl+B",
      },
    );
  }

  return GROUP_ORDER.map(({ group, title }) => ({
    group,
    title,
    rows: buckets[group],
  })).filter((section) => section.rows.length > 0);
}

/**
 * Centered `@hermes/shared-ui` Dialog auto-generated from `getRegisteredShortcuts()`
 * and grouped by「全局导航 / 对话与阅读 / 面板与视图」.
 */
export function ShortcutCheatsheetDialog() {
  const [open, setOpen] = useAtom(shortcutCheatsheetOpenAtom);
  const submitShortcut = useAtomValue(composerSubmitShortcutAtom);
  const navigate = useNavigate();

  const registryVersion = useSyncExternalStore(
    subscribeShortcutRegistry,
    getShortcutRegistryVersion,
    getShortcutRegistryVersion,
  );

  const hostOS = detectHostOS();
  const sections = useMemo(() => {
    void registryVersion;
    return buildCheatsheetSections(getRegisteredShortcuts(), { hostOS, submitShortcut });
  }, [hostOS, registryVersion, submitShortcut]);

  const sendHint = composerSubmitShortcutHint(submitShortcut, hostOS);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          size="md"
          data-testid="shortcut-cheatsheet-dialog"
        >
          <Dialog.Header>
            <div className={s.headerText}>
              <Dialog.Title className={s.title}>快捷键速查表</Dialog.Title>
              <Dialog.Description className={s.subtitle}>
                按当前系统自动适配按键符号，文本输入与中文输入法组合期间自动避让。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className={s.closeIconBtn}
                aria-label="关闭快捷键速查表"
              >
                <CtrlCloseIcon size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </Dialog.Header>

          <Dialog.Body>
            <div className={s.groups}>
              {sections.map((section) => (
                <section
                  key={section.group}
                  className={s.group}
                  data-testid={`shortcut-group-${section.group}`}
                >
                  <h3 className={s.groupTitle}>{section.title}</h3>
                  <div className={s.list}>
                    {section.rows.map((row) => {
                      const alternatives = splitAlternatives(row.keys);
                      return (
                        <div
                          key={row.id}
                          className={s.row}
                          data-shortcut-id={row.id}
                        >
                          <span className={s.rowLabel}>{row.label}</span>
                          <span className={s.keycapGroup}>
                            {alternatives.map((combo, idx) => (
                              <span key={combo} className={s.keycapGroup}>
                                {idx > 0 ? (
                                  <span className={s.keySep} aria-hidden="true">
                                    /
                                  </span>
                                ) : null}
                                <kbd className={s.keycap}>{combo}</kbd>
                              </span>
                            ))}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          </Dialog.Body>

          <Dialog.Footer>
            <div className={s.footerBar}>
              <span
                className={s.sendPrefSummary}
                data-testid="shortcut-send-preference"
              >
                当前发送偏好：{sendHint}
              </span>
              <div className={s.footerActions}>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setOpen(false);
                    navigate("/common");
                  }}
                >
                  调整发送键
                </Button>
                <Dialog.Close asChild>
                  <Button type="button" variant="solid" tone="accent">
                    关闭
                  </Button>
                </Dialog.Close>
              </div>
            </div>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
