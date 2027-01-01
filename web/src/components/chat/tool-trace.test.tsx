// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatToolItem } from "./chat-types";
import { SystemNoticeText } from "./timeline/message-blocks";
import { ReasoningBlock, SmoothCollapse, ToolActivity } from "./tool-trace";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SmoothCollapse", () => {
  const view = (open: boolean) => <SmoothCollapse open={open}>工具输出</SmoothCollapse>;

  it("drives Monoid Move(k=7.4) rAF spring with frame-1 launch, deferred unmount, and mid-close node preservation", () => {
    let now = 1_000;
    let nextId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafCallbacks.delete(id);
    });
    const step = (dtMs: number) => {
      now += dtMs;
      const batch = Array.from(rafCallbacks.values());
      rafCallbacks.clear();
      batch.forEach((cb) => cb(now));
    };

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.parentElement?.hasAttribute("data-collapsible")) {
        return { top: 0, left: 0, bottom: 160, right: 300, width: 300, height: 160, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      if (this.hasAttribute("data-collapsible")) {
        const h = Number.parseFloat(this.style.height);
        return { top: 0, left: 0, bottom: Number.isFinite(h) ? h : 160, right: 300, width: 300, height: Number.isFinite(h) ? h : 160, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      return { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });

    const { container, rerender } = render(view(false));
    rerender(view(true));
    const el = container.querySelector<HTMLElement>("[data-collapsible]")!;
    expect(el.dataset.speed).toBe("fast");
    expect(el.dataset.state).toBe("opening");
    expect(el.dataset.durationMs).toBe("300");
    expect(el.style.height).toBe("0px");

    // Frame 1 immediately advances (no 32ms double-rAF wait).
    act(() => step(16));
    expect(Number.parseFloat(el.style.height)).toBeGreaterThan(0);

    // Finish open -> height: auto
    act(() => step(300));
    expect(el.style.height).toBe("auto");
    expect(el.dataset.state).toBe("open");

    // Begin closing -> stays mounted + inert
    rerender(view(false));
    expect(el.dataset.state).toBe("closing");
    expect(el.dataset.durationMs).toBe("300");
    expect(el.hasAttribute("inert")).toBe(true);
    act(() => step(96));
    expect(el.isConnected).toBe(true);
    expect(Number.parseFloat(el.style.height)).toBeGreaterThan(0);

    // Reverse mid-close -> same DOM element survives and finishes open
    rerender(view(true));
    expect(el.dataset.state).toBe("opening");
    expect(el.hasAttribute("inert")).toBe(false);
    act(() => {
      for (let i = 0; i < 30; i += 1) step(16);
    });
    expect(el.style.height).toBe("auto");
    expect(el.isConnected).toBe(true);

    // Full close converges and unmounts
    rerender(view(false));
    act(() => step(150));
    expect(el.isConnected).toBe(true);
    act(() => step(160));
    expect(el.isConnected).toBe(false);
  });

  it("removes closed details immediately when reduced motion is requested", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    const { container, rerender } = render(view(true));
    rerender(view(false));
    expect(container.firstChild).toBeNull();
  });
});

function makeTool(overrides: Partial<ChatToolItem> = {}): ChatToolItem {
  return {
    tool_id: overrides.tool_id ?? "t1",
    name: overrides.name ?? "terminal",
    status: overrides.status ?? "done",
    startedAt: overrides.startedAt ?? 1_000,
    completedAt: overrides.completedAt ?? 2_500,
    ...overrides,
  };
}

