import { describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  executeRollbackSlashCommand,
  formatChangedFilesSummary,
  formatRollbackRestoreSummary,
  parseRollbackSlashArg,
} from "./rollback-slash";

describe("parseRollbackSlashArg", () => {
  it("parses open, list, diff, single-file, and --all forms accurately", () => {
    expect(parseRollbackSlashArg("")).toEqual({ kind: "open" });
    expect(parseRollbackSlashArg("list")).toEqual({ kind: "open" });
    expect(parseRollbackSlashArg("LIST")).toEqual({ kind: "open" });
    expect(parseRollbackSlashArg("diff 2")).toEqual({ kind: "diff", target: "2" });
    expect(parseRollbackSlashArg("diff abc1234")).toEqual({ kind: "diff", target: "abc1234" });
    expect(parseRollbackSlashArg("1")).toEqual({ kind: "restore", target: "1", all: false });
    expect(parseRollbackSlashArg("abc1234 src/auth.ts")).toEqual({
      kind: "restore",
      target: "abc1234",
      filePath: "src/auth.ts",
      all: false,
    });
    expect(parseRollbackSlashArg("2 --all")).toEqual({
      kind: "restore",
      target: "2",
      all: true,
    });
    expect(parseRollbackSlashArg('abc1234 "src/my file.ts" --all')).toEqual({
      kind: "restore",
      target: "abc1234",
      filePath: "src/my file.ts",
      all: true,
    });
  });
});

describe("formatRollbackRestoreSummary & formatChangedFilesSummary", () => {
  it("lists concrete file names and preserved user edits cleanly", () => {
    expect(formatChangedFilesSummary(["a.ts", "b.ts"])).toBe("a.ts、b.ts");
    expect(formatChangedFilesSummary(["a.ts", "b.ts", "c.ts", "d.ts"], 2)).toBe("a.ts、b.ts 等 4 个文件");

    const summary = formatRollbackRestoreSummary(
      {
        success: true,
        restored_to: "a1b2c3d4e5",
        restored_files: ["src/app.ts", "src/routes.ts"],
        skipped_user_edits: ["README.md"],
        history_removed: 2,
      },
      { target: "1", all: false },
    );
    expect(summary).toContain("安全恢复");
    expect(summary).toContain("src/app.ts、src/routes.ts");
    expect(summary).toContain("README.md");
    expect(summary).toContain("2 条对话记录");
  });
});

describe("executeRollbackSlashCommand", () => {
  it("opens drawer on empty/list and focuses target hash on diff", async () => {
    const openDrawer = vi.fn();
    const appendNotice = vi.fn();

    await executeRollbackSlashCommand({
      arg: "list",
      fallbackSessionId: "s1",
      ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
      openDrawer,
      appendNotice,
    });
    expect(openDrawer).toHaveBeenCalledWith();

    await executeRollbackSlashCommand({
      arg: "diff abc1234",
      fallbackSessionId: "s1",
      ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
      openDrawer,
      appendNotice,
    });
    expect(openDrawer).toHaveBeenCalledWith({ focusHash: "abc1234" });
  });

  it("calls restoreFn, refreshes history when history_removed > 0, and posts actionable notice", async () => {
    const restoreFn = vi.fn().mockResolvedValue({
      success: true,
      restored_to: "abc12345",
      restored_files: ["src/index.ts"],
      skipped_user_edits: ["notes.md"],
      history_removed: 2,
    });
    const onHistoryRewound = vi.fn();
    const appendNotice = vi.fn();

    await executeRollbackSlashCommand({
      arg: "1",
      fallbackSessionId: "s1",
      ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
      openDrawer: vi.fn(),
      appendNotice,
      onHistoryRewound,
      restoreFn,
    });

    expect(restoreFn).toHaveBeenCalledWith("gw-1", {
      hash: "1",
      filePath: undefined,
      all: false,
      profile: undefined,
    });
    expect(onHistoryRewound).toHaveBeenCalledWith("gw-1");
    expect(appendNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "gw-1",
        level: "warning",
        action: expect.objectContaining({ kind: "open_checkpoints", focusHash: "abc12345" }),
      }),
    );
  });

  it("posts friendly info notice when older Core lacks rollback.restore", async () => {
    const appendNotice = vi.fn();
    await executeRollbackSlashCommand({
      arg: "1",
      fallbackSessionId: "s1",
      ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
      openDrawer: vi.fn(),
      appendNotice,
      restoreFn: vi.fn().mockRejectedValue(new GatewayRpcError(-32601, "method not found")),
    });

    expect(appendNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "info",
        text: expect.stringContaining("暂不支持文件检查点回滚"),
      }),
    );
  });
});
