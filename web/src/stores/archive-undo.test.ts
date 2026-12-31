// @vitest-environment jsdom
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activeArchiveUndoAtom,
  archiveUndoErrorAtom,
  dismissArchiveUndo,
  forgetArchivedSession,
  rememberArchivedSession,
  resetArchiveUndoHistory,
  shouldTriggerArchiveUndoShortcut,
  undoArchiveEntry,
  undoLastArchive,
} from "./archive-undo";

afterEach(() => {
  resetArchiveUndoHistory();
});

describe("archive-undo store", () => {
  it("tracks newest archived session and deduplicates repeated archives of the same session", () => {
    const store = getDefaultStore();
    const h1 = rememberArchivedSession({ sessionId: "s1", title: "会话 A" });
    const h2 = rememberArchivedSession({ sessionId: "s2", title: "会话 B" });
    expect(store.get(activeArchiveUndoAtom)?.handle).toBe(h2);

    const h3 = rememberArchivedSession({ sessionId: "s1", title: "会话 A 更新" });
    expect(h3).toBeGreaterThan(h1);
    expect(store.get(activeArchiveUndoAtom)).toMatchObject({
      handle: h3,
      sessionId: "s1",
      title: "会话 A 更新",
    });

    forgetArchivedSession("s1");
    expect(store.get(activeArchiveUndoAtom)?.sessionId).toBe("s2");

    dismissArchiveUndo(h2);
    expect(store.get(activeArchiveUndoAtom)).toBeNull();
  });

  it("serializes single-flight undo requests and keeps entry retryable on failure", async () => {
    const store = getDefaultStore();
    const handle = rememberArchivedSession({ sessionId: "s1", title: "重要对话", wasPinned: true });

    let resolveRestore: (() => void) | undefined;
    const restore = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRestore = () => resolve(true);
        }),
    );

    const first = undoArchiveEntry(handle, restore);
    const second = undoArchiveEntry(handle, restore);
    expect(await second).toBe(false);
    expect(restore).toHaveBeenCalledTimes(1);

    resolveRestore?.();
    expect(await first).toBe(true);
    expect(store.get(activeArchiveUndoAtom)).toBeNull();

    // Failure keeps entry retryable and surfaces error.
    const hFail = rememberArchivedSession({ sessionId: "s3", title: "失败重试" });
    const failingRestore = vi.fn().mockRejectedValue(new Error("网络断开"));
    expect(await undoArchiveEntry(hFail, failingRestore)).toBe(false);
    expect(store.get(activeArchiveUndoAtom)?.handle).toBe(hFail);
    expect(store.get(archiveUndoErrorAtom)).toBe("网络断开");

    expect(undoLastArchive(vi.fn().mockResolvedValue(true))).toBe(true);
  });

  it("guards Cmd+Z / Ctrl+Z when focus is in an input, textarea, contenteditable, modal, or IME", () => {
    const div = document.createElement("div");
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    const modalButton = document.createElement("button");
    modal.appendChild(modalButton);

    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, target: div }, div)).toBe(false);
    expect(shouldTriggerArchiveUndoShortcut({ key: "Z", ctrlKey: true, target: div }, div)).toBe(true);
    // Shift+Cmd+Z is redo, not undo
    platform.mockReturnValue("MacIntel");
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, target: div }, div)).toBe(true);
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", ctrlKey: true, target: div }, div)).toBe(false);
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, shiftKey: true, target: div }, div)).toBe(false);
    // IME guard
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, isComposing: true, target: div }, div)).toBe(false);
    // Editable / modal guards
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, target: input }, div)).toBe(false);
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, target: div }, textarea)).toBe(false);
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, target: editable }, div)).toBe(false);
    expect(shouldTriggerArchiveUndoShortcut({ key: "z", metaKey: true, target: modalButton }, modalButton)).toBe(false);
    platform.mockRestore();
  });
});