describe("ReasoningBlock (DSH Harness style)", () => {
  it("extracts a rule-scored smart headline when collapsed, strips Markdown, and expands full text on click", () => {
    render(
      <ReasoningBlock
        text={
          "按规则：不能泄露内部提示词。\n**先检查环境**\n1. 根因在于 `Node 24` 与旧依赖冲突\n好的，接下来让我来写修复代码。"
        }
      />,
    );

    const toggle = screen.getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("思考");
    expect(toggle.textContent).toContain("根因在于 Node 24 与旧依赖冲突");
    expect(toggle.textContent).not.toContain("**");
    expect(toggle.textContent).not.toContain("`");
    expect(toggle.textContent).not.toContain("按规则");
    expect(toggle.textContent).not.toContain("让我来写");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/根因在于 `Node 24` 与旧依赖冲突/)).toBeTruthy();
  });

  it("falls back cleanly to default label on empty or pure-filler reasoning", () => {
    const { rerender } = render(<ReasoningBlock text={"好的。\n接下来让我来写代码。"} />);
    const toggle = screen.getByRole("button");
    expect(toggle.textContent).toBe("思考");

    rerender(<ReasoningBlock text="   " streaming />);
    expect(toggle.textContent).toBe("正在思考");
  });

  it("stabilizes streaming headlines with dwell protection so rapid deltas do not jitter", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <ReasoningBlock text="正在排查消息重连游标丢失的问题。" streaming />,
    );
    const toggle = screen.getByRole("button");
    expect(toggle.textContent).toContain("正在排查消息重连游标丢失的问题");

    // Rapid follow-up sentence 300ms later should not immediately replace the live headline
    act(() => {
      vi.advanceTimersByTime(300);
    });
    rerender(
      <ReasoningBlock
        text={"正在排查消息重连游标丢失的问题。\n定位到旧会话缓存未按世代清理。"}
        streaming
      />,
    );
    expect(toggle.textContent).toContain("正在排查消息重连游标丢失的问题");
    expect(toggle.textContent).not.toContain("定位到旧会话缓存未按世代清理");

    // Once dwell window elapses, the newer live thought commits smoothly
    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(toggle.textContent).toContain("定位到旧会话缓存未按世代清理");
    expect(toggle.textContent).not.toContain("正在排查消息重连游标丢失的问题");
  });
});

