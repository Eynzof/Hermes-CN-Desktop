// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, getDefaultStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { stepFindIndex, type FindMatchItem } from "@/lib/chat-find";
import {
  __resetPreviewRailAutoOpenStateForTests,
  previewRailDismissedSessionsAtom,
} from "@/stores/preview-rail";
import { sidebarCollapsedAtom } from "@/stores/sidebar-collapse";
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
    expect(screen.getByTestId("preview-rail-subagent-badge").textContent).toBe("1");
    fireEvent.click(subagentTab);

    expect(container.querySelectorAll('mark[data-find-match="true"]')).toHaveLength(0);
    expect(screen.getByTestId("preview-rail-subagents-tab")).toBeTruthy();
    expect(screen.getByText("分析缓存失效原因")).toBeTruthy();
  });

  it("keeps 子 Agent and 查找 tabs enabled in remote mode while local-only tabs remain disabled", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
    };

    render(<IntegratedFindHarness initialTab="subagents" />);
    expect((screen.getByRole("tab", { name: "文件" }) as HTMLButtonElement).disabled).toBe(true);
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

  it("UI-01 & P0-1: clamps default open width on 1120px, preserves 1280px drag/wide headroom, avoids narrow drag dead-zone & frame-0 jump, and blocks Esc on overlays", () => {
    // 1120x760 (hostWidth=708): default open keeps chat >= 360px (rail=348); expanded allows up to 448px
    expect(clampRailWidth(480, 708, "default")).toBe(348);
    expect(clampRailWidth(480, 708, "expanded")).toBe(448);
    expect(safeWideRailWidth(708)).toBe(448);

    // 1280x800 (hostWidth=868): default open=480, drag +80px reaches 560 (>530), wide reaches 608 (>560)
    expect(clampRailWidth(480, 868, "default")).toBe(480);
    expect(clampRailWidth(560, 868, "expanded")).toBe(560);
    expect(safeWideRailWidth(868)).toBe(608);

    // 1440x900 (hostWidth=1028): default=480, wide=668 (chat >= 360px)
    expect(clampRailWidth(480, 1028, "default")).toBe(480);
    expect(clampRailWidth(920, 1028, "expanded")).toBe(668);
    expect(safeWideRailWidth(1028)).toBe(668);
    expect(clampRailWidth(480, 0)).toBe(480);

    // Verify continuous hostWidth observation while closed (no frame-0 jump) + narrow drag without dead zone
    const qcNarrow = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function NarrowHarness({ parentWidth }: { parentWidth: number }) {
      const [open, setOpen] = useState(false);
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
                      value: parentWidth,
                    });
                  }
                }}
              >
                <button type="button" data-testid="open-rail-btn" onClick={() => setOpen(true)}>
                  open
                </button>
                <PreviewRail
                  sessionId="sess-narrow"
                  workspaceRoot=""
                  open={open}
                  active={open ? "subagents" : null}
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

    // 1120x760 hostWidth=708: opening from closed starts directly at 348px (no 480px jump) and drags narrower down to 320px floor
    const narrowRender = render(<NarrowHarness parentWidth={708} />);
    fireEvent.click(screen.getByTestId("open-rail-btn"));
    const narrowShell = screen.getByTestId("preview-rail-shell");
    expect(narrowShell.style.width).toBe("348px");

    const narrowHandle = screen.getByRole("separator", { name: "调整预览面板宽度" });
    dispatchPointer(narrowHandle, "pointerdown", 500);
    dispatchPointer(window, "pointermove", 548);
    dispatchPointer(window, "pointerup", 548);
    expect(narrowShell.style.width).toBe("320px");
    expect(window.localStorage.getItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY)).toBe("320");
    narrowRender.unmount();

    // Clear persisted width before testing default 1280x800 laptop baseline
    window.localStorage.removeItem(PREVIEW_RAIL_WIDTH_STORAGE_KEY);

    // 1280x800 hostWidth=868: default=480px, drag left 80px -> 560px (>530), wide toggle -> 608px (>560)
    const laptopRender = render(<NarrowHarness parentWidth={868} />);
    fireEvent.click(screen.getByTestId("open-rail-btn"));
    const laptopShell = screen.getByTestId("preview-rail-shell");
    expect(laptopShell.style.width).toBe("480px");

    const laptopHandle = screen.getByRole("separator", { name: "调整预览面板宽度" });
    dispatchPointer(laptopHandle, "pointerdown", 600);
    dispatchPointer(window, "pointermove", 520);
    dispatchPointer(window, "pointerup", 520);
    expect(laptopShell.style.width).toBe("560px");

    fireEvent.click(screen.getByTestId("preview-rail-wide-toggle"));
    expect(laptopShell.style.width).toBe("608px");
    laptopRender.unmount();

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

  it("hides 改动 (review) and 终端 (terminal) tabs and falls back legacy active values to 文件 without triggering Git queries (H268)", () => {
    const gitStatus = vi.fn();
    const prevDesktop = window.hermesDesktop;
    window.hermesDesktop = {
      ...(prevDesktop ?? {}),
      gitStatus,
    } as typeof window.hermesDesktop;

    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { rerender } = render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-legacy-review"
                workspaceRoot="/tmp/demo-repo"
                open
                active="review"
                onSelect={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const tabs = screen.getAllByRole("tab");
      expect(tabs.map((el) => el.getAttribute("aria-label") || el.textContent)).toEqual([
        "文件",
        "轨迹",
        "产物",
        "子 Agent",
        "查找",
      ]);
      expect(screen.queryByRole("tab", { name: "改动" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "终端" })).toBeNull();
      expect(screen.getByRole("tab", { name: "文件" }).getAttribute("aria-selected")).toBe("true");
      expect(gitStatus).not.toHaveBeenCalled();

      // Legacy "terminal" active value also smoothly falls back to 文件 without mounting TerminalTab
      rerender(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <PreviewRail
                sessionId="sess-legacy-review"
                workspaceRoot="/tmp/demo-repo"
                open
                active="terminal"
                onSelect={vi.fn()}
              />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(screen.getByRole("tab", { name: "文件" }).getAttribute("aria-selected")).toBe("true");
      expect(screen.queryByText("正在加载终端…")).toBeNull();
      expect(gitStatus).not.toHaveBeenCalled();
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

  it("H281b: auto-collapses left sidebar when PreviewRail opens at <= 1040px viewport and restores cleanly without fighting manual overrides or wide viewports", () => {
    const prevInnerWidth = window.innerWidth;
    const setViewportWidth = (width: number) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
      window.dispatchEvent(new Event("resize"));
    };

    try {
      const store = createStore();
      store.set(sidebarCollapsedAtom, false);
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      // 1. Wide viewport (1280px): opening PreviewRail must NOT collapse sidebar.
      setViewportWidth(1280);
      const { rerender, unmount } = render(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter>
              <ConfirmProvider>
                <PreviewRail
                  sessionId="sess-auto-collapse"
                  workspaceRoot=""
                  open
                  active="files"
                  onSelect={vi.fn()}
                  onClose={vi.fn()}
                />
              </ConfirmProvider>
            </MemoryRouter>
          </QueryClientProvider>
        </Provider>,
      );
      expect(store.get(sidebarCollapsedAtom)).toBe(false);

      // 2. Resizing down to 960px while open auto-collapses sidebar so chat column stays >= 360px.
      act(() => {
        setViewportWidth(960);
      });
      expect(store.get(sidebarCollapsedAtom)).toBe(true);

      // 3. Closing PreviewRail restores the auto-collapsed sidebar.
      rerender(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter>
              <ConfirmProvider>
                <PreviewRail
                  sessionId="sess-auto-collapse"
                  workspaceRoot=""
                  open={false}
                  active={null}
                  onSelect={vi.fn()}
                  onClose={vi.fn()}
                />
              </ConfirmProvider>
            </MemoryRouter>
          </QueryClientProvider>
        </Provider>,
      );
      expect(store.get(sidebarCollapsedAtom)).toBe(false);

      // 4. Re-opening at 960px auto-collapses again, and manual sidebar re-expand is respected (not fought).
      rerender(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter>
              <ConfirmProvider>
                <PreviewRail
                  sessionId="sess-auto-collapse"
                  workspaceRoot=""
                  open
                  active="files"
                  onSelect={vi.fn()}
                  onClose={vi.fn()}
                />
              </ConfirmProvider>
            </MemoryRouter>
          </QueryClientProvider>
        </Provider>,
      );
      expect(store.get(sidebarCollapsedAtom)).toBe(true);

      act(() => {
        store.set(sidebarCollapsedAtom, false);
      });
      expect(store.get(sidebarCollapsedAtom)).toBe(false);

      // 5. If sidebar was already manually collapsed before opening at 960px, closing PreviewRail must NOT reopen it.
      unmount();
      store.set(sidebarCollapsedAtom, true);
      const manualRender = render(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter>
              <ConfirmProvider>
                <PreviewRail
                  sessionId="sess-manual-collapsed"
                  workspaceRoot=""
                  open
                  active="files"
                  onSelect={vi.fn()}
                  onClose={vi.fn()}
                />
              </ConfirmProvider>
            </MemoryRouter>
          </QueryClientProvider>
        </Provider>,
      );
      expect(store.get(sidebarCollapsedAtom)).toBe(true);
      manualRender.rerender(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter>
              <ConfirmProvider>
                <PreviewRail
                  sessionId="sess-manual-collapsed"
                  workspaceRoot=""
                  open={false}
                  active={null}
                  onSelect={vi.fn()}
                  onClose={vi.fn()}
                />
              </ConfirmProvider>
            </MemoryRouter>
          </QueryClientProvider>
        </Provider>,
      );
      expect(store.get(sidebarCollapsedAtom)).toBe(true);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: prevInnerWidth,
      });
    }
  });
});
