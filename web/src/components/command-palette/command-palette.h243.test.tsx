// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchResult, SessionSummary } from "@hermes/protocol";
import { readRecentPaletteQueries } from "@/lib/command-palette-fts";
import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { activeSessionIdAtom, commandPaletteOpenAtom } from "@/stores/ui";

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

const state = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
  ftsResults: [] as SearchResult[],
  ftsFetching: false,
  ftsLastQuery: "",
  restartGateway: vi.fn(),
  restartLocked: false,
  isAttached: false,
  hostOs: "macos" as "macos" | "windows" | "linux",
  demoActive: false,
  demoEntering: false,
  enterDemoMode: vi.fn(async (_options?: unknown) => undefined),
  exitDemoMode: vi.fn(async (_options?: unknown) => undefined),
}));

vi.mock("@/demo/flag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/demo/flag")>();
  return {
    ...actual,
    isDemoMode: () => state.demoActive,
    useDemoModeSnapshot: () => ({
      active: state.demoActive,
      entering: state.demoEntering,
      exitingTargetPath: null,
      resetEpoch: 0,
      entryContext: null,
      tourOpen: true,
      activeProfile: "default",
      notice: null,
    }),
    enterDemoMode: (options?: unknown) => state.enterDemoMode(options),
    exitDemoMode: (options?: unknown) => state.exitDemoMode(options),
  };
});

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: { sessions: state.sessions, total: state.sessions.length, limit: 200, offset: 0 },
    isFetching: false,
    complete: true,
  }),
  useSessions: () => ({
    data: { sessions: [], total: 0, limit: 200, offset: 0 },
    isFetching: false,
  }),
  useSessionSearch: (q: string) => {
    state.ftsLastQuery = q;
    return {
      data: q.trim().length >= 2 ? { results: state.ftsResults } : undefined,
      isFetching: state.ftsFetching,
    };
  },
}));
vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({ data: [], isFetching: false }),
}));
vi.mock("@/hooks/use-artifacts", () => ({
  useArtifactCapabilities: () => ({ artifactsSupported: false }),
  useArtifactsList: () => ({ data: undefined }),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));
vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({
    resolve: (slug: string) => ({
      slug,
      label: slug === "work" ? "工作档案" : slug,
      emoji: "",
    }),
  }),
}));
vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => ({
    phase: "idle",
    message: null,
    busy: false,
    locked: state.restartLocked,
    restart: state.restartGateway,
    reset: vi.fn(),
  }),
}));
vi.mock("@/lib/host-os", async (original) => ({
  ...await original<typeof import("@/lib/host-os")>(),
  detectHostOS: () => state.hostOs,
}));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      isAttached: () => state.isAttached,
    },
  };
});

import { CommandPalette } from "./command-palette";

function LocationProbe() {
  const loc = useLocation();
  return <output data-testid="palette-location">{`${loc.pathname}${loc.search}`}</output>;
}

const store = getDefaultStore();

