// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandsCatalogResult, ModelInfo } from "@hermes/protocol";
import { fetchJSON } from "@/lib/transport";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
  newChatProfileAtom,
} from "@/lib/session-profile";
import { forgetLastUsedModel } from "@/lib/last-used-model";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { buildSlashCatalog } from "@/lib/slash-catalog";
import { __resetCommandsCatalogCacheForTests } from "@/hooks/use-commands-catalog";

const mocks = vi.hoisted(() => ({
  activeProfile: "default",
  connectionState: "open" as "open" | "closed",
  getCommandsCatalog: vi.fn(),
  connect: vi.fn(async () => {}),
  createSession: vi.fn(async () => "draft-cold-1"),
  closeSession: vi.fn(async () => {}),
  createAndSendSession: vi.fn<
    (
      payload: { text: string },
      controls: unknown,
      options?: { defaultModel?: { model: string; provider?: string } | null; profile?: string },
    ) => Promise<string>
  >(),
  useRealCommandsCatalog: false,
  catalogCommands: [] as ReturnType<typeof buildSlashCatalog>,
  catalogRaw: undefined as CommandsCatalogResult | null | undefined,
  catalogSynced: undefined as boolean | undefined,
  ensureCatalogSynced: undefined as
    | ((timeoutMs?: number) => Promise<{
        commands: ReturnType<typeof buildSlashCatalog>;
        rawCatalog: CommandsCatalogResult | null;
        synced: boolean;
      }>)
    | undefined,
}));

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connect: mocks.connect,
    connectionState: mocks.connectionState,
    getCommandsCatalog: mocks.getCommandsCatalog,
    getModelOptions: vi.fn(async () => ({
      provider: "openai",
      model: "gpt-5",
      providers: [{ id: "openai", name: "OpenAI", models: ["gpt-5"] }],
    })),
    completePath: vi.fn(async () => ({ items: [] })),
    createSession: mocks.createSession,
    closeSession: mocks.closeSession,
  }),
}));

vi.mock("@/hooks/use-create-and-send-session", () => ({
  useCreateAndSendSession: () => mocks.createAndSendSession,
}));

vi.mock("@/hooks/use-model-options", () => ({
  useModelOptions: () => ({
    data: {
      provider: "openai",
      model: "gpt-5",
      providers: [{ id: "openai", name: "OpenAI", models: ["gpt-5"] }],
    },
  }),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({ data: [], error: null, isError: false, isFetching: false, isLoading: false }),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: () => ({ data: { sessions: [] } }),
}));

vi.mock("@/hooks/use-commands-catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-commands-catalog")>();
  return {
    ...actual,
    useCommandsCatalog: (options?: Parameters<typeof actual.useCommandsCatalog>[0]) =>
      mocks.useRealCommandsCatalog
        ? actual.useCommandsCatalog(options)
        : {
            commands: mocks.catalogCommands,
            rawCatalog: mocks.catalogRaw,
            loading: false,
            synced: mocks.catalogSynced,
            ensureSynced: mocks.ensureCatalogSynced,
          },
  };
});

vi.mock("@/hooks/use-workspace-git-status", () => ({
  listWorkspaceFsEntries: vi.fn(async () => []),
  useWorkspaceGitStatus: () => false,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => mocks.activeProfile,
  useProfiles: () => ({ data: [{ name: "default" }, { name: "work" }] }),
}));

vi.mock("@/lib/route-preload", () => ({
  preloadRoute: vi.fn(),
}));

import { PanelComposer } from "./panel-composer";

const mockFetchJSON = vi.mocked(fetchJSON);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mocks.activeProfile = "default";
  mocks.connectionState = "open";
  mocks.useRealCommandsCatalog = false;
  mocks.getCommandsCatalog.mockReset();
  mocks.catalogCommands = [];
  mocks.catalogRaw = undefined;
  mocks.catalogSynced = undefined;
  mocks.ensureCatalogSynced = undefined;
  getDefaultStore().set(newChatProfileAtom, null);
  __resetCommandsCatalogCacheForTests();
  __resetSessionProfilesForTests();
  __resetUiStoreForTests();
  forgetLastUsedModel();
  window.__HERMES_RUNTIME__ = {
    platform: "web",
    connectionMode: "managed",
    nativeGateway: true,
    currentProfile: "default",
    apiBaseUrl: "http://127.0.0.1:9120",
  } as typeof window.__HERMES_RUNTIME__;
  mocks.createAndSendSession.mockReset().mockResolvedValue("sess-cold-1");
  mockFetchJSON.mockReset();
});

