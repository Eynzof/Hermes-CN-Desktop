// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@hermes/protocol";
import * as transport from "@/lib/transport";
import type {
  DiscoverLocalMcpResult,
  ResolveDiscoveredMcpResult,
} from "@/lib/tauri-bridge-parts/mcp-discovery";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { McpRoute } from "./mcp";

const routeMocks = vi.hoisted(() => ({
  reloadMcp: vi.fn().mockResolvedValue({ status: "reloaded" }),
  createMcpServer: vi.fn(),
  invalidateMcpServers: vi.fn().mockResolvedValue(undefined),
  serversByProfile: {} as Record<string, McpServer[]>,
  useRealServersFullQuery: false,
  removeMcpServer: vi.fn<(name: string, opts?: { onSuccess?: () => void }) => void>(),
  discover: vi.fn<(forceRefresh?: boolean) => Promise<DiscoverLocalMcpResult>>(),
  resolve: vi.fn<(ids: string[]) => Promise<ResolveDiscoveredMcpResult>>(),
}));

vi.mock("@/hooks/use-mcp", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/use-mcp")>("@/hooks/use-mcp");
  const { useAtomValue: readAtom } = await import("jotai");
  const { activeProfileAtom: profileAtom } = await import("@/stores/ui");
  return {
    ...actual,
    reloadMcp: (...args: unknown[]) => routeMocks.reloadMcp(...args),
    createMcpServer: (...args: unknown[]) => routeMocks.createMcpServer(...args),
    useInvalidateMcpServers: () => {
      const realInvalidate = actual.useInvalidateMcpServers();
      return () => {
        routeMocks.invalidateMcpServers();
        return routeMocks.useRealServersFullQuery ? realInvalidate() : Promise.resolve();
      };
    },
    useMcpServersFull: () => {
      const realQuery = actual.useMcpServersFull();
      const profile = readAtom(profileAtom);
      if (routeMocks.useRealServersFullQuery) {
        return realQuery;
      }
      const custom = routeMocks.serversByProfile[profile];
      return {
        data: custom ?? [
          {
            name: profile === "profile-a" ? "srv-a" : "srv-b",
            transport: "http",
            url: `https://${profile}.example/mcp`,
            args: [],
            env: {},
            enabled: true,
          },
        ],
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      };
    },
    useAddMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    useRemoveMcpServer: () => ({
      mutate: (name: string, opts?: { onSuccess?: () => void }) =>
        routeMocks.removeMcpServer(name, opts),
      isPending: false,
    }),
    useSetMcpEnabled: () => ({ mutate: vi.fn(), isPending: false }),
    useTestMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
  };
});

vi.mock("@/hooks/use-mcp-oauth", () => ({
  useMcpOAuth: () => ({
    busy: false,
    authorizing: false,
    message: "",
    authorize: vi.fn().mockResolvedValue(false),
    cancel: vi.fn(),
    logout: vi.fn(),
  }),
}));

beforeEach(() => {
  routeMocks.reloadMcp.mockReset().mockResolvedValue({ status: "reloaded" });
  routeMocks.createMcpServer.mockReset().mockResolvedValue({
    name: "imported",
    transport: "stdio",
    args: [],
    env: {},
    enabled: true,
  });
  routeMocks.invalidateMcpServers.mockReset().mockResolvedValue(undefined);
  routeMocks.useRealServersFullQuery = false;
  routeMocks.removeMcpServer.mockReset();
  routeMocks.discover.mockReset();
  routeMocks.resolve.mockReset();
  for (const key of Object.keys(routeMocks.serversByProfile)) {
    delete routeMocks.serversByProfile[key];
  }
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  delete (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
});

afterEach(() => {
  cleanup();
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  delete (window as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

function renderMcpRoute(profile = "default") {
  const store = createStore();
  store.set(activeProfileAtom, profile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ConfirmProvider>
            <McpRoute />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
  return { ...utils, store, qc };
}

describe("McpRoute first-commit profile isolation (P0-2)", () => {
  it("unmounts open add-server dialog and draft inputs on first commit (before passive useEffect) when activeProfile switches", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const layoutSnapshotsOnB: string[] = [];
    function LayoutCommitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "profile-b") {
          const dialogText = document.body.textContent ?? "";
          const inputValues = Array.from(document.body.querySelectorAll("input"))
            .map((el) => (el as HTMLInputElement).value)
            .join("|");
          layoutSnapshotsOnB.push(`${dialogText}::${inputValues}`);
        }
      }, [active]);
      return null;
    }

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <McpRoute />
              <LayoutCommitObserver />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Open Add Server modal on Profile A and type draft values.
    fireEvent.click(screen.getByRole("button", { name: "添加服务" }));
    const nameInput = screen.getByPlaceholderText("例如 filesystem") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "profile-a-secret-mcp" } });
    expect(nameInput.value).toBe("profile-a-secret-mcp");

    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    // First committed frame of Profile B must contain ZERO Profile A dialog or draft.
    expect(layoutSnapshotsOnB.length).toBeGreaterThan(0);
    expect(layoutSnapshotsOnB[0]).not.toContain("profile-a-secret-mcp");
    expect(layoutSnapshotsOnB[0]).toContain("srv-b");
    expect(screen.queryByPlaceholderText("例如 filesystem")).toBeNull();
  });
});