function renderPalette(initialPath = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <LocationProbe />
        <CommandPalette />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("CommandPalette H243 overhaul + Monoid 0.3 FTS5", () => {
  beforeEach(() => {
    localStorage.clear();
    state.sessions = [];
    state.ftsResults = [];
    state.ftsFetching = false;
    state.ftsLastQuery = "";
    state.restartGateway.mockReset();
    state.restartLocked = false;
    state.isAttached = false;
    state.hostOs = "macos";
    state.demoActive = false;
    state.demoEntering = false;
    state.enterDemoMode.mockClear();
    state.exitDemoMode.mockClear();
    store.set(commandPaletteOpenAtom, true);
    store.set(activeSessionIdAtom, null);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    store.set(commandPaletteOpenAtom, false);
    store.set(activeSessionIdAtom, null);
  });

  it("shows 0 个结果 in footer when search has zero matches instead of unfiltered items.length", () => {
    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "zzzzzz-no-match-99999" } });

    expect(screen.getByText("没有找到匹配的结果")).toBeTruthy();
    expect(screen.getByTestId("command-palette-count").textContent).toBe("0 个结果");
  });

  it("matches 手机 to /mobile-access and 插件 to /plugins with clean subtitles (no bare route prefixes)", () => {
    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);

    fireEvent.change(input, { target: { value: "手机" } });
    const mobileItem = screen.getByText("手机 App 与移动访问");
    expect(mobileItem).toBeTruthy();
    expect(document.body.textContent).not.toContain("/mobile-access ·");
    fireEvent.click(mobileItem);
    expect(screen.getByTestId("palette-location").textContent).toBe("/mobile-access");

    act(() => {
      store.set(commandPaletteOpenAtom, true);
    });
    const input2 = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input2, { target: { value: "插件" } });
    const pluginItem = screen.getByText("插件管理");
    expect(pluginItem).toBeTruthy();
    fireEvent.click(pluginItem);
    expect(screen.getByTestId("palette-location").textContent).toBe("/plugins");
  });

  it("executes 重启网关 action command without closing out an in-flight restart hook", () => {
    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "重启网关" } });

    const restartItem = screen.getByText("重启网关");
    expect(restartItem).toBeTruthy();
    fireEvent.click(restartItem);

    expect(state.restartGateway).toHaveBeenCalledTimes(1);
    expect(store.get(commandPaletteOpenAtom)).toBe(false);
  });

  it.each([
    ["macos", "快捷键", "⌘/"], ["windows", "shortcut", "Ctrl+/"],
  ] as const)("opens keyboard help from a searchable command with a %s badge", (os, query, hint) => {
    state.hostOs = os;
    renderPalette();
    fireEvent.change(screen.getByPlaceholderText(/搜索/), { target: { value: query } });
    const item = screen.getByText("打开快捷键速查表").closest("[cmdk-item]")!;
    expect(item.querySelector("kbd")?.textContent).toBe(hint);
    if (os === "windows") expect(document.body.textContent).not.toMatch(/[⌘⌥⌃⇧]/);
    fireEvent.click(item);
    expect(store.get(commandPaletteOpenAtom)).toBe(false);
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(true);
    store.set(shortcutCheatsheetOpenAtom, false);
  });

  it("adapts footer shortcut hint to host OS (⌘K on macOS, Ctrl+K on Windows)", () => {
    state.hostOs = "windows";
    renderPalette();
    const footer = screen.getByTestId("command-palette-footer").textContent ?? "";
    expect(footer).toContain("Ctrl+K");
    expect(footer).not.toContain("⌘K");
  });

  it("debounces FTS5 useSessionSearch, collapses same-session hits with +N count, highlights <mark>, and navigates with ?find=", async () => {
    vi.useFakeTimers();
    state.sessions = [
      {
        id: "s-local",
        title: "生产排障记录",
        source: "web",
        model: "claude-opus",
        started_at: 100,
        ended_at: null,
        last_active: 300,
        message_count: 10,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        profile: "default",
      },
    ];
    state.ftsResults = [
      {
        session_id: "s-archived-hit",
        snippet: "排查 ... <mark>postgres</mark> 连接池超时问题 ...",
        role: "assistant",
        source: "web",
        model: "gpt-6.3-astra",
        session_started: 200,
        archived: false,
      },
      {
        session_id: "s-archived-hit",
        snippet: "第二次出现 <mark>postgres</mark> 锁等待",
        role: "user",
        source: "web",
        model: "gpt-6.3-astra",
        session_started: 200,
        archived: false,
      },
    ];

    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "postgres" } });

    // Not queried immediately before debounce expires
    expect(state.ftsLastQuery).toBe("");

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(state.ftsLastQuery).toBe("postgres");

    const ftsHit = screen.getByTestId("cmdk-fts-hit-s-archived-hit");
    expect(ftsHit.textContent).toContain("+1 处匹配");
    expect(ftsHit.querySelector("mark")?.textContent).toBe("postgres");

    fireEvent.click(ftsHit);
    expect(screen.getByTestId("palette-location").textContent).toBe(
      "/tasks/s-archived-hit?find=postgres",
    );
    expect(store.get(activeSessionIdAtom)).toBe("s-archived-hit");
  });

  it("stages late FTS5 results in anti-jitter banner when user is navigating local results and applies on click", () => {
    vi.useFakeTimers();
    state.sessions = [
      {
        id: "s-1",
        title: "部署回滚脚本",
        preview: "检查回滚",
        source: "web",
        model: "gpt-6.3-astra",
        started_at: 100,
        ended_at: null,
        last_active: 300,
        message_count: 4,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        profile: "default",
      },
    ];
    state.ftsResults = [];

    const { rerender } = renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "回滚" } });
    // User navigates with ArrowDown, locking pointer hover and indicating active browsing
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByTestId("command-palette-list").getAttribute("data-pointer-locked")).toBe("true");

    // Late FTS5 result arrives after debounce while user is browsing
    state.ftsResults = [
      {
        session_id: "s-late-1",
        snippet: "详细回滚步骤说明",
        role: "assistant",
        source: "web",
        model: "gpt-6.3-astra",
        session_started: 150,
      },
    ];
    act(() => {
      vi.advanceTimersByTime(220);
    });
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/"]}>
          <LocationProbe />
          <CommandPalette />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Late hit is staged in banner instead of jumping the list
    const banner = screen.getByTestId("command-palette-late-banner");
    expect(banner.textContent).toContain("发现 1 条更多结果");
    expect(screen.queryByTestId("cmdk-fts-hit-s-late-1")).toBeNull();

    // Clicking the banner merges late results immediately
    fireEvent.click(screen.getByRole("button", { name: "点击更新" }));
    expect(screen.getByTestId("cmdk-fts-hit-s-late-1")).toBeTruthy();
    expect(screen.queryByTestId("command-palette-late-banner")).toBeNull();
  });

  it("supports three-step Esc (clear search -> reset tab -> close) and zero-result expand-to-all", async () => {
    renderPalette();

    // Switch to 技能 tab
    const skillsTab = screen.getByRole("tab", { name: /技能/ });
    fireEvent.click(skillsTab);
    expect(skillsTab.getAttribute("aria-selected")).toBe("true");

    // Type a query that matches commands (like 手机) but has 0 skills
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "手机" } });
    expect(screen.getByText("没有找到匹配的结果")).toBeTruthy();

    // Zero-result expand button switches back to 全部 and shows matches
    const expandBtn = screen.getByRole("button", { name: /在「全部」中搜索/ });
    fireEvent.click(expandBtn);
    expect(screen.getByText("手机 App 与移动访问")).toBeTruthy();

    // Switch back to 技能 tab and test 3-step Esc
    fireEvent.click(screen.getByRole("tab", { name: /技能/ }));
    expect(store.get(commandPaletteOpenAtom)).toBe(true);

    // Step 1: Esc clears search query without resetting tab or closing
    fireEvent.keyDown(input, { key: "Escape" });
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("tab", { name: /技能/ }).getAttribute("aria-selected")).toBe("true");
    expect(store.get(commandPaletteOpenAtom)).toBe(true);

    // Step 2: Esc resets category tab to 全部 without closing
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("tab", { name: /全部/ }).getAttribute("aria-selected")).toBe("true");
    expect(store.get(commandPaletteOpenAtom)).toBe(true);

    // Step 3: Esc closes the palette
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(store.get(commandPaletteOpenAtom)).toBe(false));
  });

  it("P1-1: parses Core FTS5 >>>...<<< highlight delimiters into <mark> without leaking >>> or <<< into snippet or fallback title", () => {
    vi.useFakeTimers();
    state.ftsResults = [
      {
        session_id: "s-core-fts",
        snippet: "... 定位 >>>连接池超时<<< 与 >>>慢查询<<< 根因 ...",
        role: "assistant",
        source: "web",
        model: "gpt-6.3-astra",
        session_started: 200,
        archived: false,
      },
    ];

    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "连接池超时" } });

    act(() => {
      vi.advanceTimersByTime(220);
    });

    const ftsHit = screen.getByTestId("cmdk-fts-hit-s-core-fts");
    const marks = Array.from(ftsHit.querySelectorAll("mark")).map((el) => el.textContent);
    expect(marks).toEqual(["连接池超时", "慢查询"]);
    expect(ftsHit.textContent).not.toContain(">>>");
    expect(ftsHit.textContent).not.toContain("<<<");
  });

  it("P1-2: preserves cross-profile session route and subtitle when activeProfile FTS5 hit shares the same sessionId", () => {
    vi.useFakeTimers();
    state.sessions = [
      {
        id: "shared-id-1",
        title: "工作档案排障",
        preview: "包含 postgres 关键词",
        source: "web",
        model: "claude-opus",
        started_at: 100,
        ended_at: null,
        last_active: 300,
        message_count: 5,
        input_tokens: 0,
        output_tokens: 0,
        estimated_cost_usd: null,
        profile: "work",
      },
    ];
    state.ftsResults = [
      {
        session_id: "shared-id-1",
        snippet: "默认档案里的 >>>postgres<<< 命中",
        role: "assistant",
        source: "web",
        model: "gpt-6.3-astra",
        session_started: 200,
        archived: false,
      },
    ];

    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "postgres" } });

    act(() => {
      vi.advanceTimersByTime(220);
    });

    // Cross-profile work session must NOT be overwritten by default-profile FTS5 hit
    const workItem = screen.getByText("工作档案排障").closest('[role="option"]') as HTMLElement;
    expect(workItem).toBeTruthy();
    expect(workItem.textContent).toContain("工作档案");
    expect(workItem.getAttribute("data-testid")).toBeNull();

    // Default-profile FTS5 hit appears separately without taking work session's title
    const ftsHit = screen.getByTestId("cmdk-fts-hit-shared-id-1");
    expect(ftsHit.textContent).toContain("默认档案里的");
    expect(ftsHit.textContent).not.toContain("工作档案排障");

    // Clicking the work session keeps its ?profile=work route
    fireEvent.click(workItem);
    expect(screen.getByTestId("palette-location").textContent).toBe("/tasks/shared-id-1?profile=work");
  });

  it("P1-3: ignores Escape during native IME composition (isComposing / keyCode 229) without clearing query or closing dialog", () => {
    renderPalette();
    const input = screen.getByPlaceholderText(/搜索/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "nihao" } });
    expect(input.value).toBe("nihao");

    // Native KeyboardEvent with isComposing: true hits Radix capture-phase useEscapeKeydown listener
    const composingEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEsc, "isComposing", { value: true });
    act(() => {
      input.dispatchEvent(composingEsc);
    });
    expect(input.value).toBe("nihao");
    expect(store.get(commandPaletteOpenAtom)).toBe(true);

    // Legacy WebKit/Chromium keyCode 229 during IME composition must also be ignored
    const legacyImeEsc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacyImeEsc, "keyCode", { value: 229 });
    act(() => {
      input.dispatchEvent(legacyImeEsc);
    });
    expect(input.value).toBe("nihao");
    expect(store.get(commandPaletteOpenAtom)).toBe(true);
  });

  it("H257: searches 演示 and enters or exits Demo Mode while closing the palette", () => {
    renderPalette("/projects?demo=1&tab=recent#list");
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "演示" } });

    const enterItem = screen.getByText("进入演示模式");
    expect(document.body.textContent).toContain("在独立内存沙箱中体验研发、办公与多智能体完整场景");
    expect(screen.queryByText("退出演示模式")).toBeNull();
    fireEvent.click(enterItem);

    expect(store.get(commandPaletteOpenAtom)).toBe(false);
    expect(state.enterDemoMode).toHaveBeenCalledTimes(1);
    expect(state.enterDemoMode).toHaveBeenCalledWith({
      returnPath: "/projects?tab=recent#list",
      navigate: expect.any(Function),
    });

    cleanup();
    state.demoActive = true;
    store.set(commandPaletteOpenAtom, true);

    renderPalette("/tasks/demo-dev-feature?panel=artifacts");
    const input2 = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input2, { target: { value: "演示" } });

    const exitItem = screen.getByText("退出演示模式");
    expect(document.body.textContent).toContain("退出当前内存沙箱并返回真实工作台");
    expect(screen.queryByText("进入演示模式")).toBeNull();
    fireEvent.click(exitItem);

    expect(store.get(commandPaletteOpenAtom)).toBe(false);
    expect(state.exitDemoMode).toHaveBeenCalledTimes(1);
    expect(state.exitDemoMode).toHaveBeenCalledWith({
      navigate: expect.any(Function),
    });
  });

  it("H257: disables enter-demo-mode and blocks trigger, close, and recent query recording while entering is true", () => {
    state.demoEntering = true;
    renderPalette("/projects");
    const input = screen.getByPlaceholderText(/搜索/);
    fireEvent.change(input, { target: { value: "演示" } });

    const enterOption = screen.getByText("进入演示模式").closest('[role="option"]') as HTMLElement;
    expect(enterOption).toBeTruthy();
    expect(enterOption.getAttribute("aria-disabled")).toBe("true");
    expect(enterOption.hasAttribute("data-disabled")).toBe(true);

    fireEvent.click(enterOption);
    expect(state.enterDemoMode).not.toHaveBeenCalled();
    expect(store.get(commandPaletteOpenAtom)).toBe(true);
    expect(readRecentPaletteQueries()).toEqual([]);
  });
});
