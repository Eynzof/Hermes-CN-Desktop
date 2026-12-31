// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";

import { HttpError } from "@/lib/http-error";

const mocks = vi.hoisted(() => ({
  active: "",
  locked: false,
  dynamicRefetch: vi.fn().mockResolvedValue({}),
  providersRefetch: vi.fn().mockResolvedValue({ data: { active: "", options: [] } }),
  confirm: vi.fn().mockResolvedValue(true),
  wikiPluginInstalled: true,
  providersError: null as unknown,
  statusError: null as unknown,
  configError: null as unknown,
  providerInstalled: true,
  openExternalUrl: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
}));

vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: mocks.confirm, prompt: vi.fn() }),
}));

vi.mock("@/lib/ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ui-store")>();
  return {
    ...actual,
    isProfileAuthorityLocked: () => mocks.locked,
  };
});

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  isHttpStatus: (err: unknown, status: number) =>
    typeof err === "object" && err !== null && (err as { status?: number }).status === status,
  raceAbort: vi.fn(),
}));

vi.mock("@/hooks/use-memory", () => ({
  VISIBLE_MEMORY_PROVIDERS: ["openviking", "hindsight"],
  useMemoryProviders: () => ({
    data: mocks.providersError
      ? undefined
      : {
          active: mocks.active,
          options: mocks.providerInstalled
            ? [
                { name: "openviking", available: true, configured: false },
                { name: "wander_memory_core", available: true, configured: true },
              ]
            : [{ name: "openviking", available: true, configured: false }],
        },
    error: mocks.providersError,
    isError: Boolean(mocks.providersError),
    isSuccess: !mocks.providersError,
    isFetching: false,
    isLoading: false,
    refetch: mocks.providersRefetch,
  }),
  useMemoryProviderStatus: (provider: string) => ({
    data:
      provider === "wander_memory_core" && !mocks.statusError
        ? {
            provider: "wander_memory_core",
            active: mocks.active === "wander_memory_core",
            configured: true,
            reachable: true,
            healthy: mocks.active === "wander_memory_core",
            endpoint: "sqlite://local_store/memory.db",
            console_url: "",
            version: "0.2.0",
            checked_at: "2026-12-30T08:00:00Z",
            error: "",
            details: null,
          }
        : undefined,
    error: provider === "wander_memory_core" ? mocks.statusError : null,
    isError: provider === "wander_memory_core" && Boolean(mocks.statusError),
    isFetching: false,
    isLoading: false,
    refetch: provider === "wander_memory_core" ? mocks.dynamicRefetch : vi.fn().mockResolvedValue({}),
  }),
  useMemoryProviderConfig: () => ({
    data: mocks.configError
      ? undefined
      : {
          name: "wander_memory_core",
          label: "个人记忆星图（Wander Memory）",
          fields: [],
          setup: { dependencies_installed: true },
        },
    error: mocks.configError,
    isError: Boolean(mocks.configError),
    isFetching: false,
    isLoading: false,
    refetch: vi.fn().mockResolvedValue({}),
  }),
  useSaveMemoryProviderConfig: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSetupMemoryProvider: () => ({ data: undefined, isPending: false, mutateAsync: vi.fn() }),
  useSetMemoryProvider: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => ["openviking", "hindsight"],
}));

vi.mock("@/hooks/use-wiki-memory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-wiki-memory")>();
  return {
    ...actual,
    useWikiMemoryAvailability: () => ({
      enabled: mocks.active === "wander_memory_core",
      providerActive: mocks.active === "wander_memory_core",
      wikiPluginEnabled: false,
      wikiPluginInstalled: mocks.wikiPluginInstalled,
      enabledPlugins: ["stale"],
    }),
  };
});

import { MemoryBackendsPanel } from "./memory-backends-panel";
import { MemoryProviderStatus } from "./memory-provider-status";

const mockFetchJSON = vi.mocked(fetchJSON);
const mockPostJSON = vi.mocked(postJSON);
const mockPutJSON = vi.mocked(putJSON);

