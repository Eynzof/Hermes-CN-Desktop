// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "./chat-types";
import { CheckpointDrawer } from "./checkpoint-drawer";

const confirmMock = vi.fn();

vi.mock("@/lib/use-confirm", () => ({
  useOptionalConfirm: () => ({ confirm: confirmMock }),
}));

function renderWithQuery(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  confirmMock.mockReset();
});

const sampleMessages: ChatMessage[] = [
  {
    id: "u1",
    rowId: 101,
    role: "user",
    createdAt: 1_700_000_000_000,
    text: "优化认证中间件并添加单测",
    checkpoint: { hash: "aaa111222333", cwd: "/repo", taken_at: 1700000000 },
  },
];

const sampleDiff = {
  stat: " src/auth.ts | 2 +-\n 1 file changed",
  diff: [
    "diff --git a/src/auth.ts b/src/auth.ts",
    "index 111..222 100644",
    "--- a/src/auth.ts",
    "+++ b/src/auth.ts",
    "@@ -1,2 +1,2 @@",
    "-export const strict = false;",
    "+export const strict = true;",
  ].join("\n"),
};

describe("CheckpointDrawer", () => {
  it("renders disabled onboarding card and enables checkpoints with one click", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ enabled: false, checkpoints: [] })
      .mockResolvedValueOnce({ enabled: true, checkpoints: [] });
    const enableCheckpoints = vi.fn().mockResolvedValue(undefined);

    renderWithQuery(
      <CheckpointDrawer
        open
        ensureGatewaySession={vi.fn().mockResolvedValue("gw-1")}
        messages={sampleMessages}
        onClose={vi.fn()}
        rpc={{ list, diff: vi.fn(), restore: vi.fn(), enableCheckpoints }}
      />,
    );

    expect(await screen.findByTestId("checkpoint-enable-card")).toBeTruthy();
    expect(screen.getByText(/20 份快照 \/ 500 MB/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("checkpoint-enable-btn"));

    await waitFor(() => {
      expect(enableCheckpoints).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByTestId("checkpoint-empty-state")).toBeTruthy();
  });

  it("loads checkpoints, shows linked turn & diff, supports single-file, safe, and confirmed force restore", async () => {
    const list = vi.fn().mockResolvedValue({
      enabled: true,
      checkpoints: [
        { hash: "aaa111222333", timestamp: "2026-12-27T08:00:00Z", message: "before patch" },
        { hash: "bbb444555666", timestamp: "2026-12-27T07:50:00Z", message: "before write_file" },
      ],
    });
    const diff = vi.fn().mockResolvedValue(sampleDiff);
    const restore = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        restored_to: "aaa111222333",
        file: "src/auth.ts",
      })
      .mockResolvedValueOnce({
        success: true,
        restored_to: "aaa111222333",
        restored_files: ["src/auth.ts"],
        skipped_user_edits: ["README.md"],
        history_removed: 2,
      })
      .mockResolvedValueOnce({
        success: true,
        restored_to: "aaa111222333",
        restored_files: ["src/auth.ts", "README.md"],
        history_removed: 0,
      });
    const onHistoryRewound = vi.fn();

    renderWithQuery(
      <CheckpointDrawer
        open
        ensureGatewaySession={vi.fn().mockResolvedValue("gw-1")}
        messages={sampleMessages}
        onClose={vi.fn()}
        onHistoryRewound={onHistoryRewound}
        rpc={{ list, diff, restore }}
      />,
    );

    // Linked turn badge + diff view appear automatically.
    expect(await screen.findByText(/第 1 轮 · 优化认证中间件并添加单测/)).toBeTruthy();
    expect(await screen.findByTestId("checkpoint-diff-view")).toBeTruthy();
    expect(screen.getByText("+export const strict = true;")).toBeTruthy();

    // 1. Single-file restore.
    fireEvent.click(screen.getByTestId("restore-single-file-src/auth.ts"));
    await waitFor(() => {
      expect(restore).toHaveBeenNthCalledWith(1, "gw-1", {
        hash: "aaa111222333",
        filePath: "src/auth.ts",
        profile: undefined,
      });
    });

    // 2. Safe workspace restore reports skipped_user_edits and triggers onHistoryRewound.
    fireEvent.click(screen.getByTestId("checkpoint-restore-safe-btn"));
    await waitFor(() => {
      expect(restore).toHaveBeenNthCalledWith(2, "gw-1", {
        hash: "aaa111222333",
        all: false,
        profile: undefined,
      });
    });
    expect(onHistoryRewound).toHaveBeenCalledWith("gw-1");
    expect(await screen.findByTestId("checkpoint-restore-feedback")).toBeTruthy();
    expect(screen.getByText(/已安全保留你手动修改的文件：README\.md/)).toBeTruthy();

    // 3. Force overwrite cancels when confirmation dialog is declined, runs when confirmed.
    confirmMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByTestId("checkpoint-restore-force-btn"));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(confirmMock.mock.calls[0]?.[0]).toMatchObject({ danger: true, title: "强制全量覆盖工作区" });
    expect(restore).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId("checkpoint-restore-force-btn"));
    await waitFor(() => {
      expect(restore).toHaveBeenNthCalledWith(3, "gw-1", {
        hash: "aaa111222333",
        all: true,
        profile: undefined,
      });
    });
  });

  it("disables whole-tree restore while busy but keeps single-file restore available", async () => {
    renderWithQuery(
      <CheckpointDrawer
        open
        busy
        ensureGatewaySession={vi.fn().mockResolvedValue("gw-1")}
        messages={sampleMessages}
        onClose={vi.fn()}
        rpc={{
          list: vi.fn().mockResolvedValue({
            enabled: true,
            checkpoints: [{ hash: "aaa111222333", timestamp: "2026-12-27T08:00:00Z", message: "before patch" }],
          }),
          diff: vi.fn().mockResolvedValue(sampleDiff),
          restore: vi.fn(),
        }}
      />,
    );

    expect(await screen.findByTestId("checkpoint-diff-view")).toBeTruthy();
    expect((screen.getByTestId("checkpoint-restore-safe-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("checkpoint-restore-force-btn") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("restore-single-file-src/auth.ts") as HTMLButtonElement).disabled).toBe(false);
  });
});
