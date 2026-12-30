// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelInfo } from "@hermes/protocol";
import { fetchJSON } from "@/lib/transport";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
} from "@/lib/session-profile";
import { forgetLastUsedModel } from "@/lib/last-used-model";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { buildSlashCatalog } from "@/lib/slash-catalog";

const mocks = vi.hoisted(() => ({
  activeProfile: "default",
  connect: vi.fn(async () => {}),
  createSession: vi.fn(async () => "draft-cold-1"),
  closeSession: vi.fn(async () => {}),
  createAndSendSession: vi.fn<
    (
      payload: { text: string },
      controls: unknown,
      options?: { defaultModel?: { model: string; provider?: string } | null },
    ) => Promise<string>
  >(),
  catalogCommands: [] as ReturnType<typeof buildSlashCatalog>,
}));

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connect: mocks.connect,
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

vi.mock("@/hooks/use-commands-catalog", () => ({
  useCommandsCatalog: () => ({ commands: mocks.catalogCommands, loading: false }),
}));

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
  mocks.catalogCommands = [];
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