afterEach(() => {
  cleanup();
  getDefaultStore().set(newChatProfileAtom, null);
  __resetCommandsCatalogCacheForTests();
  forgetLastUsedModel();
  __resetUiStoreForTests();
  delete window.__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("H270d RC3-BLK-03 & RC3-MED-01: PanelComposer cold-start slow /api/model/info & unsupported /swarm", () => {
  it("waits for in-flight /api/model/info on first click and submits seamlessly once resolved without duplicate sends", async () => {
    const modelDeferred = createDeferred<ModelInfo>();
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) return modelDeferred.promise as never;
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "冷启动首条消息" } });
    // User clicks Send immediately while /api/model/info is still pending.
    fireEvent.keyDown(input, { key: "Enter" });
    // Double-press while waiting must not trigger a duplicate send.
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.queryByTestId("composer-no-model-hint")).toBeNull();
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();

    // Now /api/model/info arrives with a configured model.
    modelDeferred.resolve({
      model: "gpt-5",
      provider: "openai",
      base_url: null,
      effective_context_length: 128000,
      auto_context_length: 128000,
    } as ModelInfo);

    await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
    expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({
      text: "冷启动首条消息",
    });
    expect(mocks.createAndSendSession.mock.calls[0]?.[2]?.defaultModel).toMatchObject({
      model: "gpt-5",
      provider: "openai",
    });
  });

  it("shows no-model guidance and preserves draft when slow /api/model/info resolves unconfigured", async () => {
    const modelDeferred = createDeferred<ModelInfo>();
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) return modelDeferred.promise as never;
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "未配置模型的消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByTestId("composer-no-model-hint")).toBeNull();

    modelDeferred.resolve({
      model: "",
      provider: "",
      effective_context_length: 0,
    });

    await waitFor(() => {
      expect(screen.getByTestId("composer-no-model-hint")).toBeTruthy();
    });
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
    expect(input.value).toBe("未配置模型的消息");
  });

  it("cancels cleanly if active profile switches while awaiting slow /api/model/info", async () => {
    const modelDeferred = createDeferred<ModelInfo>();
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) return modelDeferred.promise as never;
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "切档案取消测试" } });
    fireEvent.keyDown(input, { key: "Enter" });

    advanceProfileSwitchGeneration();
    modelDeferred.resolve({
      model: "gpt-5",
      provider: "openai",
      effective_context_length: 128000,
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
  });

  it("RC3-MED-01: locally intercepts /swarm on on old kernels without creating a session or calling the model", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });
    // Old kernel catalog (no swarm/zerg entries)
    mocks.catalogCommands = buildSlashCatalog(
      {
        pairs: [["/new", "Start new"], ["/status", "Status"]],
        sub: {},
        canon: {},
        commands: { "/new": { desktop: null, slash_exec: true }, "/status": { desktop: null, slash_exec: true } },
        categories: [{ name: "Session", pairs: [["/new", "Start new"], ["/status", "Status"]] }],
        skills: {},
        skill_count: 0,
        warning: "",
        plugin_discovery_error: "",
        plugin_commands: {},
        plugin_busy_commands: [],
        retired: {},
      },
      { skillsAvailable: true, includeSessionCommands: false },
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(qc.getQueryData(["model-info", "default"])).toBeTruthy();
    });

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByText("当前内核暂不支持蜂群模式，升级内核后可用。")).toBeTruthy();
    });
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
  });
});

const OLD_KERNEL_REMOTE_CATALOG: CommandsCatalogResult = {
  pairs: [["/new", "Start new"], ["/status", "Status"]],
  sub: {},
  canon: {},
  commands: { "/new": { desktop: null, slash_exec: true }, "/status": { desktop: null, slash_exec: true } },
  categories: [{ name: "Session", pairs: [["/new", "Start new"], ["/status", "Status"]] }],
  skills: {},
  skill_count: 0,
  warning: "",
  plugin_discovery_error: "",
  plugin_commands: {},
  plugin_busy_commands: [],
  retired: {},
};

