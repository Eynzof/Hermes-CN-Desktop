import { describe, expect, it } from "vitest";
import { completeToolPart } from "@/stores/chat-runtime/parts";
import type { HermesToolPart } from "@/stores/chat-runtime/types";
import { toolResultError } from "./tool-result";

function runningTool(overrides: Partial<HermesToolPart> = {}): HermesToolPart {
  return {
    type: "tool",
    toolCallId: "call-1",
    name: "terminal",
    state: "running",
    input: { command: "codex exec 'hello'" },
    startedAt: 1000,
    ...overrides,
  };
}

describe("toolResultError", () => {
  it("parses Canonical Gateway JSON string results and extracts error details", () => {
    expect(
      toolResultError(JSON.stringify({ error: "pty requires background=true in headless mode" })),
    ).toBe("pty requires background=true in headless mode");
    expect(
      toolResultError(JSON.stringify({ success: false, message: "command denied" })),
    ).toBe("command denied");
    expect(
      toolResultError(JSON.stringify({ status: "error", detail: "sandbox failed" })),
    ).toBe("sandbox failed");
    expect(
      toolResultError(JSON.stringify({ status: "failed" })),
    ).toBe("工具执行失败");
  });

  it("preserves legacy decoded object results", () => {
    expect(toolResultError({ error: "permission denied" })).toBe("permission denied");
    expect(toolResultError({ success: false, note: "missing path" })).toBe("missing path");
    expect(toolResultError({ success: true, output: "ok" })).toBeUndefined();
  });

  it("safely ignores plain non-JSON strings and malformed JSON", () => {
    expect(toolResultError("output about an error")).toBeUndefined();
    expect(toolResultError("{not valid json")).toBeUndefined();
    expect(toolResultError(JSON.stringify({ error: "   ", success: true }))).toBeUndefined();
    expect(toolResultError(JSON.stringify(["error"]))).toBeUndefined();
    expect(toolResultError(null)).toBeUndefined();
  });
});

describe("completeToolPart (Canonical tool.complete compatibility)", () => {
  it("marks state=error and preserves errorText for Canonical JSON string result + is_error=true", () => {
    const rawResult = JSON.stringify({ error: "pty requires background=true in headless mode" });
    const completed = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        is_error: true,
        result: rawResult,
        duration_s: 0.25,
      },
      2000,
    );

    expect(completed.state).toBe("error");
    expect(completed.errorText).toBe("pty requires background=true in headless mode");
    expect(completed.output).toBe(rawResult);
    expect(completed.completedAt).toBe(1250);
  });

  it("marks state=error with explicit fallback when is_error=true has no structured error field", () => {
    const plain = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        is_error: true,
        result: "permission denied while spawning process",
      },
      2000,
    );
    expect(plain.state).toBe("error");
    expect(plain.errorText).toBe("permission denied while spawning process");

    const exitOnly = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        is_error: true,
        result: JSON.stringify({ output: "fatal: not a git repository", exit_code: 128 }),
      },
      2000,
    );
    expect(exitOnly.state).toBe("error");
    expect(exitOnly.errorText).toBe("命令退出码 128");

    const bare = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        is_error: true,
      },
      2000,
    );
    expect(bare.state).toBe("error");
    expect(bare.errorText).toBe("工具执行失败");
  });

  it("prefers payload.error over parsed result error and preserves legacy object payloads", () => {
    const legacyErr = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        error: "explicit gateway error",
        result: { error: "inner error" },
      },
      2000,
    );
    expect(legacyErr.state).toBe("error");
    expect(legacyErr.errorText).toBe("explicit gateway error");

    const legacyObjErr = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        result: { error: "object error" },
      },
      2000,
    );
    expect(legacyObjErr.state).toBe("error");
    expect(legacyObjErr.errorText).toBe("object error");

    const ok = completeToolPart(
      runningTool(),
      {
        tool_id: "call-1",
        name: "terminal",
        is_error: false,
        result: JSON.stringify({ output: "all tests passed", exit_code: 0 }),
      },
      2000,
    );
    expect(ok.state).toBe("done");
    expect(ok.errorText).toBeUndefined();
    expect(ok.output).toBe(JSON.stringify({ output: "all tests passed", exit_code: 0 }));
  });
});
