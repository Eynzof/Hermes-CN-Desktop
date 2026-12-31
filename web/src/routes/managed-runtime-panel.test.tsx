import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ReactDOMServer from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockRuntimeSource: string | undefined;

vi.mock("@/hooks/use-hot-update-backend", () => ({
  useHotUpdateBackend: () => ({
    isPending: false,
    mutateAsync: vi.fn(async () => ({ ok: true, sourceRoot: "D:/core", commit: "deadbeef" })),
  }),
}));

vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({
    data: mockRuntimeSource
      ? { packaged: false, current: { source: mockRuntimeSource } }
      : { packaged: true, current: { source: "bundled" } },
    refetch: vi.fn(),
  }),
}));

vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: vi.fn(async () => true) }),
  useOptionalConfirm: () => ({ confirm: vi.fn(async () => true) }),
}));

vi.mock("@/lib/runtime", () => ({
  runtime: {
    isManaged: () => true,
    isAttached: () => false,
    applyRuntimeControlResult: () => undefined,
    refreshGatewayUrl: async () => "http://127.0.0.1:9120",
    platform: "tauri",
  },
}));

import { ManagedRuntimePanel } from "./managed-runtime-panel";

function stubWindow(overrides: Record<string, unknown> = {}) {
  vi.stubGlobal("window", {
    __HERMES_RUNTIME__: {
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:9120",
      managedRuntimeLifecycleState: "stopped",
      managedRuntimeDesiredState: "stopped",
      backendReady: true,
    },
    hermesDesktop: {
      appUpdateCheck: vi.fn(),
      appUpdateDownload: vi.fn(),
      appUpdatePending: vi.fn(),
      appUpdateInstall: vi.fn(),
      uiCheckUpdate: vi.fn(),
      uiInstallUpdate: vi.fn(),
      uiRollback: vi.fn(),
      getDesktopControlState: vi.fn(),
      hotUpdateBackend: vi.fn(),
    },
    location: { href: "http://localhost:9545/", protocol: "http:" },
    setTimeout,
    ...overrides,
  });
}

describe("ManagedRuntimePanel — decoupled kernel lifecycle panel (H318)", () => {
  beforeEach(() => {
    mockRuntimeSource = undefined;
    stubWindow();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("focuses purely on managed kernel lifecycle and removes all legacy software/UI/source update controls", () => {
    const html = ReactDOMServer.renderToStaticMarkup(<MemoryRouter><ManagedRuntimePanel /></MemoryRouter>);
    expect(html).toContain("内置内核管理");
    expect(html).toContain("软件更新");
    expect(html).not.toContain("更新源设置");
    expect(html).not.toContain("检查桌面应用更新");
    expect(html).not.toContain("下载桌面应用更新");
    expect(html).not.toContain("检查界面更新");
    expect(html).not.toContain("下载界面更新");
    expect(html).not.toContain("回退界面");
    expect(html).not.toContain("热更新内核（开发用）");
  });

  it("shows dev local-source backend hot update button only when runtime source is local-source", () => {
    mockRuntimeSource = "local-source";
    const html = ReactDOMServer.renderToStaticMarkup(<MemoryRouter><ManagedRuntimePanel /></MemoryRouter>);
    expect(html).toContain("热更新内核（开发用）");
  });

  it("exposes 重启网关 when rendered standalone in offline mode with a running managed runtime, without duplicating KernelSection's button online", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // Online (/kernel inside KernelSection): KernelSection already renders its own 重启网关 button.
    stubWindow({
      __HERMES_RUNTIME__: {
        connectionMode: "managed",
        apiBaseUrl: "http://127.0.0.1:9120",
        managedRuntimeLifecycleState: "running",
        managedRuntimeDesiredState: "running",
        backendReady: true,
      },
    });
    const onlineHtml = ReactDOMServer.renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ManagedRuntimePanel />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(onlineHtml).not.toContain("重启网关");

    // Offline standalone (/kernel in OfflineShell): surface 重启网关 directly inside ManagedRuntimePanel.
    stubWindow({
      __HERMES_RUNTIME__: {
        connectionMode: "managed",
        apiBaseUrl: "http://127.0.0.1:9120",
        managedRuntimeLifecycleState: "running",
        managedRuntimeDesiredState: "running",
        backendReady: false,
      },
    });
    const offlineHtml = ReactDOMServer.renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ManagedRuntimePanel />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(offlineHtml).toContain("重启网关");
  });
});
