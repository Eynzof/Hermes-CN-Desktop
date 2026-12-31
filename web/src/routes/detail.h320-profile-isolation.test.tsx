// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionBindings } from "@hermes/gateway-client";
import type { GatewayEvent } from "@hermes/protocol";
import type { GatewayClientLike } from "@/lib/gateway-client-types";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import { __resetSessionProfilesForTests, rememberSessionProfile, setExplicitProfileRouting } from "@/lib/session-profile";
import { invalidateAttachedSessions } from "@/lib/session-map";
import { previewPanelStorageKey } from "@/hooks/use-session-preview-panel";
import {
  __resetTurnUsageBaselinesForTests,
  applyGatewayEventAtom,
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
} from "@/stores/chat";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetCommandsCatalogCacheForTests } from "@/hooks/use-commands-catalog";
import { runtime } from "@/lib/runtime";
import { DetailRoute } from "./detail";
import { PreviewRail } from "@/components/chat/preview-rail/preview-rail";

const wire = vi.hoisted(() => ({
  client: null as GatewayClientLike | null,
  rest: vi.fn<(url: string, init?: unknown) => unknown>(),
  capturedMentionPicker: null as null | { profile?: string; sessions?: Array<{ id: string }> },
  capturedPreviewRailProps: null as null | Record<string, unknown>,
  capturedTerminalProps: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/gateway-client", async (original) => ({
  ...(await original<typeof import("@/lib/gateway-client")>()),
  getGatewayClient: () => wire.client,
}));

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: async (url: string, init?: unknown) => wire.rest(url, init),
  postJSON: async (url: string, body?: unknown) => wire.rest(url, body),
  deleteJSON: async (url: string) => wire.rest(url),
}));

vi.mock("@/components/chat/goose-composer", () => ({
  GooseComposer: (props: { mentionPicker?: { profile?: string; sessions?: Array<{ id: string }> } }) => {
    wire.capturedMentionPicker = props.mentionPicker ?? null;
    return <div data-testid="mock-composer" />;
  },
}));

vi.mock("@/components/console/global-terminal-dock", () => ({
  GlobalTerminalDock: (props: Record<string, unknown>) => {
    wire.capturedTerminalProps = props;
    return <div data-testid="mock-terminal-dock" data-profile={String(props.profile ?? "")} />;
  },
}));

const defaultSid = "sess-default-1";

beforeEach(() => {
  wire.capturedMentionPicker = null;
  wire.capturedPreviewRailProps = null;
  wire.capturedTerminalProps = null;
  vi.spyOn(runtime, "isBackendReady").mockReturnValue(true);
  vi.spyOn(runtime, "isRemote").mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  invalidateAttachedSessions();
  __resetUiStoreForTests();
  __resetSessionProfilesForTests();
  __resetCommandsCatalogCacheForTests();
  __resetTurnUsageBaselinesForTests();
});

function makeGatewayClient() {
  const tracker = new SessionBindings();
  tracker.noteDescribe({ instance_id: "test", authority_epoch: 1, capabilities: ["route-guard-v1"] });
  return {
    state: "open",
    isCanonicalGateway: true,
    supportsRouteGuard: true,
    sessionBindings: tracker,
    connect: vi.fn(),
    close: vi.fn(),
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    clearModelConfirmToken: vi.fn(),
    on: () => () => {},
    onState: () => () => {},
    onAny: () => () => {},
    onServerRequest: () => () => {},
    onSessionEventsDropped: () => () => {},
    onStateChange: () => () => {},
    onEvent: () => () => {},
    request: vi.fn(async (method: string) => {
      if (method === "session.resume") {
        return {
          session_id: defaultSid,
          stored_session_id: defaultSid,
          messages: [],
          messages_omitted: true,
          authority_epoch: 1,
          replay_epoch: "epoch-1",
          last_sequence: 0,
          subscription_id: "sub-1",
          execution_generation: 1,
          running: false,
          revision: 1,
          message_count: 1,
          info: { desktop_protocol: "hermes-gateway-v1" },
          prompts: [],
          open_requests: [],
          pending: [],
        };
      }
      if (method === "commands.catalog") return { pairs: [], sub: {}, canon: {}, commands: {} };
      if (method === "session.usage") return { context_used: 1000, context_max: 128000, model: "m1" };
      if (method === "profiles.list") return { profiles: [] };
      return {};
    }),
    respondToServerRequest: vi.fn(),
  } as unknown as GatewayClientLike;
}

