import { describe, expect, it } from "vitest";
import { arcState, boardSlugFromName, compactNumber, errText, initials, isLockedTarget, shortId } from "./format";
import type { KanbanTask } from "./types";

const task = (patch: Partial<KanbanTask>): KanbanTask => ({ id: "t_abcdef123", title: "x", status: "ready", ...patch });

describe("看板格式化", () => {
  it("从内核的 409 里取出 detail", () => {
    expect(errText(new Error('HTTP 409: {"detail":"不能拖进运行中"}'))).toBe("不能拖进运行中");
    expect(errText(new Error("HTTP 500: boom"))).toBe("HTTP 500: boom");
    expect(errText("plain")).toBe("plain");
  });

  it("执行状态：运行中、无心跳、排队", () => {
    const now = 1_000_000;
    expect(arcState(task({ status: "running", last_heartbeat_at: now - 30 }), "", now)).toBe("running");
    expect(arcState(task({ status: "running", last_heartbeat_at: now - 121 }), "", now)).toBe("stale");
    expect(arcState(task({ status: "ready", assignee: "coder" }), "", now)).toBe("queued");
    // 就绪又没人接：有默认负责人才算排队。
    expect(arcState(task({ status: "ready" }), "", now)).toBeNull();
    expect(arcState(task({ status: "ready" }), "default", now)).toBe("queued");
    expect(arcState(task({ status: "triage" }), "", now)).toBe("queued");
    expect(arcState(task({ status: "done" }), "", now)).toBeNull();
  });

  it("系统占用的列不能拖进去", () => {
    expect(isLockedTarget("running")).toBe(true);
    expect(isLockedTarget("review")).toBe(true);
    expect(isLockedTarget("scheduled")).toBe(true);
    expect(isLockedTarget("done")).toBe(false);
  });

  it("看板名转 slug，中文名退回 board-<时间>", () => {
    expect(boardSlugFromName("Team Board 2")).toBe("team-board-2");
    expect(boardSlugFromName("  ")).toBe("");
    expect(boardSlugFromName("研发看板", 36 ** 3)).toBe("board-1000");
  });

  it("短 id、缩写、紧凑数字", () => {
    expect(shortId("t_abcdef123")).toBe("abcdef");
    expect(initials("data-analyst")).toBe("DA");
    expect(initials("研发")).toBe("研");
    expect(compactNumber(1234)).toBe("1.2k");
    expect(compactNumber(2_000_000)).toBe("2M");
    expect(compactNumber(undefined)).toBe("?");
  });
});
