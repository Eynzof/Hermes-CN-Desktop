// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARCHIVE_UNDO_TTL_MS,
  rememberArchivedSession,
  resetArchiveUndoHistory,
} from "@/stores/archive-undo";

const unarchiveMutateAsync = vi.fn();
const pinSessionMock = vi.fn();
const assignSessionToFolderMock = vi.fn();

vi.mock("@/hooks/use-sessions", () => ({
  useUnarchiveSession: () => ({
    mutateAsync: unarchiveMutateAsync,
  }),
}));

vi.mock("@/lib/session-ui-state", () => ({
  pinSession: (...args: unknown[]) => pinSessionMock(...args),
}));

vi.mock("@/lib/session-folders", () => ({
  assignSessionToFolder: (...args: unknown[]) => assignSessionToFolderMock(...args),
}));

import { ArchiveUndoToast } from "./archive-undo-toast";

beforeEach(() => {
  vi.useFakeTimers();
  unarchiveMutateAsync.mockReset().mockResolvedValue({ ok: true });
  pinSessionMock.mockReset();
  assignSessionToFolderMock.mockReset();
  resetArchiveUndoHistory();
});

beforeEach(() => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  return () => platform.mockRestore();
});

afterEach(() => {
  cleanup();
  resetArchiveUndoHistory();
  vi.useRealTimers();
});

describe("ArchiveUndoToast", () => {
  it("renders toast on archive, restores via Cmd+Z outside inputs, and ignores Cmd+Z inside textarea", async () => {
    render(
      <div>
        <textarea aria-label="输入框" />
        <ArchiveUndoToast />
      </div>,
    );

    act(() => {
      rememberArchivedSession({
        sessionId: "sess-1",
        title: "架构评审",
        profile: "B",
        wasPinned: true,
        previousFolderId: "fld_research01",
      });
    });

    expect(screen.getByTestId("archive-undo-toast").textContent).toContain("已归档「架构评审」");

    // Focus inside textarea: Cmd+Z must NOT trigger archive undo.
    const textarea = screen.getByRole("textbox", { name: "输入框" });
    textarea.focus();
    fireEvent.keyDown(textarea, { key: "z", metaKey: true });
    expect(unarchiveMutateAsync).not.toHaveBeenCalled();

    // A different profile is active. Restore B's folder without touching its sibling's bare pin.
    textarea.blur();
    await act(async () => {
      fireEvent.keyDown(window, { key: "z", metaKey: true });
      await Promise.resolve();
    });

    expect(unarchiveMutateAsync).toHaveBeenCalledWith({ id: "sess-1", profile: "B" });
    expect(pinSessionMock).not.toHaveBeenCalled();
    expect(assignSessionToFolderMock).toHaveBeenCalledWith("sess-1", "fld_research01", "B", { preserveBareKey: true });
    expect(screen.queryByTestId("archive-undo-toast")).toBeNull();
  });

  it("restores an unshared pin in the active profile", async () => {
    rememberArchivedSession({ sessionId: "own", title: "本档案会话", profile: "default", wasPinned: true });
    render(<ArchiveUndoToast />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^撤销 \(/ })); });
    expect(pinSessionMock).toHaveBeenCalledWith("own");
  });

  it("auto-dismisses after 8 seconds unless hovered", () => {
    render(<ArchiveUndoToast />);

    act(() => {
      rememberArchivedSession({ sessionId: "sess-2", title: "临时会话" });
    });

    const toast = screen.getByTestId("archive-undo-toast");
    fireEvent.mouseEnter(toast);
    act(() => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_TTL_MS + 1000);
    });
    expect(screen.queryByTestId("archive-undo-toast")).not.toBeNull();

    fireEvent.mouseLeave(toast);
    act(() => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_TTL_MS);
    });
    expect(screen.queryByTestId("archive-undo-toast")).toBeNull();
  });
});