describe("McpRoute local MCP auto-discovery & checkbox import (H240)", () => {
  it("auto-scans on mount in Tauri mode, renders banner on empty list, and imports only selected items", async () => {
    routeMocks.serversByProfile.default = [];
    routeMocks.discover.mockResolvedValue({
      enabled: true,
      isolated: false,
      generatedAtMs: 1234,
      warnings: [],
      servers: [
        {
          id: "claude-code:github",
          name: "github",
          sourceTool: "Claude Code",
          sourceTools: ["Claude Code"],
          sourcePath: "~/.claude.json",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          envKeys: [{ key: "GITHUB_TOKEN", sensitive: true, preview: "已脱敏" }],
          headerKeys: [],
        },
        {
          id: "cursor:filesystem",
          name: "filesystem",
          sourceTool: "Cursor",
          sourceTools: ["Cursor"],
          sourcePath: "~/.cursor/mcp.json",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
          envKeys: [],
          headerKeys: [],
        },
      ],
    });
    routeMocks.resolve.mockResolvedValue({
      servers: [
        {
          id: "claude-code:github",
          name: "github",
          sourceTool: "Claude Code",
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-github"],
          env: { GITHUB_TOKEN: "ghp_resolved_secret" },
        },
      ],
      missingIds: [],
    });

    Object.defineProperty(window, "hermesDesktop", {
      configurable: true,
      value: {
        windowType: "tauri",
        mcpDiscovery: {
          discover: routeMocks.discover,
          resolve: routeMocks.resolve,
        },
      },
    });
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "managed" };

    renderMcpRoute("default");

    // Auto-scan fires automatically on mount with forceRefresh = false.
    await waitFor(() => {
      expect(routeMocks.discover).toHaveBeenCalledWith(false);
    });

    // Discovery banner appears even when configured server list is empty.
    expect(await screen.findByText("在本机发现 2 个可导入的 MCP 服务")).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Cursor")).toBeTruthy();

    // Open confirmation dialog via 「选择导入…」.
    fireEvent.click(screen.getByRole("button", { name: "选择导入…" }));
    expect(screen.getByText("GITHUB_TOKEN · 已脱敏")).toBeTruthy();

    // Uncheck filesystem, keep github checked, and confirm.
    const fsCheckbox = screen.getByRole("checkbox", { name: /filesystem/ }) as HTMLInputElement;
    fireEvent.click(fsCheckbox);
    expect(fsCheckbox.checked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "导入所选（1 个）" }));

    await waitFor(() => {
      expect(routeMocks.resolve).toHaveBeenCalledWith(["claude-code:github"]);
    });
    await waitFor(() => {
      expect(routeMocks.createMcpServer).toHaveBeenCalledTimes(1);
    });
    expect(routeMocks.createMcpServer).toHaveBeenCalledWith(
      {
        name: "github",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_TOKEN: "ghp_resolved_secret" },
      },
      "default",
    );
    await waitFor(() => {
      expect(routeMocks.reloadMcp).toHaveBeenCalledTimes(1);
      expect(routeMocks.reloadMcp).toHaveBeenCalledWith("default");
    });
    expect(await screen.findByText(/已导入 1 个 MCP 服务（github）/)).toBeTruthy();
  });

  it("supports dismissing banner and manual force-refresh rescan", async () => {
    routeMocks.serversByProfile.default = [];
    routeMocks.discover.mockResolvedValue({
      enabled: true,
      isolated: false,
      generatedAtMs: 1234,
      warnings: [],
      servers: [
        {
          id: "codex:docs",
          name: "docs",
          sourceTool: "Codex",
          sourceTools: ["Codex"],
          sourcePath: "~/.codex/config.toml",
          transport: "http",
          args: [],
          url: "https://docs.example/mcp",
          envKeys: [],
          headerKeys: [],
        },
      ],
    });

    Object.defineProperty(window, "hermesDesktop", {
      configurable: true,
      value: {
        windowType: "tauri",
        mcpDiscovery: {
          discover: routeMocks.discover,
          resolve: routeMocks.resolve,
        },
      },
    });
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "managed" };

    renderMcpRoute("default");
    expect(await screen.findByText("在本机发现 1 个可导入的 MCP 服务")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "暂不导入" }));
    expect(screen.queryByText("在本机发现 1 个可导入的 MCP 服务")).toBeNull();

    // Clicking 「重新扫描」 forces a fresh scan and opens the modal.
    fireEvent.click(screen.getByRole("button", { name: "重新扫描" }));
    await waitFor(() => {
      expect(routeMocks.discover).toHaveBeenCalledWith(true);
    });
    expect(await screen.findByText("从本机其他工具导入 MCP 服务")).toBeTruthy();
  });

  it("gracefully omits desktop-only scan and controls in Web mode", () => {
    routeMocks.serversByProfile.default = [];
    renderMcpRoute("default");

    expect(routeMocks.discover).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /扫描本机|重新扫描/ })).toBeNull();
    expect(screen.queryByText(/在本机发现/)).toBeNull();
  });

  it("preserves partial import failures when reloadMcp degrades and never flashes scan button in isolated mode", async () => {
    routeMocks.serversByProfile.default = [];
    // Verify no button flicker while isolated discovery is still loading or resolved as disabled.
    let resolveIsolated!: (val: DiscoverLocalMcpResult) => void;
    routeMocks.discover.mockReturnValue(
      new Promise<DiscoverLocalMcpResult>((resolve) => {
        resolveIsolated = resolve;
      }),
    );
    Object.defineProperty(window, "hermesDesktop", {
      configurable: true,
      value: {
        windowType: "tauri",
        mcpDiscovery: {
          discover: routeMocks.discover,
          resolve: routeMocks.resolve,
        },
      },
    });
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "managed" };

    renderMcpRoute("default");
    expect(screen.queryByRole("button", { name: /扫描本机|重新扫描/ })).toBeNull();

    await act(async () => {
      resolveIsolated({
        enabled: false,
        isolated: true,
        generatedAtMs: 1,
        servers: [],
        warnings: [],
      });
    });
    expect(screen.queryByRole("button", { name: /扫描本机|重新扫描/ })).toBeNull();
    cleanup();

    // Now verify partial failure details survive reloadMcp failure/confirm_required.
    routeMocks.discover.mockResolvedValue({
      enabled: true,
      isolated: false,
      generatedAtMs: 1234,
      warnings: [],
      servers: [
        {
          id: "claude-code:ok-srv",
          name: "ok-srv",
          sourceTool: "Claude Code",
          sourceTools: ["Claude Code"],
          sourcePath: "~/.claude.json",
          transport: "stdio",
          command: "npx",
          args: ["-y", "ok"],
          envKeys: [],
          headerKeys: [],
        },
        {
          id: "claude-code:bad-srv",
          name: "bad-srv",
          sourceTool: "Claude Code",
          sourceTools: ["Claude Code"],
          sourcePath: "~/.claude.json",
          transport: "stdio",
          command: "npx",
          args: ["-y", "bad"],
          envKeys: [],
          headerKeys: [],
        },
      ],
    });
    routeMocks.resolve.mockResolvedValue({
      servers: [
        {
          id: "claude-code:ok-srv",
          name: "ok-srv",
          sourceTool: "Claude Code",
          transport: "stdio",
          command: "npx",
          args: ["-y", "ok"],
        },
        {
          id: "claude-code:bad-srv",
          name: "bad-srv",
          sourceTool: "Claude Code",
          transport: "stdio",
          command: "npx",
          args: ["-y", "bad"],
        },
      ],
      missingIds: [],
    });
    routeMocks.createMcpServer.mockImplementation(async (body: { name: string }) => {
      if (body.name === "bad-srv") throw new Error("配置被安全规则拦截");
      return {
        name: body.name,
        transport: "stdio",
        args: [],
        env: {},
        enabled: true,
      };
    });
    routeMocks.reloadMcp.mockRejectedValue(new Error("ws closed"));

    renderMcpRoute("default");
    fireEvent.click(await screen.findByRole("button", { name: "选择导入…" }));
    fireEvent.click(screen.getByRole("button", { name: "导入所选（2 个）" }));

    const noticeText = await screen.findByText(/bad-srv（配置被安全规则拦截）/);
    expect(noticeText.textContent).toContain("已导入 1 个服务（ok-srv）");
    await waitFor(() => {
      expect(screen.getByText(/bad-srv（配置被安全规则拦截）/).textContent).toContain(
        "没能立即生效",
      );
    });
  });

  it("LOW-01: surfaces batch import summary immediately without blocking on slow/dead stdio reloadMcp", async () => {
    routeMocks.serversByProfile.default = [];
    routeMocks.discover.mockResolvedValue({
      enabled: true,
      isolated: false,
      generatedAtMs: 1234,
      warnings: [],
      servers: [
        {
          id: "claude-code:dead-stdio",
          name: "dead-stdio",
          sourceTool: "Claude Code",
          sourceTools: ["Claude Code"],
          sourcePath: "~/.claude.json",
          transport: "stdio",
          command: "/nonexistent/mcp-bin",
          args: [],
          envKeys: [],
          headerKeys: [],
        },
        {
          id: "claude-code:bad-srv",
          name: "bad-srv",
          sourceTool: "Claude Code",
          sourceTools: ["Claude Code"],
          sourcePath: "~/.claude.json",
          transport: "stdio",
          command: "npx",
          args: [],
          envKeys: [],
          headerKeys: [],
        },
      ],
    });
    routeMocks.resolve.mockResolvedValue({
      servers: [
        {
          id: "claude-code:dead-stdio",
          name: "dead-stdio",
          sourceTool: "Claude Code",
          transport: "stdio",
          command: "/nonexistent/mcp-bin",
          args: [],
        },
        {
          id: "claude-code:bad-srv",
          name: "bad-srv",
          sourceTool: "Claude Code",
          transport: "stdio",
          command: "npx",
          args: [],
        },
      ],
      missingIds: [],
    });
    routeMocks.createMcpServer.mockImplementation(async (body: { name: string }) => {
      if (body.name === "bad-srv") throw new Error("配置无效");
      return {
        name: body.name,
        transport: "stdio",
        args: [],
        env: {},
        enabled: true,
      };
    });

    // Simulate reload.mcp hanging for 60-90s on a dead stdio server.
    let resolveReload!: (value: { status: string }) => void;
    routeMocks.reloadMcp.mockReturnValue(
      new Promise<{ status: string }>((resolve) => {
        resolveReload = resolve;
      }),
    );

    Object.defineProperty(window, "hermesDesktop", {
      configurable: true,
      value: {
        windowType: "tauri",
        mcpDiscovery: {
          discover: routeMocks.discover,
          resolve: routeMocks.resolve,
        },
      },
    });
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "managed" };

    renderMcpRoute("default");
    fireEvent.click(await screen.findByRole("button", { name: "选择导入…" }));
    fireEvent.click(screen.getByRole("button", { name: "导入所选（2 个）" }));

    // Summary (both succeeded & failed items) MUST render immediately while reloadMcp is still pending!
    const immediateNotice = await screen.findByText(/已导入 1 个服务（dead-stdio）/);
    expect(immediateNotice.textContent).toContain("bad-srv（配置无效）");
    expect(immediateNotice.textContent).toContain("正在后台重新载入");
    expect(routeMocks.reloadMcp).toHaveBeenCalledTimes(1);

    // Once reloadMcp finishes, the notice settles cleanly without losing partial failure details.
    await act(async () => {
      resolveReload({ status: "reloaded" });
    });
    await waitFor(() => {
      const settled = screen.getByText(/已导入 1 个服务（dead-stdio）/);
      expect(settled.textContent).toContain("bad-srv（配置无效）");
      expect(settled.textContent).not.toContain("正在后台重新载入");
    });
  });

  it("opens per-server tool selector drawer from card button and unmounts cleanly on profile switch", async () => {
    const { store } = renderMcpRoute("profile-a");

    fireEvent.click(screen.getByRole("button", { name: /管理已启用工具/ }));
    expect(await screen.findByTestId("mcp-tools-drawer")).toBeTruthy();

    await act(async () => {
      store.set(activeProfileAtom, "profile-b");
    });

    expect(screen.queryByTestId("mcp-tools-drawer")).toBeNull();
    expect(screen.getByText("srv-b")).toBeTruthy();
  });

  it("P0-1: refreshes rich servers list when mcp-servers-full is invalidated after Zod mismatch and avoids first-save loading flash", async () => {
    routeMocks.useRealServersFullQuery = true;

    let serverState: Array<Record<string, unknown>> = [
      {
        name: "github",
        transport: "http",
        url: "https://api.githubcopilot.com/mcp/",
        args: [],
        env: {},
        enabled: true,
        tools: null,
      },
    ];
    let richFetchCount = 0;

    const fetchSpy = vi
      .spyOn(transport, "fetchJSON")
      .mockImplementation(async (_path, _opts, schema) => {
        const raw = { servers: serverState };
        if (schema) {
          const parsed = schema.parse(raw);
          // Track fetches that parsed through McpRichServersResponseSchema (dict tools allowed)
          if (serverState.some((srv) => srv.tools && !Array.isArray(srv.tools))) {
            richFetchCount += 1;
          }
          return parsed;
        }
        return raw;
      });
    const postSpy = vi.spyOn(transport, "postJSON").mockResolvedValue({
      ok: true,
      tools: [
        {
          name: "get_file",
          description: "Read file",
          schema_chars: 800,
          annotations: { readOnlyHint: true },
        },
        {
          name: "delete_file",
          description: "Delete file",
          schema_chars: 800,
          annotations: { readOnlyHint: false, destructiveHint: true },
        },
      ],
    });
    const putSpy = vi.spyOn(transport, "putJSON").mockImplementation(async () => {
      serverState = [
        {
          ...serverState[0]!,
          tools: { include: null, exclude: ["delete_file"] },
        },
      ];
      return { ok: true, name: "github", tools: { include: null, exclude: ["delete_file"] } };
    });

    try {
      const { qc } = renderMcpRoute("default");
      expect(await screen.findByText("github")).toBeTruthy();

      // First save transitions Core response from tools: null -> tools: { exclude: [...] }
      fireEvent.click(screen.getByRole("button", { name: /管理已启用工具/ }));
      expect(await screen.findByTestId("mcp-tool-row-delete_file")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "仅保留只读工具" }));
      fireEvent.click(screen.getByRole("button", { name: "保存生效" }));

      // Wait for drawer to close; list must stay rendered without flashing LoadingState
      await waitFor(() => expect(screen.queryByTestId("mcp-tools-drawer")).toBeNull());
      expect(screen.queryByText("正在加载 MCP 服务…")).toBeNull();
      expect(screen.getByText("github")).toBeTruthy();
      await waitFor(() => expect(richFetchCount).toBeGreaterThanOrEqual(1));

      // Now simulate subsequent mutation (e.g. OAuth / Add / Toggle / Delete) adding a server
      // and invalidating ["mcp-servers-full"] only.
      serverState = [
        ...serverState,
        {
          name: "linear",
          transport: "http",
          url: "https://mcp.linear.app/sse",
          args: [],
          env: {},
          enabled: true,
          tools: null,
        },
      ];
      await act(async () => {
        await qc.invalidateQueries({ queryKey: ["mcp-servers-full"] });
      });

      // Rich list MUST refresh automatically and render the newly added "linear" server!
      expect(await screen.findByText("linear")).toBeTruthy();
    } finally {
      fetchSpy.mockRestore();
      postSpy.mockRestore();
      putSpy.mockRestore();
    }
  });

  it("P1-3: clears cached tool summary and filter override when deleting a server", async () => {
    routeMocks.serversByProfile.default = [
      {
        name: "github",
        transport: "http",
        url: "https://api.githubcopilot.com/mcp/",
        args: [],
        env: {},
        enabled: true,
      },
    ];
    routeMocks.removeMcpServer.mockImplementation((_name, opts) => {
      opts?.onSuccess?.();
    });
    const postSpy = vi.spyOn(transport, "postJSON").mockResolvedValue({
      ok: true,
      tools: [
        { name: "get_file", description: "Read", schema_chars: 400, annotations: { readOnlyHint: true } },
        { name: "delete_file", description: "Delete", schema_chars: 400, annotations: { readOnlyHint: false } },
      ],
    });
    const putSpy = vi.spyOn(transport, "putJSON").mockResolvedValue({
      ok: true,
      name: "github",
      tools: { exclude: ["delete_file"] },
    });

    try {
      renderMcpRoute("default");
      fireEvent.click(screen.getByRole("button", { name: /管理已启用工具/ }));
      expect(await screen.findByTestId("mcp-tool-row-delete_file")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "仅保留只读工具" }));
      fireEvent.click(screen.getByRole("button", { name: "保存生效" }));

      expect(
        await screen.findByRole("button", { name: "管理已启用工具（1/2）" }),
      ).toBeTruthy();

      // Delete "github" -> cached summary & filter override must be cleared cleanly
      fireEvent.click(screen.getByRole("button", { name: "删除" }));
      fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

      await waitFor(() => {
        expect(screen.getByRole("button", { name: "管理已启用工具" })).toBeTruthy();
      });
      expect(screen.queryByRole("button", { name: "管理已启用工具（1/2）" })).toBeNull();
    } finally {
      postSpy.mockRestore();
      putSpy.mockRestore();
    }
  });

  it("P2-03: loads /mcp on reload with dict tools in 1 GET, 0 retries, and never flashes empty state", async () => {
    routeMocks.useRealServersFullQuery = true;
    const mcpCalls: string[] = [];
    let sawEmptyState = false;
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes("还没有 MCP 服务")) {
        sawEmptyState = true;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    const fetchSpy = vi
      .spyOn(transport, "fetchJSON")
      .mockImplementation(async (path, _opts, schema) => {
        const strPath = String(path);
        if (strPath.startsWith("/api/mcp/servers")) {
          mcpCalls.push(strPath);
          const raw = {
            servers: [
              {
                name: "github-filtered",
                transport: "http",
                url: "https://api.githubcopilot.com/mcp/",
                args: [],
                env: {},
                enabled: true,
                tools: { include: null, exclude: ["delete_file"] },
              },
            ],
          };
          return schema ? schema.parse(raw) : raw;
        }
        return {};
      });

    try {
      const store = createStore();
      store.set(activeProfileAtom, "default");
      const qc = new QueryClient({
        defaultOptions: { queries: { retry: 2, retryDelay: 10 } },
      });
      render(
        <JotaiProvider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter>
              <ConfirmProvider>
                <McpRoute />
              </ConfirmProvider>
            </MemoryRouter>
          </QueryClientProvider>
        </JotaiProvider>,
      );

      expect(await screen.findByText("github-filtered")).toBeTruthy();
      expect(mcpCalls).toHaveLength(1);
      expect(sawEmptyState).toBe(false);
    } finally {
      observer.disconnect();
      fetchSpy.mockRestore();
    }
  });
});

