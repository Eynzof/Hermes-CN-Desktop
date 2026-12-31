import { useMemo } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import { CtrlCloseIcon } from "@hermes/icons";
import { Button, Dialog } from "@hermes/shared-ui";
import {
  composerModifiedEnterLabel,
  composerSubmitShortcutHint,
} from "@/lib/composer-submit-shortcut";
import { detectHostOS, runtime, type HostOS } from "@/lib/runtime";
import { KEY_ACTIONS, shortcutLabel, type ShortcutGroup } from "@/lib/keymap";
import { formatChord, isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { classicModeAtom, composerSubmitShortcutAtom } from "@/stores/ui";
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
  { group: "chat", title: "对话与输入" },
  { group: "panels", title: "预览与终端" },
  { group: "editor", title: "编辑器与看板" },
];

function splitAlternatives(combo: string): string[] {
  return combo
    .split(/\s+\/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function buildCheatsheetSections(options: {
  hostOS: HostOS;
  submitShortcut: "enter" | "ctrl-enter";
  desktop: boolean;
  escStopsGeneration: boolean;
}): CheatsheetSection[] {
  const buckets: Record<ShortcutGroup, CheatsheetRow[]> = {
    navigation: [], chat: [], panels: [], editor: [],
  };
  for (const item of KEY_ACTIONS) {
    if (item.desktopOnly && !options.desktop) continue;
    const keys = shortcutLabel(item, options.hostOS);
    if (!keys) continue;
    const label = item.id === "chat.dismiss" && options.escStopsGeneration
      ? "关闭浮层或停止生成（经典模式）" : item.label;
    buckets[item.group].push({ id: item.id, label, keys });
  }

  const sendKey =
    options.submitShortcut === "ctrl-enter"
      ? composerModifiedEnterLabel(options.hostOS)
      : "Enter";
  const newlineKey = options.submitShortcut === "ctrl-enter" ? "Enter" : formatChord("Shift+Enter", options.hostOS);
  buckets.chat.unshift(
    { id: "composer.send", label: "发送消息", keys: sendKey },
    { id: "composer.newline", label: "换行", keys: newlineKey },
  );

  return GROUP_ORDER.map(({ group, title }) => ({
    group,
    title,
    rows: buckets[group],
  })).filter((section) => section.rows.length > 0);
}

export function ShortcutCheatsheetDialog() {
  const [open, setOpen] = useAtom(shortcutCheatsheetOpenAtom);
  const submitShortcut = useAtomValue(composerSubmitShortcutAtom);
  const navigate = useNavigate();

  const { escStopsGeneration } = useAtomValue(classicModeAtom);
  const hostOS = detectHostOS();
  const desktop = runtime.platform === "tauri";
  const sections = useMemo(() => buildCheatsheetSections({
    hostOS, submitShortcut, desktop, escStopsGeneration,
  }), [hostOS, submitShortcut, desktop, escStopsGeneration]);
  const sendHint = composerSubmitShortcutHint(submitShortcut, hostOS);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          size="md"
          onEscapeKeyDown={(event) => {
            if (isImeComposingKeyboardEvent(event)) event.preventDefault();
          }}
          data-testid="shortcut-cheatsheet-dialog"
        >
          <Dialog.Header>
            <div className={s.headerText}>
              <Dialog.Title className={s.title}>快捷键速查表</Dialog.Title>
              <Dialog.Description className={s.subtitle}>
                以下快捷键适用于当前系统。部分操作仅在对应页面可用。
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
