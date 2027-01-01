// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { forwardRef, useEffect, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import type { TerminalSessionInfo } from "@/lib/terminal-bridge";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_SIZE_STORAGE_KEY,
  TERMINAL_FORCE_DARK_STORAGE_KEY,
  pendingTerminalLaunchAtom,
  terminalFontSizeAtom,
  terminalForceDarkInLightAtom,
  terminalTabsAtom,
} from "@/stores/terminal";
import type { EmbeddedTerminalHandle, EmbeddedTerminalProps } from "./embedded-terminal";
import TerminalWorkspace from "./terminal-workspace";

const closeSpy = vi.fn();
const listSpy = vi.fn<() => Promise<TerminalSessionInfo[]>>(async () => []);
const openWorkspacePathSpy = vi.fn(async () => ({
  ok: true,
  status: 200,
  statusText: "OK",
  headers: {},
  body: "",
}));
let startSeq = 1;
const openExternalSpy = vi.fn(async (_input?: unknown) => ({
  ok: true,
  terminal: "Terminal",
  cwd: "/Users/test/runtime/hermes-home",
  command: "zsh",
}));
let mountedIds: Array<string | null | undefined> = [];
let mountedProfiles: Array<string | undefined> = [];
let mockAttachPayload: Partial<{
  hermesHome: string | null;
  hermesBin: string | null;
  hermesReady: boolean;
}> | null = null;

vi.mock("@hermes/shared-ui", async () => {
  const actual = await vi.importActual<typeof import("@hermes/shared-ui")>("@hermes/shared-ui");
  return {
    ...actual,
    useTheme: () => ({
      config: { theme: "light-modern" },
      update: vi.fn(),
    }),
  };
});

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/terminal-bridge", () => ({
  terminalBridge: {
    isSupported: () => true,
    list: () => listSpy(),
    close: (...args: unknown[]) => {
      closeSpy(...args);
      return Promise.resolve(true);
    },
    openExternal: (input?: unknown) => openExternalSpy(input),
  },
  writeTerminalClipboardText: vi.fn(async () => true),
}));

