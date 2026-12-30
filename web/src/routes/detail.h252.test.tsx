// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessagesResponse } from "@hermes/protocol";
import { queryClient as qc } from "@/lib/query-client";
import { SessionBindings, executeSessionAction, type SessionRpcBridge } from "@hermes/gateway-client";
import type { GatewayClientLike, GatewayRequestOptions } from "@/lib/gateway-client-types";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetSessionProfilesForTests, setExplicitProfileRouting } from "@/lib/session-profile";
import { invalidateAttachedSessions, rememberSessionMapping } from "@/lib/session-map";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime, setSessionErrorAtom } from "@/stores/chat";
import {
  buildSettledApprovalDecision,
  buildSettledClarificationDecision,
  recordSettledDecisionAtom,
  selectSettledDecisions,
  settledDecisionsBySessionAtom,
} from "@/stores/settled-decisions";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetCommandsCatalogCacheForTests } from "@/hooks/use-commands-catalog";
import { DetailRoute } from "./detail";

const wire = vi.hoisted(() => ({
  client: null as GatewayClientLike | null,
  rest: vi.fn<(url: string, init?: unknown) => unknown>(),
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

const sid = "sess-h252";
const owner = "default";
const route = {
  model: "demo-model",
  provider: "demo-provider",
  token: "rt1:" + "2".repeat(32),
  source: "profile_default",
  revision: 1,
  pending: null,
  conflict: null,
};
const originalQueryDefaults = qc.getDefaultOptions();

afterEach(() => {
  cleanup();
  qc.clear();
  qc.setDefaultOptions(originalQueryDefaults);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  invalidateAttachedSessions();
  __resetUiStoreForTests();
  __resetSessionProfilesForTests();
  __resetCommandsCatalogCacheForTests();
});

function setupDetail(opts?: {
  archived?: boolean;
  emptyMessages?: boolean;
  busy?: boolean;
  errorText?: string;
  withSettledDecision?: boolean;
  settledAt?: number;
  runtimeAliasId?: string;
  imReadOnly?: boolean;
  deferCompress?: () => Promise<unknown>;
}) {
  const store = createStore();
  store.set(activeProfileAtom, owner);
  store.set(activeSessionIdAtom, sid);
  setExplicitProfileRouting(true);

  const liveRuntimeId = opts?.runtimeAliasId ?? sid;
  if (opts?.runtimeAliasId) {
    rememberSessionMapping(opts.runtimeAliasId, sid, owner);
  }

  if (opts?.withSettledDecision) {
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: liveRuntimeId, requestId: "req-settled-1", command: "rm -rf /tmp/demo" },
        "once",
        opts.settledAt ?? 200_000,
        owner,
      ),
    );
  }

  const runtime = createEmptyChatRuntime(1_000);
  runtime.ownerProfile = owner;
  if (opts?.imReadOnly) {
    runtime.sessionSurfaceMode = "read_only";
  }
  store.set(chatRuntimeBySessionAtom, { [liveRuntimeId]: runtime });
  if (opts?.errorText) {
    store.set(setSessionErrorAtom, { sessionId: liveRuntimeId, message: opts.errorText });
  }
  if (opts?.busy) {
    store.set(chatRuntimeBySessionAtom, (prev) => ({
      ...prev,
      [liveRuntimeId]: {
        ...(prev[liveRuntimeId] ?? runtime),
        streamStatus: "streaming",
        turnStartedAt: 1_000,
      },
    }));
  }

  const tracker = new SessionBindings();
  tracker.noteDescribe({ instance_id: "test", authority_epoch: 1, capabilities: ["route-guard-v1"] });
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const send = vi.fn(async (method: string, params: Record<string, unknown>) => {
    rpcCalls.push({ method, params });
    if (method === "session.resume") {
      return {
        session_id: liveRuntimeId,
        stored_session_id: sid,
        messages: [],
        messages_omitted: true,
        authority_epoch: 1,
        replay_epoch: "epoch-1",
        last_sequence: 0,
        subscription_id: "sub-1",
        execution_generation: 1,
        running: Boolean(opts?.busy),
        revision: 1,
        message_count: opts?.emptyMessages ? 0 : 2,
        info: { route, desktop_protocol: "hermes-gateway-v1" },
        prompts: [],
        open_requests: [],
        pending: [],
      };
    }
    if (method === "prompt.submit") {
      return {
        status: "admitted",
        admission_id: "adm-h270",
        turn_id: "turn-h270",
      };
    }
    if (method === "session.compress" || (method === "session.mutate" && params.operation === "compress")) {
      if (opts?.deferCompress) await opts.deferCompress();
      return { operation: "compress", status: "compressed", revision: 2, before_tokens: 120_000, after_tokens: 18_000 };
    }
    if (method === "model.options") {
      return {
        provider: route.provider,
        model: route.model,
        providers: [
          {
            slug: route.provider,
            name: "Demo Provider",
            authenticated: true,
            models: [route.model, "demo-model-2"],
          },
        ],
      };
    }
    if (method === "session.usage") {
      return { context_used: 18_000, context_max: 128_000, model: route.model };
    }
    if (method === "commands.catalog") {
      return {
        pairs: [["/new", "Start a new session"], ["/status", "Show session status"]],
        sub: {},
        canon: {},
        commands: {
          "/new": { desktop: null, slash_exec: true },
          "/status": { desktop: null, slash_exec: true },
        },
        categories: [
          {
            name: "Session",
            pairs: [["/new", "Start a new session"], ["/status", "Show session status"]],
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
    }
    return {};
  });
  const bridge = { send, isRpcError: () => false, replayOpenRequests: () => {} } as unknown as SessionRpcBridge;
  const listen = () => () => {};
  wire.client = {
    state: "open",
    isCanonicalGateway: true,
    supportsRouteGuard: true,
    hasCapability: tracker.hasCapability.bind(tracker),
    onState: listen,
    on: listen,
    onAny: listen,
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    connect: async () => {},
    forceReconnect: vi.fn(),
    close: vi.fn(),
    resolveEventProfile: tracker.resolveProfileForEvent.bind(tracker),
    hasAmbiguousProfile: tracker.hasAmbiguousProfile.bind(tracker),
    isForeignEventForProfile: tracker.isForeignEventForProfile.bind(tracker),
    request: async (method, params = {}, options?: GatewayRequestOptions | number) => {
      if (typeof options === "object") {
        options.dispatch?.beforeSend();
        options.dispatch?.onDispatched();
      }
      return executeSessionAction(method, params, tracker, bridge);
    },
  };

  const session = {
    id: sid,
    profile: owner,
    model: route.model,
    source: opts?.imReadOnly ? "feishu" : "local",
    title: "H252 Test Session",
    archived: Boolean(opts?.archived),
    message_count: opts?.emptyMessages ? 0 : 2,
    route,
    model_config: JSON.stringify({ model: route.model, provider: route.provider }),
  };

  const messagesPayload = MessagesResponse.parse({
    messages: opts?.emptyMessages
      ? []
      : [
          { id: 1, role: "user", session_id: sid, content: "hello", timestamp: 100, tool_calls: null },
          { id: 2, role: "assistant", session_id: sid, content: "world", timestamp: 101, tool_calls: null },
        ],
    session_id: sid,
    profile: owner,
    pagination: { order: "latest", returned: opts?.emptyMessages ? 0 : 2, has_more: false, limit: 40, offset: 0 },
  });

  qc.setDefaultOptions({ queries: { enabled: false, retry: false } });
  qc.setQueryData(["session", owner, sid], session);
  qc.setQueryData(["session-messages", owner, sid], messagesPayload);

  const restCalls: Array<{ url: string; init?: unknown }> = [];
  wire.rest.mockImplementation((url, init) => {
    restCalls.push({ url, init });
    if (url.includes("/archive")) return { ok: true, archived: false };
    if (url.includes("/messages")) return messagesPayload;
    if (url.startsWith("/api/sessions?")) return { sessions: [session], total: 1 };
    if (url.includes("/api/sessions/" + sid)) return session;
    if (url.includes("skills")) return { skills: [] };
    if (url.includes("profiles")) return { profiles: [] };
    if (url.includes("agents")) return { agents: [] };
    return {};
  });

  const observer = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("ResizeObserver", observer);
  vi.stubGlobal("IntersectionObserver", observer);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));

  const view = render(
    <Provider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/tasks/${sid}?profile=${owner}`]}>
          <Routes>
            <Route path="/tasks/:taskId" element={<ConfirmProvider><DetailRoute /></ConfirmProvider>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );

  return { view, store, rpcCalls, restCalls };
}

describe("H252 DetailRoute cross-fence wiring", () => {
  it("Task 1: keeps SettledDecisionsList mounted during an active turn after pending cards clear, clears when the turn ends, and preserves emptyState when none exist", async () => {
    // 1. Settled decision exists during an active turn while no pending approval is active -> MUST stay visible in DetailRoute
    const withSettled = setupDetail({ withSettledDecision: true, busy: true, settledAt: 200_000 });
    const row = screen.getByTestId("decision-outcome-row");
    expect(row.textContent).toContain("rm -rf /tmp/demo");

    // When the turn finishes (busy: true -> false) with no pending cards -> MUST auto-clear
    act(() => {
      withSettled.store.set(chatRuntimeBySessionAtom, (prev) => ({
        ...prev,
        [sid]: {
          ...prev[sid]!,
          streamStatus: "complete",
          turnStartedAt: undefined,
        },
      }));
    });
    await waitFor(() => {
      expect(screen.queryByTestId("decision-outcome-row")).toBeNull();
    });
    expect(selectSettledDecisions(withSettled.store.get(settledDecisionsBySessionAtom), owner, sid)).toHaveLength(0);
    withSettled.view.unmount();
    cleanup();

    // 2. Empty conversation with NO pending cards and NO settled decisions -> MUST still render empty state
    const empty = setupDetail({ emptyMessages: true, withSettledDecision: false });
    expect(empty.store.get(settledDecisionsBySessionAtom)).toEqual({});
    expect(screen.getByText("还没有消息")).toBeTruthy();
  });

  it("H270: clears previous-turn settled clarifications across taskId/runtimeSessionId aliases when user sends a new message, without touching other profiles or sessions", async () => {
    const aliasRuntimeId = "gw-live-h270";
    const { store } = setupDetail({
      busy: false,
      runtimeAliasId: aliasRuntimeId,
    });

    // Simulate settled clarifications recorded under runtimeSessionId alias AND taskId, plus unrelated profile/session
    store.set(
      recordSettledDecisionAtom,
      buildSettledClarificationDecision(
        {
          sessionId: aliasRuntimeId,
          requestId: "clarify-1305",
          question: "篇幅要求？",
          choices: ["1000-1500 字"],
          multiSelect: false,
        },
        "篇幅要求？",
        ["1000-1500 字"],
        false,
        "1000-1500 字",
        undefined,
        200_000,
        owner,
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: sid, requestId: "req-work-keep", command: "echo work-profile" },
        "once",
        200_000,
        "work",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "other-sess", requestId: "req-other-keep", command: "echo other-session" },
        "once",
        200_000,
        owner,
      ),
    );

    // Send a brand-new message ("爱为何物") in DetailRoute composer
    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "爱为何物" } });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => {
      expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), owner, aliasRuntimeId)).toHaveLength(0);
    });
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), owner, sid)).toHaveLength(0);
    expect(screen.queryByTestId("decision-outcome-row")).toBeNull();

    // Sibling profile and unrelated session must stay untouched
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "work", sid)).toHaveLength(1);
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), owner, "other-sess")).toHaveLength(1);
  });

  it("Task 1: mounts ArchivedSessionBanner in composerDock for archived sessions and triggers unarchive on click", async () => {
    const { restCalls } = setupDetail({ archived: true });
    const banner = screen.getByTestId("archived-session-banner");
    expect(banner.textContent).toContain("当前为已归档对话，发送消息将自动恢复");

    fireEvent.click(screen.getByTestId("archived-session-restore-btn"));
    await waitFor(() => {
      expect(restCalls.some((c) => c.url.includes(`/api/sessions/${sid}/archive`))).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("archived-session-banner")).toBeNull();
    });
  });

  it("Task 2 & P1-3: wires ErrorNotice one-click /compress with double-click dedupe and hides compress without clipboard fallback when busy or locked", async () => {
    let releaseCompress!: () => void;
    const compressGate = new Promise<void>((res) => { releaseCompress = res; });
    const first = setupDetail({
      errorText: "This model's maximum context length is 128000 tokens",
      deferCompress: () => compressGate,
    });

    const compressBtn = screen.getByRole("button", { name: "压缩上下文 (/compress)" });
    // Rapid double-click must only trigger ONE session.compress / session.mutate(compress) RPC
    fireEvent.click(compressBtn);
    fireEvent.click(compressBtn);

    await waitFor(() => {
      const compressCalls = first.rpcCalls.filter(
        (call) =>
          call.method === "session.compress" ||
          (call.method === "session.mutate" && call.params.operation === "compress"),
      );
      expect(compressCalls).toHaveLength(1);
    });
    releaseCompress();
    await act(async () => { await compressGate; });
    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    expect(textarea.value).toBe("");
    first.view.unmount();
    cleanup();

    // When runtimeIsBusy -> hide /compress (no misleading clipboard fallback), keep 新开对话
    const busyView = setupDetail({
      busy: true,
      errorText: "This model's maximum context length is 128000 tokens",
    });
    expect(screen.getByRole("button", { name: "停止回复" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "压缩上下文 (/compress)" })).toBeNull();
    expect(screen.queryByTestId("error-compress-feedback")).toBeNull();
    expect(screen.getByRole("button", { name: "新开对话" })).toBeTruthy();
    busyView.view.unmount();
    cleanup();

    // When composerLocked (IM read-only mirror) -> hide /compress (no misleading clipboard fallback!)
    setupDetail({
      imReadOnly: true,
      errorText: "This model's maximum context length is 128000 tokens",
    });
    expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
    expect(screen.queryByRole("button", { name: "压缩上下文 (/compress)" })).toBeNull();
    expect(screen.queryByTestId("error-compress-feedback")).toBeNull();
  });

  it("Task 3: passes sessionBusy={runtimeIsBusy} into GooseComposer modelPicker so mid-turn hint renders while busy", async () => {
    setupDetail({ busy: true });
    await act(async () => {});

    const modelBtn = document.querySelector<HTMLButtonElement>('button[data-role="model-picker"]')!;
    fireEvent.click(modelBtn);
    await screen.findByRole("dialog");

    expect(screen.getByTestId("model-picker-midturn-hint").textContent).toContain(
      "当前回合继续运行，所选将于下一轮生效",
    );
  });

  it("H270d RC3-MED-01: locally intercepts /swarm on in DetailRoute when old kernel catalog lacks swarm", async () => {
    const { rpcCalls } = setupDetail();
    // Wait for commands.catalog to settle from old-kernel payload (no swarm/zerg)
    await waitFor(() => {
      expect(rpcCalls.some((call) => call.method === "commands.catalog")).toBe(true);
    });

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "/swarm on" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByText("当前内核暂不支持蜂群模式，升级内核后可用。")).toBeTruthy();
    });
    expect(rpcCalls.filter((c) => c.method === "prompt.submit" || c.method === "slash.exec")).toHaveLength(0);
  });
});
