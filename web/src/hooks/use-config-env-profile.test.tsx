// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { cleanup, renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { getDefaultStore } from "jotai";
import { activeProfileAtom } from "@/stores/ui";
import { setExplicitProfileRouting } from "@/lib/session-profile";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ servers: [] })),
  putJSON: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true })),
  postJSON: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ value: "secret" })),
  deleteJSON: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true })),
  gwRequest: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ type: "skill", message: "expanded" })),
}));

vi.mock("@/lib/gateway-client", async (original) => ({
  ...await original<typeof import("@/lib/gateway-client")>(),
  getGatewayClient: () => ({
    state: "open",
    isCanonicalGateway: true,
    connect: vi.fn(async () => {}),
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    onState: () => () => {},
    onAny: () => () => {},
    on: () => () => {},
    request: transportMocks.gwRequest,
    forceReconnect: vi.fn(),
    close: vi.fn(),
  }),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  putJSON: transportMocks.putJSON,
  postJSON: transportMocks.postJSON,
  deleteJSON: transportMocks.deleteJSON,
  raceAbort: <T,>(p: Promise<T>) => p,
}));

vi.mock("@/lib/model-options-cache", () => ({
  refreshModelOptions: vi.fn(async () => {}),
  invalidateModelOptionsCache: vi.fn(),
}));

import { useSaveConfig } from "./use-config";
import { useDeleteEnv, useEnvVars, useRevealEnv, useSetEnv } from "./use-env";
import { useSaveMoaConfig } from "./use-moa-config";
import { useToggleSkill } from "./use-skills";
import { useApprovePairing } from "./use-pairing";
import { prefetchTier1Resource } from "@/lib/route-prefetch";
import {
  requestCommandsCatalog,
  requestDispatchCommand,
  requestSubagentInterrupt,
  requestSubagentSteer,
} from "@/lib/gateway-rpc";
import { rememberSessionProfile } from "@/lib/session-profile";

const activeQueryClients: QueryClient[] = [];

function createWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  activeQueryClients.push(qc);
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
}

