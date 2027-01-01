// @vitest-environment jsdom
import { useRef, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { stepFindIndex, type FindMatchItem } from "@/lib/chat-find";
import {
  __resetPreviewRailAutoOpenStateForTests,
  previewEditorDirtyAtom,
  previewRailDismissedSessionsAtom,
} from "@/stores/preview-rail";
import { PREVIEW_RAIL_WIDTH_STORAGE_KEY } from "../panel-resize";
import type { ChatMessage } from "../chat-types";
import { MessageTimeline } from "../message-timeline";
import { SubagentChatContext } from "../subagent-panel";
import { CliDelegationCard } from "../cli-delegation-card";
import { ToolActivity } from "../tool-trace";
import { clampRailWidth, PreviewRail, safeWideRailWidth } from "./preview-rail";

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY);
  __resetPreviewRailAutoOpenStateForTests();
  getDefaultStore().set(previewEditorDirtyAtom, false);
  delete window.__HERMES_RUNTIME__;
});

const messages: ChatMessage[] = [
  { id: "u1", role: "user", createdAt: 1, text: "帮我查一下 Hermes 认证配置" },
  {
    id: "a1",
    role: "assistant",
    createdAt: 2,
    status: "complete",
    text: "Hermes 使用 token 鉴权，hermes 网关会自动刷新。",
  },
];