beforeEach(() => {
  mocks.active = "";
  mocks.locked = false;
  mocks.wikiPluginInstalled = false;
  mocks.providersError = null;
  mocks.statusError = null;
  mocks.configError = null;
  mocks.providerInstalled = true;
  mocks.openExternalUrl.mockReset().mockResolvedValue(true);
  mocks.confirm.mockReset().mockResolvedValue(true);
  mocks.dynamicRefetch.mockReset().mockResolvedValue({});
  mocks.providersRefetch.mockReset().mockResolvedValue({ data: { active: "", options: [] } });
  mockFetchJSON.mockReset().mockImplementation(async (url: string) => {
    if (String(url).startsWith("/api/dashboard/plugins/hub")) {
      return { plugins: [{ name: "wander_wiki" }] } as never;
    }
    if (String(url).startsWith("/api/memory")) {
      return {
        active: mocks.active,
        providers: [{ name: "wander_memory_core", available: true, configured: true }],
      } as never;
    }
    return { plugins: { enabled: ["kanban", "mcp_extra"] } } as never;
  });
  mockPostJSON.mockReset().mockResolvedValue({ ok: true, provider: "" } as never);
  mockPutJSON.mockReset().mockResolvedValue({ ok: true });
});

afterEach(cleanup);

describe("MemoryBackendsPanel dynamic graph-memory provider", () => {
  it("merges live plugins.enabled on activation and rejects when profile authority is locked", async () => {
    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="wander_memory_core" />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "设为当前" }));
    await waitFor(() =>
      expect(mockPutJSON).toHaveBeenCalledWith(
        "/api/config",
        {
          config: {
            memory: {
              provider: "wander_memory_core",
              memory_enabled: false,
              user_profile_enabled: false,
            },
            plugins: { enabled: ["kanban", "mcp_extra", "wander_wiki"] },
          },
        },
        expect.anything(),
      ),
    );

    mockPutJSON.mockClear();
    mocks.locked = true;
    fireEvent.click(screen.getByRole("button", { name: "设为当前" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBeTruthy();
    expect(mockPutJSON).not.toHaveBeenCalled();
  });

  it("BLK-03: always merges wander_wiki from live hub on fast-click and fails closed when hub fetch fails", async () => {
    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="wander_memory_core" />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "设为当前" }));
    await waitFor(() =>
      expect(mockPutJSON).toHaveBeenCalledWith(
        "/api/config",
        {
          config: {
            memory: {
              provider: "wander_memory_core",
              memory_enabled: false,
              user_profile_enabled: false,
            },
            plugins: { enabled: ["kanban", "mcp_extra", "wander_wiki"] },
          },
        },
        expect.anything(),
      ),
    );

    mockPutJSON.mockClear();
    mockFetchJSON.mockImplementation(async (url: string) => {
      if (String(url).startsWith("/api/dashboard/plugins/hub")) {
        throw new Error("hub timeout");
      }
      if (String(url).startsWith("/api/memory")) {
        return {
          active: "",
          providers: [{ name: "wander_memory_core", available: true, configured: true }],
        } as never;
      }
      return { plugins: { enabled: ["kanban", "mcp_extra"] } } as never;
    });
    fireEvent.click(screen.getByRole("button", { name: "设为当前" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("hub timeout");
    expect(mockPutJSON).not.toHaveBeenCalled();
  });

  it("P0-5 & P2: hides local sqlite:// file paths behind neutral label and sanitizes raw Python status.error", () => {
    render(
      <MemoryProviderStatus
        provider="wander_memory_core"
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
        status={{
          provider: "wander_memory_core",
          active: true,
          configured: true,
          reachable: false,
          healthy: false,
          endpoint: "sqlite://wander_memory/internal.db",
          console_url: "",
          version: "0.2.0",
          checked_at: "2026-12-30T08:00:00Z",
          error: "sqlite3.OperationalError: unable to open database file /Users/test/internal.db",
          details: {
            kind: "custom",
            mode: "local_sqlite",
            degraded_reason: "uninitialized",
            ready_for_session: false,
          },
        }}
      />,
    );

    expect(screen.getByText("本机隔离存储")).toBeTruthy();
    expect(screen.queryByText(/sqlite:\/\/|internal\.db|OperationalError/i)).toBeNull();
    expect(screen.getByText("暂时连不上这个服务，请检查服务状态或本地目录权限。")).toBeTruthy();

    // P1-6: CJK path and JSON strings in status.error must NEVER pass through verbatim for local graph provider
    for (const leaked of ["读取失败 /tmp/私人目录/notes.txt", '{"error":"私人信息"}']) {
      cleanup();
      render(
        <MemoryProviderStatus
          provider="wander_memory_core"
          loading={false}
          refreshing={false}
          onRefresh={vi.fn()}
          status={{
            provider: "wander_memory_core",
            active: true,
            configured: true,
            reachable: false,
            healthy: false,
            endpoint: "sqlite://wander_memory/internal.db",
            console_url: "",
            version: "0.2.0",
            checked_at: "2026-12-30T08:00:00Z",
            error: leaked,
            details: { kind: "custom", mode: "local_sqlite" },
          }}
        />,
      );
      expect(screen.queryByText(leaked)).toBeNull();
      expect(screen.queryByText(/私人目录|私人信息/)).toBeNull();
    }

    // R3 P1-2: Generic external providers must redact arbitrary POSIX/Windows/UNC paths while keeping safe Chinese notices
    for (const leaked of [
      "无法打开 /var/lib/hermes/secret.conf",
      "挂载卷 /Volumes/PrivateVault/index 异常",
      "配置 C:\\Users\\Admin\\key.pem 无效",
      "读取 C:/ProgramData/hermes/token 失败",
      "无法访问 ~/Library/Private/store",
      "共享目录 \\\\corp-nas\\secrets 不可达",
    ]) {
      cleanup();
      render(
        <MemoryProviderStatus
          provider="openviking"
          loading={false}
          refreshing={false}
          onRefresh={vi.fn()}
          status={{
            provider: "openviking",
            active: true,
            configured: true,
            reachable: false,
            healthy: false,
            endpoint: "http://127.0.0.1:8080",
            console_url: "",
            version: "1.0.0",
            checked_at: "2026-12-30T08:00:00Z",
            error: leaked,
            details: null,
          }}
        />,
      );
      expect(screen.queryByText(leaked)).toBeNull();
      expect(screen.getByText("暂时连不上这个服务，请检查服务状态或本地目录权限。")).toBeTruthy();
    }

    cleanup();
    render(
      <MemoryProviderStatus
        provider="openviking"
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
        status={{
          provider: "openviking",
          active: true,
          configured: true,
          reachable: false,
          healthy: false,
          endpoint: "http://127.0.0.1:8080",
          console_url: "",
          version: "1.0.0",
          checked_at: "2026-12-30T08:00:00Z",
          error: "认证令牌已过期，请检查代理/网络后重新授权。",
          details: null,
        }}
      />,
    );
    expect(screen.getByText("认证令牌已过期，请检查代理/网络后重新授权。")).toBeTruthy();
  });

  it("P2-03: renders calm localized pending-bind state for active local SQLite wander_memory_core", () => {
    render(
      <MemoryProviderStatus
        provider="wander_memory_core"
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
        status={{
          provider: "wander_memory_core",
          active: true,
          configured: false,
          reachable: false,
          healthy: false,
          endpoint: "",
          console_url: "",
          version: "0.2.0",
          checked_at: "2026-12-30T08:00:00Z",
          error: "",
          details: {
            kind: "custom",
            mode: "local_sqlite",
            initialized: false,
            primary: false,
            ready_for_session: false,
            degraded_reason: "host_restarted_unbound",
          },
        }}
      />,
    );

    expect(screen.getByText("已启用 · 待会话挂载")).toBeTruthy();
    expect(screen.getByText("本机隔离存储")).toBeTruthy();
    expect(screen.getByText("存储模式")).toBeTruthy();
    expect(screen.getByText("本地 SQLite")).toBeTruthy();
    expect(screen.getByTestId("memory-pending-bind-notice")).toBeTruthy();
  });

  it("shows live dynamic status on /memconfig header and refreshes it via 刷新全部", async () => {
    mocks.active = "wander_memory_core";
    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="config" />
      </MemoryRouter>,
    );

    expect(screen.getAllByText("个人记忆星图（Wander Memory）").length).toBeGreaterThanOrEqual(2);
    const summaryLabel = screen.getByText("总体状态").parentElement;
    expect(summaryLabel?.textContent).toContain("当前启用");
    expect(screen.getByTestId("memconfig-open-wiki-link").getAttribute("href")).toBe("/wiki");
    fireEvent.click(screen.getByRole("button", { name: "刷新全部" }));
    expect(mocks.dynamicRefetch).toHaveBeenCalledTimes(1);
  });

  it("renders WanderMemoryIntroCard with official URL button and replaces 404 red error bars with calm not-installed guidance", () => {
    mocks.providerInstalled = false;
    mocks.statusError = new HttpError({
      status: 404,
      method: "GET",
      path: "/api/memory/providers/wander_memory_core/status",
    });
    mocks.configError = new HttpError({
      status: 404,
      method: "GET",
      path: "/api/memory/providers/wander_memory_core/config",
    });

    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="wander_memory_core" />
      </MemoryRouter>,
    );

    expect(screen.getByText("个人记忆星图（Wander Memory）")).toBeTruthy();
    expect(screen.getByTestId("wander-memory-intro-card")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看功能与性能评测" }));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://hermesagent.org.cn/wander-memory");

    // Friendly status notice replaces harsh 404 / "配置读取失败" red error bars.
    expect(screen.getByText("未安装")).toBeTruthy();
    expect(screen.getByTestId("wander-memory-not-installed-notice").textContent).toContain(
      "尚未检测到记忆星图",
    );
    expect(screen.queryByText(/找不到对应资源/)).toBeNull();
    expect(screen.queryByText(/配置读取失败/)).toBeNull();
  });

  it("never masks real 500/401/timeout errors as not-installed even when provider is absent from /api/memory list", () => {
    const realErrors: Array<{ label: string; error: unknown }> = [
      {
        label: "HTTP 500",
        error: new HttpError({
          status: 500,
          method: "GET",
          path: "/api/memory/providers/wander_memory_core/status",
          rawBody: '{"detail":"internal error"}',
        }),
      },
      {
        label: "HTTP 401",
        error: new HttpError({
          status: 401,
          method: "GET",
          path: "/api/memory/providers/wander_memory_core/status",
          rawBody: '{"detail":"unauthorized"}',
        }),
      },
      {
        label: "network timeout",
        error: Object.assign(new Error("Request timed out"), { name: "TimeoutError" }),
      },
    ];

    for (const { label, error } of realErrors) {
      cleanup();
      mocks.providerInstalled = false;
      mocks.providersError = null;
      mocks.statusError = error;
      mocks.configError = error;

      render(
        <MemoryRouter>
          <MemoryBackendsPanel view="wander_memory_core" />
        </MemoryRouter>,
      );

      expect(screen.queryByText("未安装"), label).toBeNull();
      expect(screen.queryByTestId("wander-memory-not-installed-notice"), label).toBeNull();
      expect(screen.queryByTestId("wander-memory-config-not-installed-notice"), label).toBeNull();
      expect(screen.getByText("运行异常"), label).toBeTruthy();
      expect(screen.getByTestId("memory-status-error").getAttribute("role"), label).toBe("alert");
      expect(screen.getByTestId("memory-config-error").getAttribute("role"), label).toBe("alert");
      expect(screen.getByTestId("memory-config-error").textContent, label).toContain("配置读取失败");
    }
  });

  it("decouples status=404 + config=500 and status=500 + config=404 so real server errors are never swallowed", () => {
    const err404Status = new HttpError({
      status: 404,
      method: "GET",
      path: "/api/memory/providers/wander_memory_core/status",
    });
    const err404Config = new HttpError({
      status: 404,
      method: "GET",
      path: "/api/memory/providers/wander_memory_core/config",
    });
    const err500Status = new HttpError({
      status: 500,
      method: "GET",
      path: "/api/memory/providers/wander_memory_core/status",
    });
    const err500Config = new HttpError({
      status: 500,
      method: "GET",
      path: "/api/memory/providers/wander_memory_core/config",
    });

    // Case A: status=404 + config=500 (both when listed and unlisted)
    for (const providerInstalled of [false, true]) {
      cleanup();
      mocks.providerInstalled = providerInstalled;
      mocks.statusError = err404Status;
      mocks.configError = err500Config;

      render(
        <MemoryRouter>
          <MemoryBackendsPanel view="wander_memory_core" />
        </MemoryRouter>,
      );

      expect(screen.getByTestId("wander-memory-not-installed-notice")).toBeTruthy();
      expect(screen.queryByTestId("memory-status-error")).toBeNull();
      const configErr = screen.getByTestId("memory-config-error");
      expect(configErr.getAttribute("role")).toBe("alert");
      expect(configErr.textContent).toContain("配置读取失败");
    }

    // Case B: status=500 + config=404 (both when listed and unlisted)
    for (const providerInstalled of [false, true]) {
      cleanup();
      mocks.providerInstalled = providerInstalled;
      mocks.statusError = err500Status;
      mocks.configError = err404Config;

      render(
        <MemoryRouter>
          <MemoryBackendsPanel view="wander_memory_core" />
        </MemoryRouter>,
      );

      expect(screen.queryByText("未安装")).toBeNull();
      expect(screen.queryByTestId("wander-memory-not-installed-notice")).toBeNull();
      const statusErr = screen.getByTestId("memory-status-error");
      expect(statusErr.getAttribute("role")).toBe("alert");
      expect(statusErr.textContent).toContain("运行状态读取失败");
      expect(screen.getByTestId("wander-memory-config-not-installed-notice")).toBeTruthy();
    }

    // Case C: providers=500 + status=404 + config=404 keeps providers error alert visible
    cleanup();
    mocks.providerInstalled = false;
    mocks.providersError = new HttpError({
      status: 500,
      method: "GET",
      path: "/api/memory",
    });
    mocks.statusError = err404Status;
    mocks.configError = err404Config;

    render(
      <MemoryRouter>
        <MemoryBackendsPanel view="wander_memory_core" />
      </MemoryRouter>,
    );

    const alerts = screen.getAllByRole("alert");
    expect(alerts.some((el) => el.textContent?.includes("记忆后端列表读取失败"))).toBe(true);
  });

  it("keeps provider detail header actions horizontal without link underline and aligns notice/error margins", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/memory/memory-backends.module.css"),
      "utf8",
    );

    expect(css).toContain(".detailHeader > div:not(.detailHeaderActions)");
    expect(css).not.toMatch(/\.detailHeader\s*>\s*div\s*,/);
    expect(css).toMatch(/\.detailHeaderActions\s*\{[^}]*flex-direction:\s*row;/);
    expect(css).toMatch(/\.detailHeaderActions\s*\{[^}]*justify-content:\s*flex-end;/);
    expect(css).toMatch(/@media\s*\(max-width:\s*820px\)[\s\S]*\.detailHeaderActions\s*\{[^}]*justify-content:\s*flex-start;/);
    expect(css).toMatch(/a\.stateBadge\s*\{[^}]*text-decoration:\s*none;/);
    expect(css).toMatch(/:is\(\.statusSection,\s*\.configSection\)[\s\S]*margin-inline:\s*0;/);
    expect(css).toMatch(/\.backendDetail\s*>\s*\.inlineError[\s\S]*margin:\s*16px;/);
  });
});