describe("profile-scoped config/env/moa REST routing under canonical gateway (#1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "work");
  });

  afterEach(() => {
    cleanup();
    while (activeQueryClients.length > 0) {
      activeQueryClients.pop()?.clear();
    }
    setExplicitProfileRouting(null);
    delete (window as Window & { __HERMES_UI_SURFACE__?: string }).__HERMES_UI_SURFACE__;
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("enables explicit profile routing on browser Webapp BEFORE WS negotiation (#1 P0)", async () => {
    setExplicitProfileRouting(null);
    (window as Window & { __HERMES_UI_SURFACE__?: string }).__HERMES_UI_SURFACE__ = "webapp";
    getDefaultStore().set(activeProfileAtom, "work");

    const wrapper = createWrapper();
    const { result: setEnv } = renderHook(() => useSetEnv(), { wrapper });
    await act(async () => {
      await setEnv.current.mutateAsync({ key: "OPENAI_API_KEY", value: "sk-browser-work" });
    });
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/env?profile=work",
      { key: "OPENAI_API_KEY", value: "sk-browser-work" },
      expect.anything(),
    );

    const { result: toggleSkill } = renderHook(() => useToggleSkill(), { wrapper });
    await act(async () => {
      await toggleSkill.current.mutateAsync({ name: "demo", enabled: true });
    });
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/skills/toggle?profile=work",
      { name: "demo", enabled: true, profile: "work" },
      expect.anything(),
    );

    const { result: approve } = renderHook(() => useApprovePairing("feishu"), { wrapper });
    await act(async () => {
      await approve.current.mutateAsync("req-1");
    });
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/pairing/approve?profile=work",
      { platform: "feishu", request_id: "req-1", profile: "work" },
      expect.anything(),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    activeQueryClients.push(qc);
    await Promise.all([
      prefetchTier1Resource(qc, "env", "work"),
      prefetchTier1Resource(qc, "skills", "work"),
      prefetchTier1Resource(qc, "mcp-servers-full", "work"),
    ]);
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/env?profile=work",
      expect.anything(),
      expect.anything(),
    );
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills?profile=work",
      expect.anything(),
      expect.anything(),
    );
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/mcp/servers?profile=work",
      expect.anything(),
      expect.anything(),
    );
  });

  it("scopes PUT /api/config (approval mode / YOLO) to the active sibling profile", async () => {
    const { result } = renderHook(() => useSaveConfig(), { wrapper: createWrapper() });
    await act(async () => {
      await result.current.mutateAsync({ approvals: { mode: "off" } });
    });
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/config?profile=work",
      { config: { approvals: { mode: "off" } } },
      expect.anything(),
    );
  });

  it("appends preserve_language=true when preserveLanguage option is enabled", async () => {
    const { result } = renderHook(() => useSaveConfig(undefined, { preserveLanguage: true }), {
      wrapper: createWrapper(),
    });
    await act(async () => {
      await result.current.mutateAsync({ display: { language: "en" } });
    });
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/config?profile=work&preserve_language=true",
      { config: { display: { language: "en" } } },
      expect.anything(),
    );
  });

  it("scopes GET/PUT/DELETE /api/env and POST /api/env/reveal to the active sibling profile", async () => {
    const wrapper = createWrapper();
    renderHook(() => useEnvVars(), { wrapper });
    await vi.waitFor(() => {
      expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
        "/api/env?profile=work",
        expect.anything(),
        expect.anything(),
      );
    });

    const { result: setEnv } = renderHook(() => useSetEnv(), { wrapper });
    await act(async () => {
      await setEnv.current.mutateAsync({ key: "OPENAI_API_KEY", value: "sk-work" });
    });
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/env?profile=work",
      { key: "OPENAI_API_KEY", value: "sk-work" },
      expect.anything(),
    );

    const { result: delEnv } = renderHook(() => useDeleteEnv(), { wrapper });
    await act(async () => {
      await delEnv.current.mutateAsync("OPENAI_API_KEY");
    });
    expect(transportMocks.deleteJSON).toHaveBeenCalledWith(
      "/api/env?profile=work",
      { key: "OPENAI_API_KEY" },
      expect.anything(),
    );

    const { result: revEnv } = renderHook(() => useRevealEnv(), { wrapper });
    await act(async () => {
      await revEnv.current.mutateAsync("OPENAI_API_KEY");
    });
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/env/reveal?profile=work",
      { key: "OPENAI_API_KEY" },
      expect.anything(),
    );
  });

  it("scopes PUT /api/model/moa to the active sibling profile", async () => {
    transportMocks.putJSON.mockResolvedValueOnce({
      default_preset: "",
      active_preset: "",
      presets: {},
    });
    const { result } = renderHook(() => useSaveMoaConfig(), { wrapper: createWrapper() });
    await act(async () => {
      await result.current.mutateAsync({ default_preset: "", active_preset: "", presets: {} });
    });
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/model/moa?profile=work",
      { default_preset: "", active_preset: "", presets: {} },
      expect.anything(),
    );
  });

  it("includes owning session profile on command.dispatch for cross-profile skill commands", async () => {
    getDefaultStore().set(activeProfileAtom, "default");
    rememberSessionProfile("sess-work-1", "work");
    transportMocks.gwRequest.mockResolvedValueOnce({ type: "skill", message: "[Skill: demo]" });

    await requestDispatchCommand("sess-work-1", "demo", "hello");

    expect(transportMocks.gwRequest).toHaveBeenCalledWith("command.dispatch", {
      session_id: "sess-work-1",
      name: "demo",
      arg: "hello",
      profile: "work",
    });
  });

  it("omits forbidden cwd from commands.catalog and includes owning profile on subagent steer/interrupt", async () => {
    getDefaultStore().set(activeProfileAtom, "default");
    rememberSessionProfile("sess-work-2", "work");
    transportMocks.gwRequest
      .mockResolvedValueOnce({ categories: [], skills: {} })
      .mockResolvedValueOnce({ status: "queued", subagent_id: "sub-1", text: "focus" })
      .mockResolvedValueOnce({ found: true, subagent_id: "sub-1" });

    await requestCommandsCatalog({ sessionId: "sess-work-2", cwd: "/tmp/workspace" });
    await requestSubagentSteer("sess-work-2", "sub-1", "focus");
    await requestSubagentInterrupt("sess-work-2", "sub-1");

    expect(transportMocks.gwRequest).toHaveBeenNthCalledWith(1, "commands.catalog", {
      session_id: "sess-work-2",
      profile: "work",
    });
    expect(transportMocks.gwRequest).toHaveBeenNthCalledWith(2, "subagent.steer", {
      session_id: "sess-work-2",
      subagent_id: "sub-1",
      text: "focus",
      profile: "work",
    });
    expect(transportMocks.gwRequest).toHaveBeenNthCalledWith(3, "subagent.interrupt", {
      session_id: "sess-work-2",
      subagent_id: "sub-1",
      profile: "work",
    });
  });
});
