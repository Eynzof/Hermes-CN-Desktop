import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  isContainerCheckpointError,
  isRollbackUnsupportedError,
  isSkipHistoryRewindUnsupportedError,
  requestRollbackDiff,
  requestRollbackList,
  requestRollbackRestore,
  requestRollbackSessionDiff,
} from "./rollback-rpc";

const mockRequest = vi.hoisted(() => vi.fn());

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({ request: mockRequest }),
  };
});

vi.mock("@/lib/gateway-runtime", () => ({
  ensureGatewayRuntime: vi.fn(),
}));

afterEach(() => {
  mockRequest.mockReset();
});

describe("rollback-rpc", () => {
  it("calls rollback.list with undo_since and undo_message_id and parses checkpoints + undo_hint", async () => {
    mockRequest.mockResolvedValueOnce({
      enabled: true,
      checkpoints: [{ hash: "abc1234567", timestamp: "2026-12-27T08:00:00Z", message: "before patch" }],
      undo_hint: { files: ["src/a.ts"], text: "1 file changed" },
    });

    const result = await requestRollbackList("gw-1", {
      undoSince: 1798358400,
      undoMessageId: 42,
    });

    expect(mockRequest).toHaveBeenCalledWith(
      "rollback.list",
      { session_id: "gw-1", undo_since: 1798358400, undo_message_id: 42 },
      { timeoutMs: 30_000 },
    );
    expect(result.enabled).toBe(true);
    expect(result.checkpoints[0]?.hash).toBe("abc1234567");
    expect(result.undo_hint?.files).toEqual(["src/a.ts"]);
  });

  it("gracefully retries rollback.list without undo params on older Core returning 4001 invalid_params", async () => {
    mockRequest
      .mockRejectedValueOnce(new GatewayRpcError(4001, "invalid_params: Extra inputs are not permitted: undo_message_id"))
      .mockResolvedValueOnce({
        enabled: true,
        checkpoints: [{ hash: "legacy1234", timestamp: "2026-12-27T08:00:00Z", message: "before write_file" }],
      });

    const result = await requestRollbackList("gw-1", { undoMessageId: 101 });

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(mockRequest).toHaveBeenNthCalledWith(
      2,
      "rollback.list",
      { session_id: "gw-1" },
      { timeoutMs: 30_000 },
    );
    expect(result.checkpoints[0]?.hash).toBe("legacy1234");
  });

  it("sends wire field `hash` for rollback.diff and rollback.restore (including skip_history_rewind)", async () => {
    mockRequest.mockResolvedValueOnce({
      stat: " src/a.ts | 2 +-",
      diff: "diff --git a/src/a.ts b/src/a.ts\n-a\n+b\n",
    });

    const diff = await requestRollbackDiff("gw-1", "abc1234");
    expect(mockRequest).toHaveBeenCalledWith(
      "rollback.diff",
      { session_id: "gw-1", hash: "abc1234" },
      { timeoutMs: 30_000 },
    );
    expect(diff.diff).toContain("+b");

    mockRequest.mockResolvedValueOnce({
      success: true,
      restored_to: "abc1234",
      restored_files: ["src/a.ts"],
      skipped_user_edits: ["src/manual.ts"],
      history_removed: 0,
    });

    const restore = await requestRollbackRestore("gw-1", {
      hash: "abc1234",
      all: false,
      skipHistoryRewind: true,
    });
    expect(mockRequest).toHaveBeenCalledWith(
      "rollback.restore",
      {
        session_id: "gw-1",
        hash: "abc1234",
        all: false,
        skip_history_rewind: true,
      },
      { timeoutMs: 60_000 },
    );
    expect(restore.history_removed).toBe(0);
    expect(restore.skipped_user_edits).toEqual(["src/manual.ts"]);
  });

  it("calls rollback.session_diff cleanly", async () => {
    mockRequest.mockResolvedValueOnce({
      enabled: true,
      success: true,
      stat: "1 file changed",
      diff: "+hello",
      diff_lines: 1,
      empty: false,
    });
    const res = await requestRollbackSessionDiff("gw-1");
    expect(mockRequest).toHaveBeenCalledWith(
      "rollback.session_diff",
      { session_id: "gw-1" },
      { timeoutMs: 30_000 },
    );
    expect(res.diff_lines).toBe(1);
  });

  it("classifies old-Core skip_history_rewind, unsupported method, and container errors accurately", () => {
    expect(
      isSkipHistoryRewindUnsupportedError(
        new GatewayRpcError(4001, "invalid_params: extra_forbidden skip_history_rewind"),
      ),
    ).toBe(true);
    expect(isSkipHistoryRewindUnsupportedError(new GatewayRpcError(4009, "session busy"))).toBe(false);

    expect(isRollbackUnsupportedError(new GatewayRpcError(-32601, "method not found"))).toBe(true);
    expect(isRollbackUnsupportedError(new Error("permission denied"))).toBe(false);

    expect(isContainerCheckpointError(new Error("unsupported_terminal_backend: docker container"))).toBe(true);
    expect(isContainerCheckpointError(new Error("disk full"))).toBe(false);
  });
});
