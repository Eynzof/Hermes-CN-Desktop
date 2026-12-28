// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { createStore } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import {
  __resetNativeCliSessions,
  cliDelegationsBySessionAtom,
  routeCliDelegationGatewayEventAtom,
  type CliDelegationEntry,
} from "@/stores/cli-delegations";
import { CliDelegationCard, entryFromChatTool } from "./cli-delegation-card";
import type { ChatToolItem } from "./chat-types";

afterEach(() => {
  cleanup();
  __resetNativeCliSessions();
});

function makeEntry(overrides: Partial<CliDelegationEntry> = {}): CliDelegationEntry {
  return {
    id: "call-1",
    agent: "codex",
    origin: "events",
    execution: "foreground",
    status: "completed",
    mode: "exec",
    promptExcerpt: "修复单元测试",
    startedAt: 1000,
    completedAt: 3500,
    outputTail: "",
    timeline: [],
    ...overrides,
  };
}

describe("CliDelegationCard", () => {
  it("renders failed state and real error text for Canonical tool.complete JSON string error + is_error=true", () => {
    const store = createStore();
    const errorMsg = "pty requires background=true in headless mode";
    const event = {
      type: "tool.complete",
      session_id: "sess-canonical",
      payload: {
        tool_id: "call-err-1",
        name: "terminal",
        args: {
          command:
            'codex exec -m gpt-6.3-astra --effort high --sandbox workspace-write --json -o codex_last_msg.txt "你现在是执行开发者，请修复登录态"',
          pty: true,
        },
        is_error: true,
        result: JSON.stringify({ error: errorMsg }),
      },
    } as GatewayEvent;

    store.set(routeCliDelegationGatewayEventAtom, event, 2000);
    const entry = store.get(cliDelegationsBySessionAtom)["sess-canonical"]?.[0];
    expect(entry).toBeDefined();

    const { container } = render(<CliDelegationCard entry={entry!} />);
    const card = container.firstElementChild as HTMLElement;
    expect(card.getAttribute("data-status")).toBe("failed");
    expect(container.textContent).toContain("Codex");
    expect(container.textContent).toContain("失败");
    expect(container.textContent).not.toContain("已完成");
    expect(container.textContent).toContain("你现在是执行开发者，请修复登录态");
    expect(screen.getByRole("alert").textContent).toContain(errorMsg);
  });

  it("reconstructs failed entry and error message from ChatToolItem with stringified JSON error", () => {
    const errorMsg = "pty requires background=true in headless mode";
    const tool: ChatToolItem = {
      tool_id: "hist-err-1",
      name: "terminal",
      status: "error",
      arguments: {
        command: "dsh headless --json --approval-policy never '修复构建脚本'",
        pty: true,
      },
      summary: JSON.stringify({ error: errorMsg }),
      error: errorMsg,
      startedAt: 1000,
      completedAt: 2000,
    };

    const entry = entryFromChatTool(tool);
    expect(entry).not.toBeNull();
    expect(entry).toMatchObject({
      agent: "dsh",
      status: "failed",
      promptExcerpt: "修复构建脚本",
      errorText: errorMsg,
    });

    const { container } = render(<CliDelegationCard entry={entry!} />);
    expect(container.textContent).toContain("DeepSeek Harness");
    expect(container.textContent).toContain("失败");
    expect(container.textContent).not.toContain("已完成");
    expect(screen.getByRole("alert").textContent).toContain(errorMsg);
  });

  it("renders all 4 external coding agents with their labels and data-agent attributes", () => {
    const cases: Array<[CliDelegationEntry["agent"], string, string]> = [
      ["claude-code", "Claude Code", "print"],
      ["codex", "Codex", "exec"],
      ["dsh", "DeepSeek Harness", "headless"],
      ["gemini", "Gemini CLI", "print"],
    ];

    for (const [agent, label, mode] of cases) {
      const { container } = render(
        <CliDelegationCard
          entry={makeEntry({ id: `id-${agent}`, agent, mode, promptExcerpt: `${agent} task` })}
        />,
      );
      const card = container.firstElementChild as HTMLElement;
      expect(card.getAttribute("data-agent")).toBe(agent);
      expect(container.textContent).toContain(label);
      expect(container.textContent).toContain(`${agent} task`);
      cleanup();
    }
  });
});
