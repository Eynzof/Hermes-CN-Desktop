import { useCallback, useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { CtrlCloseIcon, ImResetIcon } from "@hermes/icons";
import { useUnarchiveSession } from "@/hooks/use-sessions";
import { assignSessionToFolder } from "@/lib/session-folders";
import { canUseBareSessionKey } from "@/lib/session-profile";
import { pinSession } from "@/lib/session-ui-state";
import {
  ARCHIVE_UNDO_TTL_MS,
  activeArchiveUndoAtom,
  archiveUndoErrorAtom,
  archiveUndoInFlightAtom,
  dismissArchiveUndo,
  shouldTriggerArchiveUndoShortcut,
  undoArchiveEntry,
  type ArchiveUndoEntry,
} from "@/stores/archive-undo";
import s from "./archive-undo-toast.module.css";

function undoShortcutLabel(): string {
  return typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "⌘Z" : "Ctrl+Z";
}

export function ArchiveUndoToast() {
  const entry = useAtomValue(activeArchiveUndoAtom);
  const inFlightHandle = useAtomValue(archiveUndoInFlightAtom);
  const error = useAtomValue(archiveUndoErrorAtom);
  const unarchiveSession = useUnarchiveSession();
  const [hovered, setHovered] = useState(false);

  const isRestoring = entry !== null && inFlightHandle === entry.handle;

  const restore = useCallback(
    async (target: ArchiveUndoEntry) => {
      const profile = target.profile ?? "default";
      await unarchiveSession.mutateAsync({ id: target.sessionId, profile });
      if (target.wasPinned && canUseBareSessionKey(target.sessionId, profile)) {
        pinSession(target.sessionId);
      }
      if (target.previousFolderId) {
        assignSessionToFolder(target.sessionId, target.previousFolderId, profile, { preserveBareKey: true });
      }
      return true;
    },
    [unarchiveSession],
  );

  const handleUndo = useCallback(() => {
    if (!entry) return;
    void undoArchiveEntry(entry.handle, restore);
  }, [entry, restore]);

  // Auto-dismiss after 8s (paused while hovering or restoring).
  useEffect(() => {
    if (!entry || hovered || isRestoring) return;
    const timer = window.setTimeout(() => {
      dismissArchiveUndo(entry.handle);
    }, ARCHIVE_UNDO_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [entry, hovered, isRestoring]);

  // Global ⌘Z / Ctrl+Z shortcut while an archive undo entry is active (guarded against inputs).
  useEffect(() => {
    if (!entry) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldTriggerArchiveUndoShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      void undoArchiveEntry(entry.handle, restore);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [entry, restore]);

  if (!entry) return null;

  const shortcut = undoShortcutLabel();

  return (
    <div
      className={s.toast}
      role="status"
      aria-live="polite"
      data-testid="archive-undo-toast"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className={s.body}>
        <span className={s.message} title={entry.title}>
          已归档「{entry.title}」
        </span>
        {error ? <span className={s.error}>撤销失败：{error}</span> : null}
      </div>
      <div className={s.actions}>
        <button
          type="button"
          className={s.undoButton}
          onClick={handleUndo}
          disabled={isRestoring}
        >
          <ImResetIcon size={12} aria-hidden="true" />
          <span>{isRestoring ? "正在撤销…" : `撤销 (${shortcut})`}</span>
        </button>
        <button
          type="button"
          className={s.closeButton}
          onClick={() => dismissArchiveUndo(entry.handle)}
          disabled={isRestoring}
          aria-label="关闭归档提示"
          title="关闭"
        >
          <CtrlCloseIcon size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