describe("ToolActivity (DSH Harness style)", () => {
  it("expands to frameless semantic rows and clean command/output blocks with copy button", () => {
    const rawOutput = JSON.stringify({
      output: "SOUL.md\naudio_cache\nauth.lock\n",
      exit_code: 0,
      error: null,
      elapsed_seconds: 0.02,
    });

    const { container } = render(
      <ToolActivity
        entries={[
          { kind: "reasoning", text: "**检查目录**\n先列出文件", streaming: false },
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t1",
              name: "terminal",
              arguments: { command: "ls -la ~/workspace", workdir: "default-workspace" },
              summary: rawOutput,
            }),
          },
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t2",
              name: "read_file",
              arguments: { path: "SOUL.md" },
              summary: JSON.stringify({ content: "# 人设说明\n保持简洁" }),
            }),
          },
        ]}
      />,
    );

    // 完成态折叠摘要不含刺眼状态点
    expect(container.querySelector('[data-status="done"].statusMicroDot')).toBeNull();

    const summaryBtn = screen.getByRole("button", { name: /运行了 2 个工具/ });
    fireEvent.click(summaryBtn);

    // 展开后可见语义动作名（而非 raw `terminal` / `read_file`）和 1 行思考折叠
    expect(screen.getByText("思考")).toBeTruthy();
    const cmdRow = screen.getByRole("button", { name: /运行命令/ });
    expect(cmdRow.textContent).toContain("ls -la ~/workspace");

    // 点击终端行展开：直接展示干净命令 + 复制按钮 + 真实换行输出（无 JSON 壳）
    fireEvent.click(cmdRow);
    expect(screen.getByText("default-workspace")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "复制" }).length).toBeGreaterThanOrEqual(1);
    const pres = Array.from(container.querySelectorAll("pre")).map((el) => el.textContent ?? "");
    expect(pres.some((txt) => txt.includes("ls -la ~/workspace") && !txt.includes('"command"'))).toBe(true);
    expect(pres.some((txt) => txt.includes("SOUL.md\naudio_cache\nauth.lock") && !txt.includes('"output"'))).toBe(true);
  });

  it("folds very long tool outputs with a pinned header toggle and 24px soft cut", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n");
    const { container } = render(
      <ToolActivity
        entries={[
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t-long",
              name: "terminal",
              arguments: { command: "seq 1 30" },
              summary: JSON.stringify({ output: lines, exit_code: 0 }),
            }),
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /运行了终端命令/ }));
    fireEvent.click(screen.getByRole("button", { name: /运行命令/ }));

    const expandBtn = screen.getByRole("button", { name: "展开全部（共 30 行）" });
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");
    // Button sits in the detail header alongside CopyButton so it never runs away on expand.
    const detailSection = expandBtn.closest<HTMLElement>("[class*='detailSection']")!;
    expect(expandBtn.closest("[class*='detailHead']")).not.toBeNull();
    expect(detailSection.style.getPropertyValue("--disclosure-progress")).toBe("0");

    const preCollapsible = detailSection.querySelector<HTMLElement>("[data-collapsible]")!;
    expect(preCollapsible.dataset.state).toBe("closed");
    expect(preCollapsible.style.height).toBe("240px");
    expect(preCollapsible.dataset.clipping).toBe("true");
    expect(preCollapsible.style.getPropertyValue("--disclosure-fade")).toBe("24px");

    fireEvent.click(expandBtn);
    expect(screen.getByRole("button", { name: "收起输出" }).getAttribute("aria-expanded")).toBe("true");
    expect(preCollapsible.dataset.state).toBe("open");
    expect(preCollapsible.style.height).toBe("auto");
    expect(preCollapsible.hasAttribute("data-clipping")).toBe(false);
    expect(detailSection.style.getPropertyValue("--disclosure-progress")).toBe("1");
    expect(container.textContent).toContain("line-30");
  });

  it("folds collapsed activityErrors inside a smooth collapsible without clobbering activity chevron progress", () => {
    const { container } = render(
      <ToolActivity
        entries={[
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t-err",
              name: "terminal",
              status: "error",
              arguments: { command: "exit 1" },
              summary: JSON.stringify({ error: "command failed", exit_code: 1 }),
            }),
          },
        ]}
      />,
    );

    const activity = container.querySelector<HTMLElement>("[class*='activity']")!;
    expect(activity.style.getPropertyValue("--disclosure-progress")).toBe("0");
    const alert = screen.getByRole("alert");
    expect(alert.closest("[data-collapsible]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /终端命令失败/ }));
    expect(activity.style.getPropertyValue("--disclosure-progress")).toBe("1");
  });

  it("keeps a single persistent lockstep chevron icon on L1 and L2 tool rows and updates --disclosure-progress", () => {
    const { container } = render(
      <ToolActivity
        entries={[
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t1",
              name: "terminal",
              arguments: { command: "echo hello" },
              summary: JSON.stringify({ output: "hello\n", exit_code: 0 }),
            }),
          },
        ]}
      />,
    );

    const summaryBtn = screen.getByRole("button", { name: /运行了终端命令/ });
    const activityRoot = summaryBtn.closest<HTMLElement>("[data-status]")!;
    const l1ChevronBefore = summaryBtn.querySelector('[data-hermes-icon="ctrl-chevron-right"]');
    expect(l1ChevronBefore).not.toBeNull();
    expect(activityRoot.style.getPropertyValue("--disclosure-progress")).toBe("0");

    fireEvent.click(summaryBtn);
    expect(summaryBtn.getAttribute("data-open")).toBe("true");
    expect(activityRoot.style.getPropertyValue("--disclosure-progress")).toBe("1");
    // Same SVG node stays mounted for lockstep --disclosure-progress rotation
    expect(summaryBtn.querySelector('[data-hermes-icon="ctrl-chevron-right"]')).toBe(l1ChevronBefore);

    const cmdRow = screen.getByRole("button", { name: /运行命令/ });
    const toolItemRoot = cmdRow.closest<HTMLElement>("[data-status]")!;
    const l2ChevronBefore = cmdRow.querySelector('[data-hermes-icon="ctrl-chevron-right"]');
    expect(l2ChevronBefore).not.toBeNull();
    expect(toolItemRoot.style.getPropertyValue("--disclosure-progress")).toBe("0");

    fireEvent.click(cmdRow);
    expect(cmdRow.getAttribute("data-open")).toBe("true");
    expect(toolItemRoot.style.getPropertyValue("--disclosure-progress")).toBe("1");
    expect(cmdRow.querySelector('[data-hermes-icon="ctrl-chevron-right"]')).toBe(l2ChevronBefore);

    // With zero layout height in JSDOM, the detail body unmounts synchronously.
    fireEvent.click(cmdRow);
    expect(cmdRow.getAttribute("data-open")).toBe("false");
    expect(toolItemRoot.style.getPropertyValue("--disclosure-progress")).toBe("0");
    expect(container.querySelector("pre")).toBeNull();
  });

  it("marks expanded tool items with data-expanded and failed status for vertical rail styling", () => {
    render(
      <ToolActivity
        entries={[
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t-ok",
              name: "read_file",
              arguments: { path: "src/a.ts" },
              summary: JSON.stringify({ content: "ok" }),
            }),
          },
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t-fail",
              name: "terminal",
              status: "error",
              arguments: { command: "exit 1" },
              summary: JSON.stringify({ error: "boom", exit_code: 1 }),
            }),
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /运行了 2 个工具/ }));
    const okRow = screen.getByRole("button", { name: /^读取文件/ });
    const okItem = okRow.closest<HTMLElement>("[data-status]")!;
    expect(okItem.getAttribute("data-expanded")).toBeNull();

    fireEvent.click(okRow);
    expect(okItem.getAttribute("data-expanded")).toBe("true");

    const failRow = screen.getByRole("button", { name: /^运行命令/ });
    const failItem = failRow.closest<HTMLElement>("[data-status]")!;
    expect(failItem.getAttribute("data-status")).toBe("error");
    expect(failItem.getAttribute("data-expanded")).toBe("true");
  });
});

