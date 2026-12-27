// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RewindConfirmDialog, type RewindConfirmRequest } from "./rewind-confirm-dialog";

afterEach(cleanup);

function makeTurns(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    ordinal: idx + 2,
    messageId: `u-${idx + 2}`,
    rowId: 100 + idx,
    text: `第 ${idx + 2} 轮：实现模块 ${idx + 2} 并更新测试`,
    createdAt: 1_700_000_000_000 + idx * 1000,
    ...(idx === 0 ? { checkpoint: { hash: "deadbeef1234", cwd: "/repo", taken_at: 1700000000 } } : {}),
  }));
}

describe("RewindConfirmDialog", () => {
  it("shows collapsible removed turns preview, probes affected files, and defaults to chat-only", async () => {
    const onResolve = vi.fn();
    const list = vi.fn().mockResolvedValue({
      enabled: true,
      checkpoints: [{ hash: "deadbeef1234", timestamp: "2026-12-27T08:00:00Z", message: "before patch" }],
      undo_hint: { files: ["src/auth.ts", "src/routes.ts"], text: "2 files changed" },
    });

    const request: RewindConfirmRequest = {
      kind: "rewind",
      title: "回溯到此条回复",
      description: "将删除此条回复之后的 6 轮对话内容。",
      confirmLabel: "确认回溯",
      danger: true,
      removedTurns: makeTurns(6),
      firstImpactedRowId: 100,
      firstImpactedCreatedAt: 1_700_000_000_000,
      boundCheckpoint: { hash: "deadbeef1234", cwd: "/repo", taken_at: 1700000000 },
    };

    render(
      <RewindConfirmDialog
        request={request}
        ensureGatewaySession={vi.fn().mockResolvedValue("gw-1")}
        onResolve={onResolve}
        rpc={{ list, diff: vi.fn() }}
      />,
    );

    // Initially collapses > 4 turns and expands on click.
    expect(screen.getByTestId("rewind-turns-toggle").textContent).toContain("展开其余 2 轮");
    fireEvent.click(screen.getByTestId("rewind-turns-toggle"));
    expect(screen.getByText(/第 7 轮：实现模块 7/)).toBeTruthy();

    // Affected files from rollback.list({ undo_message_id }) appear.
    await waitFor(() => {
      expect(list).toHaveBeenCalledWith("gw-1", {
        profile: undefined,
        undoMessageId: 100,
        undoSince: 1_700_000_000,
      });
    });
    expect(await screen.findByText("src/auth.ts")).toBeTruthy();
    expect(screen.getByText("src/routes.ts")).toBeTruthy();

    // Default option is chat-only; switching to chat-and-files resolves restoreFiles: true.
    expect((screen.getByTestId("rewind-option-chat-only") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId("rewind-option-chat-and-files"));
    expect(screen.getByTestId("rewind-confirm-btn").textContent).toBe("确认并同步恢复文件");

    fireEvent.click(screen.getByTestId("rewind-confirm-btn"));
    expect(onResolve).toHaveBeenCalledWith({
      confirmed: true,
      restoreFiles: true,
      checkpointHash: "deadbeef1234",
    });
  });

  it("shows honest fallback note when no bound checkpoint exists and lets user jump to drawer", async () => {
    const onResolve = vi.fn();
    const onOpenCheckpoints = vi.fn();

    render(
      <RewindConfirmDialog
        request={{
          kind: "rewind",
          title: "撤回本轮对话",
          description: "将撤回最近一轮问答。",
          confirmLabel: "确认撤回",
          danger: true,
          removedTurns: [
            { ordinal: 1, messageId: "u-1", rowId: 10, text: "问一个纯文本问题", createdAt: 1000 },
          ],
          boundCheckpoint: null,
        }}
        ensureGatewaySession={vi.fn().mockResolvedValue("gw-1")}
        onResolve={onResolve}
        onOpenCheckpoints={onOpenCheckpoints}
        rpc={{
          list: vi.fn().mockResolvedValue({ enabled: true, checkpoints: [] }),
          diff: vi.fn(),
        }}
      />,
    );

    const note = await screen.findByTestId("rewind-no-checkpoint-note");
    expect(note.textContent).toContain("当前轮无绑定文件快照，仅回溯对话");

    fireEvent.click(screen.getByTestId("rewind-confirm-btn"));
    expect(onResolve).toHaveBeenCalledWith({
      confirmed: true,
      restoreFiles: false,
    });
  });
});