const NEW_KERNEL_REMOTE_CATALOG: CommandsCatalogResult = {
  pairs: [
    ["/new", "Start new"],
    ["/swarm", "Swarm mode"],
    ["/zerg", "Zerg mode"],
  ],
  sub: {},
  canon: { "/sw": "/swarm" },
  commands: {
    "/new": { desktop: null, slash_exec: true },
    "/swarm": { desktop: null, slash_exec: true },
    "/zerg": { desktop: null, slash_exec: true },
  },
  categories: [
    {
      name: "Session",
      pairs: [
        ["/new", "Start new"],
        ["/swarm", "Swarm mode"],
        ["/zerg", "Zerg mode"],
      ],
    },
  ],
  skills: {},
  skill_count: 0,
  warning: "",
  plugin_discovery_error: "",
  plugin_commands: {},
  plugin_busy_commands: [],
  retired: {},
};

describe("H278 RC4 edge cases: cold-start /swarm race & exhausted /api/model/info 500 in-place retry", () => {
  it("edge 1a: waits for initial commands.catalog sync on cold-start /swarm on and locally intercepts on old kernel without sending to model", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    // Cold start before first commands.catalog finishes: static fallback catalog contains swarm/zerg.
    mocks.catalogCommands = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
    mocks.catalogRaw = null;
    mocks.catalogSynced = false;
    const syncDeferred = createDeferred<{
      commands: ReturnType<typeof buildSlashCatalog>;
      rawCatalog: CommandsCatalogResult | null;
      synced: boolean;
    }>();
    const ensureSpy = vi.fn(() => syncDeferred.promise);
    mocks.ensureCatalogSynced = ensureSpy;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });
    // Rapid second Enter during sync wait must not spawn a duplicate sync or send.
    fireEvent.keyDown(input, { key: "Enter" });

    expect(ensureSpy).toHaveBeenCalledTimes(1);
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();

    syncDeferred.resolve({
      commands: buildSlashCatalog(OLD_KERNEL_REMOTE_CATALOG, { skillsAvailable: true, includeSessionCommands: false }),
      rawCatalog: OLD_KERNEL_REMOTE_CATALOG,
      synced: true,
    });

    await waitFor(() => {
      expect(screen.getByTestId("composer-unsupported-swarm-hint")).toBeTruthy();
    });
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
  });

  it("edge 1b: conservatively intercepts /zerg and /sw locally if initial commands.catalog sync times out or fails", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const fallbackCatalog = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
    mocks.catalogCommands = fallbackCatalog;
    mocks.catalogRaw = null;
    mocks.catalogSynced = false;
    mocks.ensureCatalogSynced = vi.fn(async () => ({
      commands: fallbackCatalog,
      rawCatalog: null,
      synced: false,
    }));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/sw on" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByTestId("composer-unsupported-swarm-hint")).toBeTruthy();
    });
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
  });

  it("edge 1c: allows /swarm on normally once cold-start commands.catalog confirms new kernel support", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    mocks.catalogCommands = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
    mocks.catalogRaw = null;
    mocks.catalogSynced = false;
    const ensureSpy = vi.fn(async () => ({
      commands: buildSlashCatalog(NEW_KERNEL_REMOTE_CATALOG, { skillsAvailable: true, includeSessionCommands: false }),
      rawCatalog: NEW_KERNEL_REMOTE_CATALOG,
      synced: true,
    }));
    mocks.ensureCatalogSynced = ensureSpy;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
    expect(ensureSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("composer-unsupported-swarm-hint")).toBeNull();
    expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({ text: "/swarm on" });
  });

  it.each(["/swap 1 2", "/switch theme", "/swift build", "/swagger docs"])(
    "edge 1d: never blocks or delays word-boundary negative control %s while commands.catalog is unsynced",
    async (text) => {
      mockFetchJSON.mockImplementation(async (path: string) => {
        if (path.startsWith("/api/model/info")) {
          return { model: "gpt-5", provider: "openai", base_url: null } as never;
        }
        if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
        throw new Error(`unexpected ${path}`);
      });

      mocks.catalogCommands = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
      mocks.catalogRaw = null;
      mocks.catalogSynced = false;
      const ensureSpy = vi.fn(async () => ({
        commands: mocks.catalogCommands,
        rawCatalog: null,
        synced: false,
      }));
      mocks.ensureCatalogSynced = ensureSpy;

      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/"]}>
            <PanelComposer />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

      const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: "Enter" });

      await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
      expect(ensureSpy).not.toHaveBeenCalled();
      expect(screen.queryByTestId("composer-unsupported-swarm-hint")).toBeNull();
      expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({ text });
    },
  );

  it("edge 2: triggers refetchModelInfo on click after 3 consecutive HTTP 500s — keeps draft & unlocks if still failing, and submits seamlessly once recovered", async () => {
    let modelInfoAttempts = 0;
    let modelInfoShouldSucceed = false;
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        modelInfoAttempts += 1;
        if (!modelInfoShouldSucceed) {
          throw new Error("HTTP 500 Internal Server Error");
        }
        return {
          model: "gpt-5",
          provider: "openai",
          base_url: null,
          effective_context_length: 128000,
          auto_context_length: 128000,
        } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    // Mirror production QueryClient retry=2 (1 initial + 2 retries = 3 consecutive 500s).
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: 2, retryDelay: 0 } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Wait for initial mount to exhaust all 3 attempts and settle in error state.
    await waitFor(() => {
      const state = qc.getQueryState(["model-info", "default"]);
      expect(state?.status).toBe("error");
      expect(modelInfoAttempts).toBe(3);
    });

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "500 恢复后原地重发" } });

    // Click Send while endpoint is still returning 500 -> triggers refetch, preserves draft, unlocks input, shows clear hint.
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByTestId("composer-model-info-error-hint")).toBeTruthy();
    });
    expect(modelInfoAttempts).toBeGreaterThan(3);
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
    expect(input.value).toBe("500 恢复后原地重发");
    expect(input.disabled).toBe(false);

    // Now /api/model/info recovers -> clicking Send in place refetches & submits draft seamlessly!
    const attemptsBeforeRecovery = modelInfoAttempts;
    modelInfoShouldSucceed = true;
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
    expect(modelInfoAttempts).toBe(attemptsBeforeRecovery + 1);
    expect(screen.queryByTestId("composer-model-info-error-hint")).toBeNull();
    expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({
      text: "500 恢复后原地重发",
    });
    expect(mocks.createAndSendSession.mock.calls[0]?.[2]?.defaultModel).toMatchObject({
      model: "gpt-5",
      provider: "openai",
    });
  });

  it("edge 2b: shows no-model guidance and preserves draft if refetchModelInfo recovers with an unconfigured empty model", async () => {
    let attempts = 0;
    let recovered = false;
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        attempts += 1;
        if (!recovered) throw new Error("HTTP 500 Internal Server Error");
        return { model: "", provider: "", effective_context_length: 0 } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: 2, retryDelay: 0 } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(qc.getQueryState(["model-info", "default"])?.status).toBe("error");
      expect(attempts).toBe(3);
    });

    recovered = true;
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "未配模型草稿" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByTestId("composer-no-model-hint")).toBeTruthy();
      expect(attempts).toBe(4);
    });
    expect(screen.queryByTestId("composer-model-info-error-hint")).toBeNull();
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
    expect(input.value).toBe("未配模型草稿");
    expect(input.disabled).toBe(false);
  });

  it("P1-1 end-to-end: transient commands.catalog reject -> closed/open reconnect self-heals immediately so /swarm on submits without 60s lockout", async () => {
    mocks.useRealCommandsCatalog = true;
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const firstCatalogDeferred = createDeferred<CommandsCatalogResult>();
    mocks.getCommandsCatalog
      .mockImplementationOnce(() => firstCatalogDeferred.promise)
      .mockResolvedValueOnce(NEW_KERNEL_REMOTE_CATALOG);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderTree = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(renderTree());

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());
    await waitFor(() => expect(mocks.getCommandsCatalog).toHaveBeenCalledTimes(1));

    // First send while initial commands.catalog rejects with transient disconnect error -> conservatively intercepted.
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });
    firstCatalogDeferred.reject(new Error("WebSocket disconnected"));

    await waitFor(() => {
      expect(screen.getByTestId("composer-unsupported-swarm-hint")).toBeTruthy();
    });
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();

    // Gateway disconnects and reconnects (closed -> open) -> must re-probe immediately without 60s lockout.
    mocks.connectionState = "closed";
    rerender(renderTree());
    mocks.connectionState = "open";
    rerender(renderTree());

    await waitFor(() => expect(mocks.getCommandsCatalog).toHaveBeenCalledTimes(2));

    // User immediately submits /swarm on again -> succeeds and calls createAndSendSession!
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("composer-unsupported-swarm-hint")).toBeNull();
    expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({ text: "/swarm on" });
  });

  it("P1-2a: switching NewChatProfilePicker from default to work while ensureSynced is pending aborts stale default send", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const fallbackCatalog = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
    mocks.catalogCommands = fallbackCatalog;
    mocks.catalogRaw = null;
    mocks.catalogSynced = false;

    const firstDefaultDeferred = createDeferred<{
      commands: ReturnType<typeof buildSlashCatalog>;
      rawCatalog: CommandsCatalogResult | null;
      synced: boolean;
    }>();
    mocks.ensureCatalogSynced = vi.fn(() => firstDefaultDeferred.promise);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

    // Submit /swarm on targeting default while ensureSynced is pending.
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.ensureCatalogSynced).toHaveBeenCalledTimes(1);

    // Switch NewChatProfilePicker from default -> work BEFORE default's ensureSynced resolves.
    fireEvent.click(screen.getByRole("button", { name: "新对话发给档案 default，点击更换" }));
    fireEvent.click(screen.getByRole("button", { name: /work/ }));
    expect(screen.getByRole("button", { name: "新对话发给档案 work，点击更换" })).toBeTruthy();

    // Stale default ensureSynced resolves with NEW_KERNEL_REMOTE_CATALOG -> MUST NOT send to default!
    firstDefaultDeferred.resolve({
      commands: buildSlashCatalog(NEW_KERNEL_REMOTE_CATALOG, { skillsAvailable: true, includeSessionCommands: false }),
      rawCatalog: NEW_KERNEL_REMOTE_CATALOG,
      synced: true,
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("composer-unsupported-swarm-hint")).toBeNull();
  });

  it("P1-2b: switching NewChatProfilePicker from default to work prevents stale unsupported-swarm banner from leaking onto work and clears existing banners", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    const fallbackCatalog = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
    mocks.catalogCommands = fallbackCatalog;
    mocks.catalogRaw = null;
    mocks.catalogSynced = false;

    const staleOldDeferred = createDeferred<{
      commands: ReturnType<typeof buildSlashCatalog>;
      rawCatalog: CommandsCatalogResult | null;
      synced: boolean;
    }>();
    mocks.ensureCatalogSynced = vi.fn(() => staleOldDeferred.promise);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.ensureCatalogSynced).toHaveBeenCalledTimes(1);

    // Switch default -> work while default's ensureSynced is pending.
    fireEvent.click(screen.getByRole("button", { name: "新对话发给档案 default，点击更换" }));
    fireEvent.click(screen.getByRole("button", { name: /work/ }));
    expect(screen.getByRole("button", { name: "新对话发给档案 work，点击更换" })).toBeTruthy();

    // Stale default ensureSynced resolves with OLD_KERNEL_REMOTE_CATALOG -> banner MUST NOT leak onto work!
    staleOldDeferred.resolve({
      commands: buildSlashCatalog(OLD_KERNEL_REMOTE_CATALOG, { skillsAvailable: true, includeSessionCommands: false }),
      rawCatalog: OLD_KERNEL_REMOTE_CATALOG,
      synced: true,
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(mocks.createAndSendSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("composer-unsupported-swarm-hint")).toBeNull();
  });

  it("P1-2c: clears existing unsupported-swarm banner immediately when switching NewChatProfilePicker to another profile", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/model/info")) {
        return { model: "gpt-5", provider: "openai", base_url: null } as never;
      }
      if (path.startsWith("/api/config")) return { agent: { reasoning_effort: "low" } } as never;
      throw new Error(`unexpected ${path}`);
    });

    mocks.catalogCommands = buildSlashCatalog(OLD_KERNEL_REMOTE_CATALOG, {
      skillsAvailable: true,
      includeSessionCommands: false,
    });
    mocks.catalogRaw = OLD_KERNEL_REMOTE_CATALOG;
    mocks.catalogSynced = true;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <PanelComposer />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(qc.getQueryData(["model-info", "default"])).toBeTruthy());

    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(input, { target: { value: "/swarm on" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(screen.getByTestId("composer-unsupported-swarm-hint")).toBeTruthy();
    });

    // Switch NewChatProfilePicker from default -> work: stale banner clears immediately.
    fireEvent.click(screen.getByRole("button", { name: "新对话发给档案 default，点击更换" }));
    fireEvent.click(screen.getByRole("button", { name: /work/ }));
    expect(screen.queryByTestId("composer-unsupported-swarm-hint")).toBeNull();
  });
});
