// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewChatContext, type ReviewChatContextValue } from "@/hooks/use-detail-review";
import { LatestTurnChangesSlot, TurnChangesCard } from "./turn-changes-card";

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
});

describe("TurnChangesCard & LatestTurnChangesSlot", () => {
  it("renders single-line file/diff summary and opens review rail on lastTurn scope", () => {
    const onOpenReview = vi.fn();
    render(
      <TurnChangesCard
        files={[
          { path: "a.ts", added: 26, removed: 9, status: "M", staged: false },
          { path: "b.tsx", added: 14, removed: 5, status: "M", staged: false },
          { path: "c.ts", added: 8, removed: 0, status: "A", staged: false },
        ]}
        onOpenReview={onOpenReview}
      />,
    );

    const card = screen.getByTestId("turn-changes-card");
    expect(card.textContent).toContain("本轮修改了 3 个文件");
    expect(card.textContent).toContain("+48");
    expect(card.textContent).toContain("−14");

    fireEvent.click(screen.getByTestId("turn-changes-open-btn"));
    expect(onOpenReview).toHaveBeenCalledWith({ scope: "lastTurn" });
  });

  it("queries lastTurn with baseRef and hides while busy or in non-Git workspaces", async () => {
    const listMock = vi.fn().mockResolvedValue({
      files: [{ path: "src/app.ts", added: 5, removed: 2, status: "M", staged: false }],
      base: "base-sha-1",
      isRepo: true,
      sensitiveFiles: [],
    });
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      git: {
        review: {
          list: listMock,
          diff: vi.fn(),
          stage: vi.fn(),
          unstage: vi.fn(),
          revert: vi.fn(),
          revParse: vi.fn(),
          commit: vi.fn(),
          commitContext: vi.fn(),
          push: vi.fn(),
          shipInfo: vi.fn(),
          createPr: vi.fn(),
        },
        worktree: { list: vi.fn(), add: vi.fn(), remove: vi.fn() },
        branch: { list: vi.fn(), switch: vi.fn() },
        repoStatus: vi.fn(),
      },
    } as unknown as typeof window.hermesDesktop;

    const onOpenReview = vi.fn();
    const baseCtx: ReviewChatContextValue = {
      sessionId: "sess-1",
      sessionIds: ["sess-1", "gw-1"],
      workspaceRoot: "/repo",
      baseRef: "base-sha-1",
      busy: false,
      refreshTrigger: 0,
      onOpenReview,
    };

    const { rerender } = render(
      <ReviewChatContext.Provider value={baseCtx}>
        <LatestTurnChangesSlot sessionId="gw-1" />
      </ReviewChatContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("turn-changes-card")).toBeTruthy();
      expect(screen.getByTestId("turn-changes-card").textContent).toContain("本轮修改了 1 个文件");
    });
    expect(listMock).toHaveBeenCalledWith({
      repoPath: "/repo",
      scope: "lastTurn",
      baseRef: "base-sha-1",
    });

    // Hides when turn is streaming (busy).
    rerender(
      <ReviewChatContext.Provider value={{ ...baseCtx, busy: true }}>
        <LatestTurnChangesSlot sessionId="gw-1" />
      </ReviewChatContext.Provider>,
    );
    expect(screen.queryByTestId("turn-changes-card")).toBeNull();

    // Hides for pooled inactive session slots.
    rerender(
      <ReviewChatContext.Provider value={baseCtx}>
        <LatestTurnChangesSlot sessionId="other-session" />
      </ReviewChatContext.Provider>,
    );
    expect(screen.queryByTestId("turn-changes-card")).toBeNull();
  });
});