describe("McpRoute pinning badges, card quick toggle, and profile race isolation (H324)", () => {
  it("loads tools.tool_search config per profile, toggles whole-server direct cleanly with null clear, and preserves sibling entries", async () => {
    routeMocks.serversByProfile.work = [
      {
        name: "github",
        transport: "http",
        url: "https://api.githubcopilot.com/mcp/",
        args: [],
        env: {},
        enabled: true,
      },
      {
        name: "docs.v2",
        transport: "http",
        url: "https://docs.example/mcp",
        args: [],
        env: {},
        enabled: true,
      },
    ];

    let configDoc: Record<string, unknown> = {
      tools: {
        tool_search: {
          exposure: { "docs.v2": "direct", other_srv: "direct" },
          always_load: [
            "todo_list",
            "mcp__github__get_file_contents",
            "mcp__github__create_issue",
          ],
        },
      },
    };

    const fetchSpy = vi
      .spyOn(transport, "fetchJSON")
      .mockImplementation(async (path) => {
        if (String(path).startsWith("/api/config")) {
          return configDoc;
        }
        return { servers: routeMocks.serversByProfile.work };
      });
    const putSpy = vi
      .spyOn(transport, "putJSON")
      .mockImplementation(async (_path, body) => {
        const patch = (body as { config?: Record<string, unknown> })?.config;
        const patchTs = (patch?.tools as Record<string, unknown> | undefined)?.tool_search as
          | Record<string, unknown>
          | undefined;
        if (patchTs?.exposure && typeof patchTs.exposure === "object") {
          const prevTs = (configDoc.tools as Record<string, unknown>).tool_search as Record<
            string,
            unknown
          >;
          configDoc = {
            ...configDoc,
            tools: {
              tool_search: {
                ...prevTs,
                exposure: {
                  ...(prevTs.exposure as Record<string, unknown>),
                  ...(patchTs.exposure as Record<string, unknown>),
                },
              },
            },
          };
        }
        return { ok: true };
      });

    try {
      renderMcpRoute("work");

      // Badges reflect config immediately before any tool probing
      expect((await screen.findByTestId("mcp-card-pin-badge-docs.v2")).textContent).toContain(
        "常驻直调",
      );
      expect(screen.getByTestId("mcp-card-pin-badge-github").textContent).toContain("常驻 2 项");

      // Turn OFF whole-server direct on dotted server name `docs.v2`
      fireEvent.click(screen.getByTestId("mcp-card-pin-toggle-docs.v2"));
      await waitFor(() => {
        expect(putSpy).toHaveBeenCalledWith(
          "/api/config?profile=work",
          {
            config: {
              tools: {
                tool_search: {
                  exposure: { "docs.v2": null },
                },
              },
            },
          },
          expect.anything(),
        );
      });
      await waitFor(() => {
        expect(screen.queryByTestId("mcp-card-pin-badge-docs.v2")).toBeNull();
      });
      expect(screen.getByText(/已取消 docs\.v2 整服务常驻直调/)).toBeTruthy();

      // Turn ON whole-server direct on `github` -> badge switches from 「常驻 2 项」 to 「常驻直调」
      fireEvent.click(screen.getByTestId("mcp-card-pin-toggle-github"));
      await waitFor(() => {
        expect(putSpy).toHaveBeenCalledWith(
          "/api/config?profile=work",
          {
            config: {
              tools: {
                tool_search: {
                  exposure: { github: "direct" },
                },
              },
            },
          },
          expect.anything(),
        );
      });
      await waitFor(() => {
        expect(screen.getByTestId("mcp-card-pin-badge-github").textContent).toContain("常驻直调");
      });
      // Pinning-only toggle does not trigger slow stdio reloadMcp
      expect(routeMocks.reloadMcp).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      putSpy.mockRestore();
    }
  });

  it("ignores stale whole-server pin toggle completion if activeProfile switches mid-flight", async () => {
    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async (path) => {
      if (String(path).startsWith("/api/config")) {
        return { tools: { tool_search: { exposure: {}, always_load: [] } } };
      }
      return { servers: [] };
    });

    let resolveSlowPut!: (val: { ok: boolean }) => void;
    const putSpy = vi.spyOn(transport, "putJSON").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSlowPut = resolve;
        }),
    );

    try {
      const { store } = renderMcpRoute("profile-a");
      const toggleBtn = (await screen.findByTestId("mcp-card-pin-toggle-srv-a")) as HTMLButtonElement;
      await waitFor(() => expect(toggleBtn.disabled).toBe(false));

      fireEvent.click(toggleBtn);
      await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1));

      // Switch to profile-b before profile-a's PUT settles
      await act(async () => {
        store.set(activeProfileAtom, "profile-b");
      });
      expect(await screen.findByText("srv-b")).toBeTruthy();

      await act(async () => {
        resolveSlowPut({ ok: true });
        await Promise.resolve();
      });

      // Profile B must NOT show Profile A's notice or pin badge
      expect(screen.queryByText(/srv-a/)).toBeNull();
      expect(screen.queryByTestId("mcp-card-pin-badge-srv-b")).toBeNull();
    } finally {
      fetchSpy.mockRestore();
      putSpy.mockRestore();
    }
  });

  it("P2-1 & P1-2: disables sibling card pin toggles while one save is in-flight, rejects ok:false responses, and excludes probed claimed wire names from unprobed siblings", async () => {
    routeMocks.serversByProfile.work = [
      {
        name: "my-app",
        transport: "http",
        url: "https://my-app.example/mcp",
        args: [],
        env: {},
        enabled: true,
      },
      {
        name: "my_app",
        transport: "http",
        url: "https://my-underscore.example/mcp",
        args: [],
        env: {},
        enabled: true,
      },
    ];

    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async (path) => {
      if (String(path).startsWith("/api/config")) {
        return {
          tools: {
            tool_search: {
              exposure: {},
              always_load: ["mcp__my_app__ping"],
            },
          },
        };
      }
      return { servers: routeMocks.serversByProfile.work };
    });
    const postSpy = vi.spyOn(transport, "postJSON").mockResolvedValue({
      ok: true,
      tools: [{ name: "ping", description: "Ping", schema_chars: 400 }],
    });

    let resolveFirstPut!: (val: { ok: boolean }) => void;
    const putSpy = vi
      .spyOn(transport, "putJSON")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstPut = resolve;
          }),
      );

    try {
      renderMcpRoute("work");

      // Before probing: my_app (exact unsanitized) gets the 1 badge, my-app gets none (no double-count)
      expect((await screen.findByTestId("mcp-card-pin-badge-my_app")).textContent).toContain(
        "常驻 1 项",
      );
      expect(screen.queryByTestId("mcp-card-pin-badge-my-app")).toBeNull();

      // Open drawer on my-app to probe `ping` -> now my-app claims `mcp__my_app__ping` and unprobed my_app drops it!
      const myAppToggle = screen.getByTestId("mcp-card-pin-toggle-my-app") as HTMLButtonElement;
      const myAppCard = myAppToggle.closest('[class*="card"]') as HTMLElement;
      fireEvent.click(myAppCard.querySelector("button:nth-of-type(2)") as HTMLButtonElement);
      expect(await screen.findByTestId("mcp-tool-row-ping")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));

      await waitFor(() => {
        expect(screen.getByTestId("mcp-card-pin-badge-my-app").textContent).toContain("常驻 1 项");
        expect(screen.queryByTestId("mcp-card-pin-badge-my_app")).toBeNull();
      });

      // Click toggle on my-app -> sibling my_app toggle MUST be disabled while in-flight
      const myUnderscoreToggle = screen.getByTestId(
        "mcp-card-pin-toggle-my_app",
      ) as HTMLButtonElement;
      expect(myUnderscoreToggle.disabled).toBe(false);
      fireEvent.click(myAppToggle);

      await waitFor(() => {
        expect(myUnderscoreToggle.disabled).toBe(true);
      });

      // Resolve with { ok: false } -> MUST show error notice and NOT mark my-app as direct
      await act(async () => {
        resolveFirstPut({ ok: false });
        await Promise.resolve();
      });
      expect(await screen.findByText(/更新 my-app 常驻状态失败/)).toBeTruthy();
      expect(screen.getByTestId("mcp-card-pin-badge-my-app").textContent).toContain("常驻 1 项");
      expect(myUnderscoreToggle.disabled).toBe(false);
    } finally {
      fetchSpy.mockRestore();
      postSpy.mockRestore();
      putSpy.mockRestore();
    }
  });
});