vi.mock("./embedded-terminal", () => ({
  EmbeddedTerminal: forwardRef<EmbeddedTerminalHandle, EmbeddedTerminalProps>(
    function MockEmbeddedTerminal(
      { onSession, onAttached, onStatusChange, existingTerminalId, profile },
      ref,
    ) {
      mountedIds.push(existingTerminalId);
      mountedProfiles.push(profile);
      const assignedId = existingTerminalId ?? `term-mock-${startSeq++}`;
      useEffect(() => {
        onStatusChange?.("ready");
        if (existingTerminalId && mockAttachPayload) {
          onAttached?.({
            terminalId: existingTerminalId,
            alive: true,
            exitCode: null,
            lastSeq: 1,
            truncated: false,
            chunks: [],
            ...mockAttachPayload,
          });
        } else if (!existingTerminalId) {
          onSession?.({
            terminalId: assignedId,
            cwd: "/Users/test/runtime/hermes-home",
            shell: "/bin/zsh",
            profile: profile ?? "default",
            hermesHome: "/Users/test/runtime/hermes-home",
            hermesBin: "/Users/test/runtime/desktop-bin/hermes",
            hermesReady: true,
            managedRuntime: {
              runtimeVersion: "v1.1.0",
              executablePath: "/Users/test/runtime/venv/bin/hermes",
              shimDir: "/Users/test/runtime/desktop-bin",
            },
          });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      useImperativeHandle(ref, () => ({
        runCommand: vi.fn(),
        insertCommand: vi.fn(),
        clear: vi.fn(),
        focus: vi.fn(),
        fit: vi.fn(),
        openSearch: vi.fn(),
        close: () => closeSpy({ terminalId: assignedId }),
        hasTerminal: () => true,
        serialize: () => "",
      }));

      return <div data-testid={`mock-xterm-${assignedId}`} />;
    },
  ),
}));

beforeEach(() => {
  __resetUiStoreForTests();
  closeSpy.mockClear();
  listSpy.mockReset();
  listSpy.mockResolvedValue([]);
  openWorkspacePathSpy.mockClear();
  startSeq = 1;
  mountedIds = [];
  mountedProfiles = [];
  openExternalSpy.mockClear();
  mockAttachPayload = null;
  window.hermesDesktop = {
    ...(window.hermesDesktop ?? {}),
    openWorkspacePath: openWorkspacePathSpy,
  } as typeof window.hermesDesktop;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
});

afterEach(() => {
  cleanup();
  __resetUiStoreForTests();
  delete window.hermesDesktop;
});

describe("TerminalWorkspace unified /console & right-rail surface (V2.1)", () => {
  it("switches entire workspace to dark surface on light-force-dark, persists font zoom, opens kernel path popover, and manages tabs", async () => {
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console"]}>
          <TerminalWorkspace variant="console" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const ws = screen.getByTestId("terminal-workspace");
    expect(ws.getAttribute("data-terminal-appearance")).toBe("light");

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    expect(screen.getByTestId("cli-command-drawer")).toBeTruthy();

    // Toggle "keep dark in light mode": whole workspace switches to dark appearance with plain user-facing toast
    fireEvent.click(screen.getByTestId("terminal-force-dark-toggle"));
    expect(ws.getAttribute("data-terminal-appearance")).toBe("dark");
    expect(store.get(terminalForceDarkInLightAtom)).toBe(true);
    expect(readUiValue(TERMINAL_FORCE_DARK_STORAGE_KEY, false)).toBe(true);
    expect(screen.getByTestId("terminal-workspace-toast").textContent).toBe("已切换为深色终端");

    // Font size stepper persists to ui-store
    expect(store.get(terminalFontSizeAtom)).toBe(DEFAULT_TERMINAL_FONT_SIZE);
    fireEvent.click(screen.getByTestId("terminal-font-inc"));
    expect(store.get(terminalFontSizeAtom)).toBe(DEFAULT_TERMINAL_FONT_SIZE + 1);
    expect(readUiValue(TERMINAL_FONT_SIZE_STORAGE_KEY, DEFAULT_TERMINAL_FONT_SIZE)).toBe(
      DEFAULT_TERMINAL_FONT_SIZE + 1,
    );

    // Kernel path pill & popover displays HERMES_HOME + hermes bin and opens Finder/Explorer
    const pathPill = screen.getByTestId("kernel-path-pill");
    expect(pathPill.textContent).toContain("runtime/hermes-home");
    fireEvent.click(pathPill);
    expect(screen.getByTestId("kernel-path-popover")).toBeTruthy();
    expect(screen.getByTestId("kernel-path-home-value").textContent).toBe(
      "/Users/test/runtime/hermes-home",
    );
    expect(screen.getByTestId("kernel-path-bin-value").textContent).toContain(
      "/Users/test/runtime/desktop-bin/hermes",
    );
    expect(screen.getByTestId("kernel-path-badge").getAttribute("data-tone")).toBe("ok");
    fireEvent.click(screen.getByTestId("kernel-path-reveal"));
    await waitFor(() => {
      expect(openWorkspacePathSpy).toHaveBeenCalledWith({
        path: "/Users/test/runtime/hermes-home",
      });
    });

    // Multi-tab create & close only closes PTY on explicit close
    const firstTabId = store.get(terminalTabsAtom)[0]!.id;
    fireEvent.click(screen.getByTestId("terminal-new-tab-btn"));
    expect(store.get(terminalTabsAtom)).toHaveLength(2);
    expect(closeSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId(`terminal-tab-close-${firstTabId}`));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(store.get(terminalTabsAtom)).toHaveLength(1);
  });

  it("shares the exact same PTY session seamlessly between /console and Right Preview Rail without respawning", async () => {
    const store = createStore();

    const first = render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console"]}>
          <TerminalWorkspace variant="console" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)[0]?.terminalId).toBe("term-mock-1");
    });
    first.unmount();
    expect(closeSpy).not.toHaveBeenCalled();

    // Mount in Right Preview Rail -> attaches directly to existing "term-mock-1"
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/sess-1?panel=terminal"]}>
          <TerminalWorkspace variant="rail" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    expect(screen.getByTestId("terminal-workspace").getAttribute("data-variant")).toBe("rail");
    expect(screen.queryByTestId("cli-command-drawer")).toBeNull();
    expect(screen.getByTestId("mock-xterm-term-mock-1")).toBeTruthy();
    expect(mountedIds[mountedIds.length - 1]).toBe("term-mock-1");
  });

  it("auto-collapses right command sidebar below 1040px and supports IME-safe tab rename", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 960 });
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console"]}>
          <TerminalWorkspace variant="console" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    expect(screen.queryByTestId("cli-command-drawer")).toBeNull();

    // IME-safe double-click rename
    const tabId = store.get(terminalTabsAtom)[0]!.id;
    const tabBtn = screen.getByTestId(`terminal-tab-${tabId}`).querySelector("button")!;
    fireEvent.doubleClick(tabBtn);

    const renameInput = screen.getByLabelText("重命名终端标签") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "内核排查" } });
    act(() => {
      renameInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
    });
    expect(screen.getByLabelText("重命名终端标签")).toBeTruthy();

    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(screen.queryByLabelText("重命名终端标签")).toBeNull();
    expect(store.get(terminalTabsAtom)[0]!.customTitle).toBe("内核排查");
  });

  it("preserves pendingLaunch tab against slow terminal_list() resolution", async () => {
    let resolveList!: (sessions: TerminalSessionInfo[]) => void;
    listSpy.mockImplementation(
      () =>
        new Promise<TerminalSessionInfo[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console?run=gateway-setup"]}>
          <TerminalWorkspace variant="console" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    act(() => {
      store.set(pendingTerminalLaunchAtom, { purpose: "gatewaySetup", nonce: 1 });
    });
    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });

    await act(async () => {
      resolveList([
        {
          terminalId: "term-old-1",
          profile: "default",
          cwd: "/tmp",
          shell: "/bin/zsh",
          pid: 100,
          alive: true,
          exitCode: null,
          createdAtMs: 1,
          lastSeq: 1,
        },
      ]);
      await Promise.resolve();
    });

    expect(store.get(terminalTabsAtom)).toHaveLength(1);
    expect(store.get(terminalTabsAtom)[0]!.purpose).toBe("gatewaySetup");
  });

  it("backfills hermesHome/hermesBin/hermesReady from terminal_list & terminal_attach and warns when hermesReady is false", async () => {
    listSpy.mockResolvedValue([
      {
        terminalId: "term-restored-1",
        profile: "default",
        cwd: "/Users/test/runtime/hermes-home",
        shell: "/bin/zsh",
        pid: 42,
        alive: true,
        exitCode: null,
        createdAtMs: 1,
        lastSeq: 3,
        hermesHome: "/Users/test/runtime/hermes-home",
        hermesBin: null,
        hermesReady: false,
      },
    ]);
    mockAttachPayload = {
      hermesHome: "/Users/test/runtime/hermes-home",
      hermesBin: null,
      hermesReady: false,
    };

    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console"]}>
          <TerminalWorkspace variant="console" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    const restored = store.get(terminalTabsAtom)[0]!;
    expect(restored.hermesHome).toBe("/Users/test/runtime/hermes-home");
    expect(restored.hermesBin).toBeNull();
    expect(restored.hermesReady).toBe(false);

    fireEvent.click(screen.getByTestId("kernel-path-pill"));
    expect(screen.getByTestId("kernel-path-badge").getAttribute("data-tone")).toBe("warn");
    expect(screen.getByTestId("kernel-path-badge").textContent).toBe("未检测到内置 CLI");
    expect(screen.getByTestId("kernel-path-bin-value").textContent).toBe(
      "未检测到内置 hermes 可执行文件",
    );
  });

  it("H281b: keeps terminal tab font-weight invariant on active toggle to prevent horizontal jitter", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/console/terminal-workspace.module.css"),
      "utf8",
    );
    const activeMatch = css.match(/\.termTab\[data-active="true"\]\s*\{([^}]*)\}/);
    expect(activeMatch).not.toBeNull();
    expect(activeMatch![1]).not.toMatch(/font-weight\s*:/);
    expect(css).toMatch(/\.termTab\s*\{[^}]*font-weight:\s*500;/s);
  });

  it("RC1-P2-03: shows ⌘ shortcuts on macOS and Ctrl shortcuts (zero ⌘) on Windows in TerminalWorkspace tooltips", async () => {
    const platformDesc = Object.getOwnPropertyDescriptor(navigator, "platform");
    const uaDesc = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const setHost = (platform: string, userAgent: string) => {
      Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
    };

    try {
      setHost("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macStore = createStore();
      const macView = render(
        <JotaiProvider store={macStore}>
          <MemoryRouter initialEntries={["/console"]}>
            <TerminalWorkspace variant="console" />
          </MemoryRouter>
        </JotaiProvider>,
      );
      expect(screen.getByTestId("terminal-font-stepper").getAttribute("title")).toContain("⌘- / ⌘+ / ⌘0");
      expect(screen.getByTestId("terminal-search-btn").getAttribute("title")).toContain("⌘F");
      macView.unmount();

      setHost("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      const winStore = createStore();
      const winView = render(
        <JotaiProvider store={winStore}>
          <MemoryRouter initialEntries={["/console"]}>
            <TerminalWorkspace variant="console" />
          </MemoryRouter>
        </JotaiProvider>,
      );
      const stepperTitle = screen.getByTestId("terminal-font-stepper").getAttribute("title") ?? "";
      const searchTitle = screen.getByTestId("terminal-search-btn").getAttribute("title") ?? "";
      expect(stepperTitle).toContain("Ctrl+- / Ctrl++ / Ctrl+0");
      expect(stepperTitle).not.toContain("⌘");
      expect(searchTitle).toContain("Ctrl+F");
      expect(searchTitle).not.toContain("⌘");
      winView.unmount();
    } finally {
      if (platformDesc) Object.defineProperty(navigator, "platform", platformDesc);
      if (uaDesc) Object.defineProperty(navigator, "userAgent", uaDesc);
    }
  });

  it("RC1-P3-03: removes retired drawer/maximized/resizeHandle dead rules from global-terminal-dock.module.css while retaining .dock, closed, and console rules", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/console/global-terminal-dock.module.css"),
      "utf8",
    );
    expect(css).toMatch(/\.dock\s*\{/);
    expect(css).toMatch(/\.dock\[data-mode="closed"\]/);
    expect(css).toMatch(/\.dock\[data-mode="console"\]/);
    expect(css).not.toMatch(/\.dock\[data-mode="drawer"\]/);
    expect(css).not.toMatch(/\.dock\[data-mode="maximized"\]/);
    expect(css).not.toMatch(/\.resizeHandle\b/);
    expect(css).not.toMatch(/\.dock\[data-resizing="true"\]/);
  });

  it("H356a: keeps docked right-rail terminal toolbar flat without left-edge cutout, panel shadow, or double focus border", () => {
    const termCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/console/terminal-workspace.module.css"),
      "utf8",
    );
    const resizeCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/panel-resize.module.css"),
      "utf8",
    );
    const railShellCss = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/preview-rail/preview-rail-shell.module.css"),
      "utf8",
    );

    // Resize handle must paint above terminal .toolbar (preventing left-edge cutout)
    // while staying below SubagentDrilldown (27) and ShellFloatingToolbar (30).
    const toolbarZ = Number(termCss.match(/\.toolbar\s*\{[^}]*z-index:\s*(\d+)/s)?.[1]);
    const handleZ = Number(resizeCss.match(/\.handle\s*\{[^}]*z-index:\s*(\d+)/s)?.[1]);
    expect(handleZ).toBeGreaterThan(toolbarZ);
    expect(handleZ).toBeLessThan(27);

    // Docked split rail must remain flat (box-shadow: none on base .inner);
    // shadow applies only during opening/closing transitions or overlay mode.
    const innerBlock = railShellCss.match(/\.inner\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(innerBlock).toContain("box-shadow: none;");
    expect(innerBlock).not.toContain("--h-shadow-raised");
    expect(railShellCss).toMatch(
      /\.shell\[data-state="opening"\]\s*>\s*\.inner,\s*\.shell\[data-state="closing"\]\s*>\s*\.inner\s*\{[^}]*box-shadow:\s*var\(--h-shadow-raised\);/s,
    );
    expect(railShellCss).toMatch(
      /\.shell\[data-overlay="true"\]\s*>\s*\.inner\s*\{[^}]*box-shadow:\s*var\(--h-shadow-float\);/s,
    );

    // Rail toolbar uses flat pane surface in light mode and cohesive dark surface in dark/force-dark mode,
    // without the harsh 1px dark focus-edge bar beneath .toolbar.
    expect(termCss).toMatch(
      /\.workspace\[data-variant="rail"\]\[data-terminal-appearance="light"\]\s+\.toolbar\s*\{[^}]*background:\s*var\(--h-bg-pane\);[^}]*border-bottom-color:\s*var\(--h-line-soft\);/s,
    );
    expect(termCss).toMatch(
      /\.workspace\[data-variant="rail"\]\[data-terminal-appearance="dark"\]\s+\.toolbar\s*\{[^}]*background:\s*var\(--h-term-bg\);[^}]*border-bottom-color:\s*var\(--h-term-border-soft\);/s,
    );
    expect(termCss).not.toContain("--h-term-focus-edge");
  });

  it("H320 Item 2: rail TerminalWorkspace forwards explicit ownerProfile to EmbeddedTerminal and openExternal", async () => {
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <TerminalWorkspace variant="rail" profile="work" />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => expect(mountedProfiles).toContain("work"));
    expect(screen.queryByTestId("terminal-profile-mismatch-banner")).toBeNull();

    fireEvent.click(screen.getByTestId("terminal-external-btn"));
    await waitFor(() => expect(openExternalSpy).toHaveBeenCalled());
    expect(openExternalSpy).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "shell", profile: "work" }),
    );
  });
});