function IntegratedFindHarness({
  initialTab = "find",
}: {
  initialTab?: "files" | "subagents" | "find";
}) {
  const [tab, setTab] = useState<"files" | "subagents" | "find" | null>(initialTab);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [matches, setMatches] = useState<FindMatchItem[]>([]);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ConfirmProvider>
          <MessageTimeline
            messages={messages}
            findExternal={{
              active: tab === "find",
              query,
              activeIndex,
              onMatchesChange: setMatches,
              onActiveIndexClamp: setActiveIndex,
            }}
          />
          {tab ? (
            <PreviewRail
              sessionId="sess-1"
              workspaceRoot=""
              active={tab}
              onSelect={(next) => setTab(next as "files" | "subagents" | "find")}
              onClose={() => setTab(null)}
              subagentTab={{
                gatewaySessionId: "gw-1",
                subagents: [
                  {
                    id: "sub-1",
                    parentId: null,
                    goal: "分析缓存失效原因",
                    status: "running",
                    startedAt: 1,
                    updatedAt: 2,
                    taskCount: 1,
                    taskIndex: 0,
                    filesRead: [],
                    filesWritten: [],
                    stream: [],
                  },
                ],
                cliDelegations: [],
                activeCount: 1,
                onClearFinished: vi.fn(),
              }}
              findTab={{
                query,
                activeIndex,
                matches,
                assistantName: "Hermes",
                onQueryChange: (next) => {
                  setQuery(next);
                  setActiveIndex(0);
                },
                onSelectMatch: setActiveIndex,
                onNext: () => setActiveIndex((i) => stepFindIndex(i, matches.length, "next")),
                onPrevious: () => setActiveIndex((i) => stepFindIndex(i, matches.length, "previous")),
                onEscape: () => setTab(null),
              }}
            />
          ) : null}
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("PreviewRail integrated 子 Agent & 查找 tabs", () => {
  it("embeds Find inside PreviewRail without rendering a floating timeline FindBar and syncs marks & result jumps", () => {
    const { container } = render(<IntegratedFindHarness initialTab="find" />);

    expect(screen.queryByTestId("chat-find-bar")).toBeNull();
    expect(screen.getByTestId("preview-rail-find-tab")).toBeTruthy();

    const input = screen.getByRole("textbox", { name: "查找当前对话内容" });
    fireEvent.change(input, { target: { value: "hermes" } });

    expect(screen.getByRole("status").textContent).toBe("第 1 / 共 3 处");
    const marks = container.querySelectorAll('mark[data-find-match="true"]');
    expect(marks).toHaveLength(3);
    expect(marks[0]?.getAttribute("data-find-active")).toBe("true");

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(3);
    fireEvent.click(options[2]!);
    expect(screen.getByRole("status").textContent).toBe("第 3 / 共 3 处");
    expect(marks[2]?.getAttribute("data-find-active")).toBe("true");

    // Switching to 子 Agent tab clears timeline highlights cleanly and renders active subagents + badge.
    const subagentTab = screen.getByRole("tab", { name: "子 Agent" });
    expect(subagentTab.querySelector('svg[data-hermes-icon="nav-agent"][aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByTestId("preview-rail-subagent-badge").textContent).toBe("1");
    fireEvent.click(subagentTab);

    expect(container.querySelectorAll('mark[data-find-match="true"]')).toHaveLength(0);
    expect(screen.getByTestId("preview-rail-subagents-tab")).toBeTruthy();
    expect(screen.getByText("分析缓存失效原因")).toBeTruthy();
  });

  it("H343: renders dirty dot and active subagent count badge alongside decorative icons without breaking tab queries", () => {
    getDefaultStore().set(previewEditorDirtyAtom, true);
    render(<IntegratedFindHarness initialTab="files" />);

    const filesTab = screen.getByRole("tab", { name: "文件 有未保存的修改" });
    expect(filesTab.querySelector('svg[data-hermes-icon="doc-folder"][aria-hidden="true"]')).not.toBeNull();
    expect(filesTab.querySelector('[aria-label="有未保存的修改"]')).not.toBeNull();

    const subagentTab = screen.getByRole("tab", { name: "子 Agent" });
    expect(subagentTab.querySelector('svg[data-hermes-icon="nav-agent"][aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByTestId("preview-rail-subagent-badge").textContent).toBe("1");
  });

  it("keeps 子 Agent and 查找 tabs enabled in remote mode while local-only tabs remain disabled", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
    };

    render(<IntegratedFindHarness initialTab="subagents" />);
    expect((screen.getByRole("tab", { name: "文件" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("tab", { name: "改动" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("tab", { name: "终端" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("tab", { name: "子 Agent" }) as HTMLButtonElement).disabled).toBe(false);
    const findTab = screen.getByRole("tab", { name: "查找" }) as HTMLButtonElement;
    expect(findTab.disabled).toBe(false);
    expect(findTab.getAttribute("data-icon-only")).toBe("true");
    // Redundant internal × close button removed (panel opens/closes via top-bar toggle).
    expect(screen.queryByRole("button", { name: "关闭预览面板" })).toBeNull();
  });

  it("opens Layer 3 drill-down (or falls back to 子 Agent tab) when clicking message-stream subagent entries", () => {
    const openSubagentPanel = vi.fn();
    const openSubagentDetail = vi.fn();
    const { rerender } = render(
      <SubagentChatContext.Provider value={{ openSubagentPanel }}>
        <ToolActivity
          entries={[
            {
              kind: "tool",
              tool: {
                tool_id: "delegate-1",
                name: "delegate_task",
                status: "running",
                startedAt: 1,
                arguments: { goal: "排查问题" },
              },
            },
          ]}
        />
        <CliDelegationCard
          entry={{
            id: "cli-1",
            agent: "codex",
            origin: "events",
            execution: "foreground",
            status: "running",
            promptExcerpt: "修复单测",
            startedAt: 1,
            outputTail: "",
            timeline: [],
          }}
        />
      </SubagentChatContext.Provider>,
    );

    // InlineDelegateCard renders directly in message stream (falls back to openSubagentPanel when openSubagentDetail is absent).
    fireEvent.click(screen.getByTestId("inline-delegate-row"));
    fireEvent.click(screen.getByRole("button", { name: "在子 Agent 面板查看" }));
    expect(openSubagentPanel).toHaveBeenCalledTimes(2);

    // When openSubagentDetail is wired and subagent_id is known, clicking the row opens Layer 3 drill-down instead of right sidebar.
    rerender(
      <SubagentChatContext.Provider value={{ openSubagentPanel, openSubagentDetail }}>
        <ToolActivity
          entries={[
            {
              kind: "tool",
              tool: {
                tool_id: "delegate-2",
                name: "delegate_task",
                status: "done",
                startedAt: 1,
                arguments: { goal: "排查问题" },
                summary: JSON.stringify({ subagent_id: "sa-live-1", status: "completed", summary: "ok" }),
              },
            },
          ]}
        />
      </SubagentChatContext.Provider>,
    );
    fireEvent.click(screen.getByTestId("inline-delegate-row"));
    expect(openSubagentDetail).toHaveBeenCalledWith("sa-live-1", expect.objectContaining({ id: "sa-live-1" }));
    expect(openSubagentPanel).toHaveBeenCalledTimes(2);
  });

  it("disables panel width transition via data-resizing while dragging the resize handle", () => {
    render(<IntegratedFindHarness initialTab="subagents" />);
    const panel = screen.getByRole("complementary", { name: "预览面板" });
    const handle = screen.getByRole("separator", { name: "调整预览面板宽度" });

    expect(handle.children).toHaveLength(0);
    expect(panel.getAttribute("data-resizing")).toBeNull();
    expect(handle.getAttribute("data-resizing")).toBeNull();
    fireEvent.pointerDown(handle, { clientX: 600 });
    expect(panel.getAttribute("data-resizing")).toBe("true");
    expect(handle.getAttribute("data-resizing")).toBe("true");
    fireEvent.pointerUp(window);
    expect(panel.getAttribute("data-resizing")).toBeNull();
    expect(handle.getAttribute("data-resizing")).toBeNull();
  });

  it("H282b: switches PreviewRail to 460px overlay below 721px, preserves >=360px chat floor in split, preserves dragged width across breakpoint, and blocks Esc on overlays", () => {
    // Below 721px (e.g. 1120x760 with wide sidebar -> hostWidth=708): Overlay 460px (no 260px chat squeeze!)
    expect(clampRailWidth(480, 708)).toBe(460);
    expect(safeWideRailWidth(708)).toBe(460);

    // 1120x760 with default 392px sidebar (hostWidth=728 >= 721): Split cap = 728 - 360 = 368
    expect(clampRailWidth(480, 728)).toBe(368);
    expect(safeWideRailWidth(728)).toBe(368);

    // 1280x800 with default 392px sidebar (hostWidth=888 >= 721): Split cap = 888 - 360 = 528
    expect(clampRailWidth(480, 888)).toBe(480);
    expect(clampRailWidth(560, 888)).toBe(528);
    expect(safeWideRailWidth(888)).toBe(528);

    // 1440x900 with default 392px sidebar (hostWidth=1048): cap = 1048 - 360 = 688 (chat >= 360px)
    expect(clampRailWidth(480, 1048)).toBe(480);
    expect(clampRailWidth(920, 1048)).toBe(688);
    expect(safeWideRailWidth(1048)).toBe(688);
    expect(clampRailWidth(480, 0)).toBe(480);

    const qcNarrow = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function ResponsiveHarness({
      initialHostWidth,
      initialPanel = "subagents",
    }: {
      initialHostWidth: number;
      initialPanel?: "subagents" | "artifacts";
    }) {
      const [open, setOpen] = useState(false);
      const hostWRef = useRef(initialHostWidth);
      const setHostWidthNow = (next: number) => {
        hostWRef.current = next;
        window.dispatchEvent(new Event("resize"));
      };
      return (
        <QueryClientProvider client={qcNarrow}>
          <MemoryRouter>
            <ConfirmProvider>
              <div
                data-testid="rail-host"
                ref={(node) => {
                  if (node) {
                    Object.defineProperty(node, "clientWidth", {
                      configurable: true,
                      get: () => hostWRef.current,
                    });
                  }
                }}
              >
                <button type="button" data-testid="open-rail-btn" onClick={() => setOpen(true)}>
                  open
                </button>
                <button
                  type="button"
                  data-testid="resize-host-overlay"
                  onClick={() => setHostWidthNow(680)}
                >
                  narrow
                </button>
                <button
                  type="button"
                  data-testid="resize-host-wide"
                  onClick={() => setHostWidthNow(1048)}
                >
                  wide
                </button>
                <PreviewRail
                  sessionId="sess-narrow"
                  workspaceRoot=""
                  open={open}
                  active={open ? initialPanel : null}
                  onSelect={vi.fn()}
                  onClose={() => setOpen(false)}
                  subagentTab={{
                    gatewaySessionId: "gw-1",
                    subagents: [],
                    cliDelegations: [],
                    activeCount: 0,
                  }}
                />
              </div>
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }

    const dispatchPointer = (target: Element | Window, type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
      fireEvent(target, event);
    };

    // 1. Narrow host (< 721px, e.g. 708px): opens directly as 460px non-modal Overlay (flexBasis 0px, no resize handle, no wide toggle)
    const overlayRender = render(<ResponsiveHarness initialHostWidth={708} />);
    fireEvent.click(screen.getByTestId("open-rail-btn"));
    const overlayShell = screen.getByTestId("preview-rail-shell");
    expect(overlayShell.getAttribute("data-overlay")).toBe("true");
    expect(overlayShell.style.width).toBe("460px");
    expect(overlayShell.style.flexBasis).toBe("0px");
    expect(screen.queryByRole("separator", { name: "调整预览面板宽度" })).toBeNull();
    expect(screen.queryByTestId("preview-rail-wide-toggle")).toBeNull();
    overlayRender.unmount();

    // 2. 1120x760 default sidebar (hostWidth=728 >= 721): Split mode, normal tab=360px, drag down to 320px floor works
    const split1120Render = render(<ResponsiveHarness initialHostWidth={728} />);
    fireEvent.click(screen.getByTestId("open-rail-btn"));
    const split1120Shell = screen.getByTestId("preview-rail-shell");
    expect(split1120Shell.getAttribute("data-overlay")).toBeNull();
    expect(split1120Shell.style.width).toBe("360px");

    const split1120Handle = screen.getByRole("separator", { name: "调整预览面板宽度" });
    dispatchPointer(split1120Handle, "pointerdown", 500);
    dispatchPointer(window, "pointermove", 548);
    dispatchPointer(window, "pointerup", 548);
    expect(split1120Shell.style.width).toBe("320px");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("320");
    split1120Render.unmount();

    // Clear persisted width before testing 1440x900 dynamic defaults + lossless Overlay roundtrip
    window.localStorage.removeItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY);

    // 3. 1440x900 (hostWidth=1048): normal default = floor(1048*0.38) = 398px; drag wider to 560px -> narrow to 680px Overlay (460px, localStorage STILL 560!) -> widen back to 1048px -> restores 560px!
    const desktopRender = render(<ResponsiveHarness initialHostWidth={1048} />);
    fireEvent.click(screen.getByTestId("open-rail-btn"));
    const desktopShell = screen.getByTestId("preview-rail-shell");
    expect(desktopShell.getAttribute("data-overlay")).toBeNull();
    expect(desktopShell.style.width).toBe("398px");

    const desktopHandle = screen.getByRole("separator", { name: "调整预览面板宽度" });
    dispatchPointer(desktopHandle, "pointerdown", 600);
    dispatchPointer(window, "pointermove", 438);
    dispatchPointer(window, "pointerup", 438);
    expect(desktopShell.style.width).toBe("560px");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("560");

    // Cross below 721px -> instant snap Overlay 460px; localStorage must NOT be overwritten
    fireEvent.click(screen.getByTestId("resize-host-overlay"));
    expect(desktopShell.getAttribute("data-overlay")).toBe("true");
    expect(desktopShell.getAttribute("data-snap")).toBe("true");
    expect(desktopShell.style.width).toBe("460px");
    expect(desktopShell.style.flexBasis).toBe("0px");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("560");

    // Widen back to 1048px -> restores Split + original dragged 560px!
    fireEvent.click(screen.getByTestId("resize-host-wide"));
    expect(desktopShell.getAttribute("data-overlay")).toBeNull();
    expect(desktopShell.style.width).toBe("560px");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("560");

    // Wide toggle at 1048px reaches 688px (protecting 360px chat column)
    fireEvent.click(screen.getByTestId("preview-rail-wide-toggle"));
    expect(desktopShell.style.width).toBe("688px");
    desktopRender.unmount();

    // 4. Artifacts tab default at 1440x900 (hostWidth=1048) uses 48% ratio -> 503px
    window.localStorage.removeItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY);
    const artifactsRender = render(<ResponsiveHarness initialHostWidth={1048} initialPanel="artifacts" />);
    fireEvent.click(screen.getByTestId("open-rail-btn"));
    expect(screen.getByTestId("preview-rail-shell").style.width).toBe("503px");
    artifactsRender.unmount();

    // Escape close & overlay blocking checks
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <input aria-label="外层输入框" />
            <PreviewRail
              sessionId="sess-esc"
              workspaceRoot=""
              open
              active="subagents"
              onSelect={vi.fn()}
              onClose={onClose}
              subagentTab={{
                gatewaySessionId: "gw-1",
                subagents: [],
                cliDelegations: [],
                activeCount: 0,
              }}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // 1. IME composition Escape must NOT close rail
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true }),
    );
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true }),
    );
    expect(onClose).not.toHaveBeenCalled();

    // 2. Editable input focus must NOT close rail
    const input = screen.getByLabelText("外层输入框");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    input.blur();

    // 3. Open modal dialog, aria-modal, open <dialog>, or [role="menu"] must claim Escape first
    for (const makeOverlay of [
      () => {
        const el = document.createElement("div");
        el.setAttribute("role", "dialog");
        return el;
      },
      () => {
        const el = document.createElement("div");
        el.setAttribute("role", "menu");
        return el;
      },
      () => {
        const el = document.createElement("div");
        el.setAttribute("aria-modal", "true");
        return el;
      },
      () => {
        const el = document.createElement("dialog");
        el.setAttribute("open", "");
        return el;
      },
    ]) {
      const overlay = makeOverlay();
      document.body.appendChild(overlay);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      overlay.remove();
    }

    // 4. Always-mounted [role="listbox"] (e.g. FindTab results) must NOT block Escape
    const listbox = document.createElement("div");
    listbox.setAttribute("role", "listbox");
    document.body.appendChild(listbox);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    listbox.remove();
  });

  it("H284b: enables 改动 (review) as the 6th pure-text compact tab alongside 终端 and renders ReviewTab", () => {
    const listMock = vi.fn().mockResolvedValue({
      files: [],
      base: null,
      isRepo: true,
      sensitiveFiles: [],
    });
    const shipInfoMock = vi.fn().mockResolvedValue({
      ghReady: false,
      pr: null,
      branch: "main",
      aheadCount: 0,
      lastCommitSummary: null,
      ciChecks: null,
    });
    const prevDesktop = window.hermesDesktop;
    window.hermesDesktop = {
      ...(prevDesktop ?? {}),
      windowType: "tauri",
      request: vi.fn(),
      git: {
        review: {
          list: listMock,
          diff: vi.fn().mockResolvedValue(""),
          stage: vi.fn(),
          unstage: vi.fn(),
          revert: vi.fn(),
          revParse: vi.fn().mockResolvedValue("abc123"),
          commit: vi.fn(),
          commitContext: vi.fn(),
          push: vi.fn(),
          shipInfo: shipInfoMock,
          createPr: vi.fn(),
        },
        worktree: { list: vi.fn(), add: vi.fn(), remove: vi.fn() },
        branch: { list: vi.fn(), switch: vi.fn() },
        repoStatus: vi.fn(),
      },
    } as unknown as typeof window.hermesDesktop;

    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-review-enabled"
                workspaceRoot="/tmp/demo-repo"
                open
                active="review"
                onSelect={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const tabs = screen.getAllByRole("tab", {
        name: /^(文件|改动|轨迹|产物|终端|子 Agent|查找)$/,
      });
      expect(tabs.map((el) => el.getAttribute("aria-label") || el.textContent)).toEqual([
        "文件",
        "改动",
        "轨迹",
        "产物",
        "终端",
        "子 Agent",
        "查找",
      ]);
      // Every visible tab renders a decorative @hermes/icons SVG while preserving exact accessible names.
      const expectedIcons = [
        ["文件", "doc-folder"],
        ["改动", "ai-git-review"],
        ["轨迹", "sys-activity"],
        ["产物", "nav-artifacts"],
        ["终端", "ai-terminal"],
        ["子 Agent", "nav-agent"],
        ["查找", "chat-search"],
      ] as const;
      for (const [index, [name, iconId]] of expectedIcons.entries()) {
        const tab = tabs[index]!;
        const icon = tab.querySelector("svg[aria-hidden=\"true\"]");
        expect(icon).not.toBeNull();
        expect(icon?.getAttribute("data-hermes-icon")).toBe(iconId);
        expect(tab.getAttribute("aria-label") || tab.textContent).toBe(name);
      }
      expect(screen.getByRole("tab", { name: "改动" }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByTestId("preview-rail-review-tab")).toBeTruthy();

      // Restored "terminal" active value selects the 终端 tab cleanly
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-review-enabled"
                workspaceRoot="/tmp/demo-repo"
                open
                active="terminal"
                onSelect={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(screen.getByRole("tab", { name: "终端" }).getAttribute("aria-selected")).toBe("true");
    } finally {
      if (prevDesktop === undefined) delete window.hermesDesktop;
      else window.hermesDesktop = prevDesktop;
    }
  });

  it("marks session as manually dismissed when user collapses PreviewRail so auto-open stops stealing focus", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <PreviewRail
              sessionId="sess-manual-close"
              workspaceRoot=""
              open
              active="artifacts"
              onSelect={vi.fn()}
              onClose={vi.fn()}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(getDefaultStore().get(previewRailDismissedSessionsAtom)["sess-manual-close"]).toBeFalsy();

    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <PreviewRail
              sessionId="sess-manual-close"
              workspaceRoot=""
              open={false}
              active={null}
              onSelect={vi.fn()}
              onClose={vi.fn()}
            />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(getDefaultStore().get(previewRailDismissedSessionsAtom)["sess-manual-close"]).toBe(true);
  });

  it("H282b Monoid overlay: renders top-right 「收起侧栏」 close button in Overlay mode and aligns Esc priority with z-order (Overlay 28 > Drilldown 25 > Split 10)", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onClose = vi.fn();
    let hostW = 568;

    const renderWithHost = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <div
              ref={(node) => {
                if (node) {
                  Object.defineProperty(node, "clientWidth", {
                    configurable: true,
                    get: () => hostW,
                  });
                }
              }}
            >
              <PreviewRail
                sessionId="sess-monoid-overlay"
                workspaceRoot=""
                open
                active="artifacts"
                onSelect={vi.fn()}
                onClose={onClose}
              />
            </div>
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );

    const { rerender } = render(renderWithHost());
    const closeBtn = screen.getByTestId("preview-rail-overlay-close");
    expect(closeBtn.getAttribute("aria-label")).toBe("收起侧栏");
    expect(closeBtn.getAttribute("title")).toBe("收起侧栏 (Esc)");
    expect(screen.queryByTestId("preview-rail-wide-toggle")).toBeNull();

    // Clicking the built-in top-right 「收起侧栏」 button dismisses the overlay
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Overlay Esc (priority 28) beats SubagentDrilldown Esc (priority 25) because overlay z=32 > drilldown z=27
    onClose.mockClear();
    const drilldownEsc = vi.fn();
    const unregisterDrilldown = registerEscapeHandler({
      id: "test.drilldown-esc",
      priority: 25,
      handler: (event) => {
        event.preventDefault();
        drilldownEsc();
        return true;
      },
    });
    try {
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(drilldownEsc).not.toHaveBeenCalled();

      // In Split mode (>= 721px), built-in overlay close button disappears and Drilldown Esc (25) beats Split Esc (10)
      hostW = 920;
      onClose.mockClear();
      fireEvent(window, new Event("resize"));
      rerender(renderWithHost());
      expect(screen.queryByTestId("preview-rail-overlay-close")).toBeNull();
      expect(screen.getByTestId("preview-rail-wide-toggle")).toBeTruthy();

      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(drilldownEsc).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      unregisterDrilldown();
    }
  });

  it("RC1-P1-03: keeps panel width and data-compact invariant (0px delta) when switching across all 6 text tabs while open", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const allTabs = ["files", "review", "logs", "artifacts", "terminal", "subagents", "find"] as const;

    function TabSwitchHarness({
      hostWidth,
      initialTab,
    }: {
      hostWidth: number;
      initialTab: (typeof allTabs)[number];
    }) {
      const [active, setActive] = useState<(typeof allTabs)[number]>(initialTab);
      return (
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <div
                ref={(node) => {
                  if (node) {
                    Object.defineProperty(node, "clientWidth", {
                      configurable: true,
                      get: () => hostWidth,
                    });
                  }
                }}
              >
                <PreviewRail
                  sessionId="sess-stable-width"
                  workspaceRoot=""
                  open
                  active={active}
                  onSelect={(next) => setActive(next as (typeof allTabs)[number])}
                  onClose={vi.fn()}
                  subagentTab={{
                    gatewaySessionId: "gw-1",
                    subagents: [],
                    cliDelegations: [],
                    activeCount: 0,
                  }}
                />
              </div>
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }

    // 1440x900 (hostWidth=1048): opened on "files" -> 398px (data-compact="true")
    const r1440 = render(<TabSwitchHarness hostWidth={1048} initialTab="files" />);
    const shell = screen.getByTestId("preview-rail-shell");
    const aside = screen.getByRole("complementary", { name: "预览面板" });
    expect(shell.style.width).toBe("398px");
    expect(aside.getAttribute("data-compact")).toBe("true");

    for (const label of ["改动", "轨迹", "产物", "终端", "子 Agent", "查找", "产物", "文件"]) {
      fireEvent.click(screen.getByRole("tab", { name: label }));
      expect(shell.style.width).toBe("398px");
      expect(aside.style.width).toBe("398px");
      expect(aside.getAttribute("data-compact")).toBe("true");
    }
    r1440.unmount();

    // 1440x900 opened directly on "artifacts" -> 503px (data-compact=null), stays 503px across all tabs
    const rArtifacts = render(<TabSwitchHarness hostWidth={1048} initialTab="artifacts" />);
    const artShell = screen.getByTestId("preview-rail-shell");
    const artAside = screen.getByRole("complementary", { name: "预览面板" });
    expect(artShell.style.width).toBe("503px");
    expect(artAside.getAttribute("data-compact")).toBeNull();

    for (const label of ["文件", "改动", "轨迹", "终端", "子 Agent", "产物"]) {
      fireEvent.click(screen.getByRole("tab", { name: label }));
      expect(artShell.style.width).toBe("503px");
      expect(artAside.style.width).toBe("503px");
      expect(artAside.getAttribute("data-compact")).toBeNull();
    }
    rArtifacts.unmount();
  });

  it("RC1-P2-03: renders ⌘F on macOS and Ctrl+F on Windows for the Find tab tooltip", () => {
    const platformDesc = Object.getOwnPropertyDescriptor(navigator, "platform");
    const uaDesc = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const setHost = (platform: string, userAgent: string) => {
      Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
    };

    try {
      setHost("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macView = render(<IntegratedFindHarness initialTab="files" />);
      expect(screen.getByRole("tab", { name: "查找" }).getAttribute("title")).toBe("查找当前会话（⌘F）");
      macView.unmount();

      setHost("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      const winView = render(<IntegratedFindHarness initialTab="files" />);
      const winTitle = screen.getByRole("tab", { name: "查找" }).getAttribute("title") ?? "";
      expect(winTitle).toBe("查找当前会话（Ctrl+F）");
      expect(winTitle).not.toContain("⌘");
      winView.unmount();
    } finally {
      if (platformDesc) Object.defineProperty(navigator, "platform", platformDesc);
      if (uaDesc) Object.defineProperty(navigator, "userAgent", uaDesc);
    }
  });
});