describe("H320 Items 2 & 3: DetailRoute & PreviewRail cross-profile isolation", () => {
  it("uses ownerProfile (default) instead of activeProfile (master) for @session mention, turn stats, preview panel key, and preview rail tabs", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "master");
    store.set(activeSessionIdAtom, defaultSid);
    setExplicitProfileRouting(true);

    const rt = createEmptyChatRuntime(1000);
    rt.ownerProfile = "default";
    store.set(chatRuntimeBySessionAtom, { [defaultSid]: rt });

    const uiStoreGetTurnStats = vi.fn(async () => []);
    const uiStoreRecordTurnStats = vi.fn(async () => true);
    vi.stubGlobal("hermesDesktop", {
      windowType: "tauri",
      request: vi.fn(),
      uiStoreGetTurnStats,
      uiStoreRecordTurnStats,
      registerWorkspacePreviewRoot: vi.fn(async () => ({ baseUrl: "http://127.0.0.1:41000/w/x", nonce: "n" })),
    });

    wire.client = makeGatewayClient();
    const restUrls: string[] = [];
    wire.rest.mockImplementation(async (url: string) => {
      restUrls.push(url);
      if (url.startsWith("/api/sessions?")) {
        return {
          sessions: [
            {
              id: "sess-default-2",
              title: "默认档案老会话",
              model: "m1",
              started_at: 1000,
              ended_at: 1010,
              last_active: 1010,
              message_count: 2,
              input_tokens: 0,
              output_tokens: 0,
              estimated_cost_usd: null,
              profile: "default",
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
        };
      }
      if (url.startsWith(`/api/sessions/${defaultSid}/messages`)) {
        return { session_id: defaultSid, messages: [], total: 0, has_more: false };
      }
      if (url.startsWith(`/api/sessions/${defaultSid}`)) {
        return {
          id: defaultSid,
          title: "默认档案会话",
          model: "m1",
          cwd: "/tmp/ws-default",
          started_at: 1000,
          ended_at: 1010,
          last_active: 1010,
          message_count: 1,
        };
      }
      if (url.startsWith("/api/fs/list")) return { path: "/tmp/ws-default", entries: [] };
      if (url.startsWith("/api/logs")) return { lines: ["default-log-line"], file: "agent", total: 1 };
      if (url.startsWith("/api/artifacts")) return { items: [], total: 0 };
      if (url.startsWith("/api/status")) {
        return {
          version: "test",
          release_date: "",
          gateway_running: true,
          gateway_state: "running",
          active_sessions: 0,
          capabilities: { artifacts: true },
        };
      }
      if (url.startsWith("/api/skills")) return [];
      if (url.startsWith("/api/config")) return {};
      if (url.startsWith("/api/model/info")) return { model: "m1", provider: "p1" };
      if (url.startsWith("/api/git/review/rev-parse")) return { ok: false };
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter initialEntries={[`/tasks/${defaultSid}?profile=default&panel=files`]}>
              <Routes>
                <Route path="/tasks/:taskId" element={<DetailRoute />} />
              </Routes>
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    // Item 3: @session mention picker must receive ownerProfile ("default"), NOT activeProfile ("master").
    await waitFor(() => expect(wire.capturedMentionPicker).not.toBeNull());
    expect(wire.capturedMentionPicker?.profile).toBe("default");

    // Item 2: turn stats read must pass profile: "default".
    await waitFor(() => expect(uiStoreGetTurnStats).toHaveBeenCalled());
    expect(uiStoreGetTurnStats).toHaveBeenCalledWith({ sessionId: defaultSid, profile: "default" });

    // Item 2: preview panel storage key must be persisted under ownerProfile ("default"), NOT "master".
    await waitFor(() => {
      expect(readUiValue(previewPanelStorageKey("default", defaultSid), null)).toBe("files");
    });
    expect(readUiValue(previewPanelStorageKey("master", defaultSid), null)).toBeNull();

    // Item 2: Files tab must query /api/fs/list with profile=default.
    await waitFor(() => {
      expect(restUrls.some((u) => u.startsWith("/api/fs/list") && u.includes("profile=default"))).toBe(true);
    });

    // Item 2: Terminal tab must receive ownerProfile ("default").
    fireEvent.click(screen.getByRole("tab", { name: "终端" }));
    await waitFor(() => expect(screen.getByTestId("mock-terminal-dock")).toBeTruthy());
    expect(screen.getByTestId("mock-terminal-dock").getAttribute("data-profile")).toBe("default");

    // Item 2: Artifacts tab must query /api/artifacts with profile=default.
    fireEvent.click(screen.getByRole("tab", { name: "产物" }));
    await waitFor(() => {
      expect(restUrls.some((u) => u.startsWith("/api/artifacts") && u.includes("profile=default"))).toBe(true);
    });
  });

  it("Trace -> Process Logs tab queries /api/logs with ownerProfile (default) instead of activeProfile (master)", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "master");
    setExplicitProfileRouting(true);

    const restUrls: string[] = [];
    wire.rest.mockImplementation(async (url: string) => {
      restUrls.push(url);
      if (url.startsWith("/api/logs")) return { lines: ["line-from-default"], file: "agent", total: 1 };
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter>
              <PreviewRail
                sessionId={defaultSid}
                ownerProfile="default"
                workspaceRoot="/tmp/ws"
                active="logs"
                onSelect={vi.fn()}
                traceTab={{
                  sessionId: defaultSid,
                  ownerProfile: "default",
                  chatMessages: [],
                }}
              />
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );

    fireEvent.click(await screen.findByRole("tab", { name: /进程日志/ }));
    await waitFor(() => {
      expect(restUrls.some((u) => u.startsWith("/api/logs") && u.includes("profile=default"))).toBe(true);
    });
  });

  it("persists completed turn stats with ownerProfile (default) when activeProfile is master", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "master");
    rememberSessionProfile(defaultSid, "default");

    const uiStoreGetTurnStats = vi.fn(async () => []);
    const uiStoreRecordTurnStats = vi.fn(async () => true);
    vi.stubGlobal("hermesDesktop", {
      windowType: "tauri",
      request: vi.fn(),
      uiStoreGetTurnStats,
      uiStoreRecordTurnStats,
    });

    await act(async () => {
      store.set(applyGatewayEventAtom, { type: "message.start", session_id: defaultSid, payload: {} } as GatewayEvent, false, "default");
      store.set(applyGatewayEventAtom, { type: "message.delta", session_id: defaultSid, payload: { text: "ok" } } as GatewayEvent, false, "default");
      store.set(
        applyGatewayEventAtom,
        {
          type: "message.complete",
          session_id: defaultSid,
          payload: {
            text: "ok",
            status: "complete",
            turn_usage: { input: 10, output: 20, total: 30, calls: 1 },
          },
        } as GatewayEvent,
        false,
        "default",
      );
    });

    await waitFor(() => expect(uiStoreRecordTurnStats).toHaveBeenCalled());
    expect(uiStoreRecordTurnStats).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: defaultSid, profile: "default", tokensTotal: 30 }),
    );
  });
});