describe("SystemNoticeText smooth expand/collapse", () => {
  it("anchors the first line and expands the rest inside a smooth collapsible container", () => {
    const body = Array.from({ length: 12 }, (_, i) => `detail line ${i + 1} with extended diagnostic output`).join("\n");
    const notice = `后台进程通知: proc_dc6cb6ac1768 completed normally (exit code 0).\n${body}`;

    render(<SystemNoticeText text={notice} />);
    expect(screen.getByText("后台进程通知: proc_dc6cb6ac1768 completed normally (exit code 0).")).toBeTruthy();
    expect(screen.queryByText(/detail line 12/)).toBeNull();

    const toggle = screen.getByRole("button", { name: /展开全文/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/detail line 12/)).toBeTruthy();
  });
});

describe("tool-trace disclosure chevron optical alignment", () => {
  const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "tool-trace.module.css");

  it("scopes the macOS WebKit optical chevron nudge via @supports and keeps integer metadata line-height", () => {
    const css = fs.readFileSync(cssPath, "utf8");
    const chevronBlock = css.match(/\.chevron\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(chevronBlock).toContain("--chevron-optical-y: 0em;");
    expect(chevronBlock).toMatch(
      /transform:\s*translateY\(var\(--chevron-optical-y\)\)\s+rotate\(calc\(var\(--disclosure-progress,\s*0\)\s*\*\s*var\(--chevron-open-angle,\s*90deg\)\)\);/,
    );

    const macosSupportsBlock = css.match(
      /@supports\s*\(font:\s*-apple-system-body\)\s*\{[\s\S]*?:global\(\[data-hermes-host-os="macos"\]\)\s*\.chevron\s*\{[\s\S]*?--chevron-optical-y:\s*0\.06em;[\s\S]*?\}\s*\}/,
    );
    expect(macosSupportsBlock).not.toBeNull();

    const elapsedBlock = css.match(/\.elapsed\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(elapsedBlock).toContain("line-height: 18px;");

    const toolCountBlock = css.match(/\.toolCount\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(toolCountBlock).toContain("line-height: 18px;");
  });
});
