// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { vi, it, expect, afterEach } from "vitest";
import { MessagesResponse, type GatewayEvent } from "@hermes/protocol";
import { queryClient as qc } from "@/lib/query-client";
import { SessionBindings } from "@hermes/gateway-client";
import { executeSessionAction, type SessionRpcBridge } from "@hermes/gateway-client";
import { useGateway, reattachActiveSessionAfterReconnect } from "@/hooks/use-gateway";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";
import { parseGatewayFrameParams } from "@/lib/gateway-client";
import type { GatewayClientLike, GatewayRequestOptions } from "@/lib/gateway-client-types";
import { resolveSessionRuntime } from "@/hooks/use-session-resolution";
import { stoppingTurnsAtom } from "@/stores/stopping-turn";
import { mountedSessionOwnerAtom } from "@/stores/session-route";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetSessionProfilesForTests, rememberSessionProfile, setExplicitProfileRouting } from "@/lib/session-profile";
import { invalidateAttachedSessions, resolveGatewaySessionId } from "@/lib/session-map";
import { chatRuntimeBySessionAtom, gwSessionIdAtom, recoverCompletedTurnFromStoredMessagesAtom, startPromptAtom } from "@/stores/chat";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { mergeOlderMessagesPage, reconcileRefetchedTail } from "@/lib/session-messages-tail";
import {
  mergeHermesUIMessages, messagesResponseToHermesUIMessages, hermesUIMessagesToChatMessages,
  chatMessageProjectionOptionsFromRuntime,
} from "@/components/chat/message-adapter";
import { ConfirmProvider } from "@/lib/use-confirm";
import { DetailRoute } from "./detail";
import { resolveDetailTimelineStatus } from "./detail-status";

const wire = vi.hoisted(() => ({
  client: null as GatewayClientLike | null,
  rest: vi.fn<(url: string) => unknown>(),
}));
vi.mock("@/lib/gateway-client", async original => ({
  ...await original<typeof import("@/lib/gateway-client")>(), getGatewayClient: () => wire.client,
}));
vi.mock("@/lib/transport", async original => ({
  ...await original<typeof import("@/lib/transport")>(), fetchJSON: async (url: string) => wire.rest(url),
}));

const sid = "same-id", owner = "default", ask = "列出当前目录";
const aid = "admission-a", tid = "turn-a";
const waitText = "⏳ waiting on demo — stream open; 70s without stream output";
const localized = "等待模型继续输出（已 70 秒）…";
const route = {
  model: "demo", provider: "test", token: "rt1:" + "1".repeat(32),
  source: "profile_default", revision: 6, pending: null, conflict: null,
};
const row = (id: number, role: string, content: string) => ({
  id, role, session_id: sid, content, timestamp: 100 + id, tool_calls: null,
});
const old = [
  row(5, "user", "previous prompt"), row(6, "assistant", "previous reply"),
  { ...row(7, "assistant", "Operation interrupted: waiting for model response."), finish_reason: "interrupted" },
  { ...row(8, "assistant", "Delivery interrupted."), display_kind: "failed_turn" },
];
const page = (messages: ReturnType<typeof row>[], has_more = false) => MessagesResponse.parse({
  messages, session_id: sid, profile: owner,
  pagination: { order: "latest", returned: messages.length, has_more, oldest_id: messages[0]!.id, limit: 40, offset: 0 },
});
const pages = [
  page(old, true), page([row(3, "user", "question"), row(4, "assistant", "done")], true),
  page([row(1, "user", "older"), row(2, "assistant", "ok")]),
];
const key = ["session-messages", owner, sid];
const original = qc.getDefaultOptions();
afterEach(() => {
  cleanup();
  qc.clear();
  qc.setDefaultOptions(original);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  invalidateAttachedSessions();
  __resetUiStoreForTests();
  __resetSessionProfilesForTests();
});

function setup(receipt = "queued", early = false, short = false) {
  const store = createStore();
  store.set(activeProfileAtom, owner);
  setExplicitProfileRouting(true);
  const tracker = new SessionBindings();
  tracker.noteDescribe({ instance_id: "test", authority_epoch: 3, capabilities: ["route-guard-v1"] });
  let seq = 0, admitted = false, input = "";
  let deliver: (event: GatewayEvent) => void = () => {};
  const requests: string[] = [];
  const overrides: Record<string, unknown> = {};
  const tail = short ? page([row(1, "user", "prior"), row(2, "assistant", "OK")]) : pages[0]!;
  wire.rest.mockReset().mockReturnValue(tail);
  qc.setQueryData(key, tail);

  function frame(type: string, payload: Record<string, unknown>, admission = aid, generation = 5) {
    const raw = {
      type, payload, session_id: sid, seq: ++seq, session_seq: seq, authority_epoch: 3,
      execution_generation: generation, admission_id: admission, replay_epoch: "epoch-1",
    };
    expect(tracker.noteEvent(raw)).toBe(true);
    deliver(parseGatewayFrameParams(raw));
  }
  function start() {
    frame("message.start", { turn_id: tid, executed_route: { model: route.model, provider: route.provider } });
    frame("session.info", { running: true, execution_generation: 5, pending: [], route });
    frame("turn.phase", { phase: "waiting_first_token", at: 120, text: "等待首个 token", model: route.model });
  }
  const send = vi.fn(async (method: string, params: Record<string, unknown>) => {
    requests.push(method);
    if (method === "session.resume") {
      expect(params.omit_messages).toBe(true);
      return {
        session_id: sid, stored_session_id: sid, messages: [], messages_omitted: true, authority_epoch: 3,
        replay_epoch: "epoch-1", last_sequence: seq, subscription_id: "sub-1", execution_generation: admitted ? 5 : 4,
        running: admitted, revision: 6, message_count: admitted ? 9 : 8,
        info: { route, desktop_protocol: "hermes-gateway-v1" }, prompts: [], open_requests: [],
        pending: admitted ? [{ admission_id: aid, input_id: input, status: "started", execution_generation: 5, text: ask }] : [],
        ...overrides,
      };
    }
    if (method === "prompt.submit") {
      expect(params.profile).toBe(owner);
      expect(params.expected_route).toBe(route.token);
      admitted = true;
      input = String(params.submission_id);
      if (early) start();
      return {
        admission_id: aid, ref: { profile_id: "/abs/path/hermes-home", session_id: sid }, sequence: 2, authority_epoch: 3,
        execution_generation: receipt === "started" ? 5 : null, status: receipt, outcome: null,
      };
    }
    if (method === "session.events.since") return { events: [], session_id: sid, replay_epoch: "epoch-1", last_sequence: seq };
    if (method === "session.retry_now") return { ok: true, woke: true };
    if (method === "session.context_inventory") {
      return { status: "ready", model: route.model, groups: [], context_used: 100, context_max: 2048 };
    }
    return {};
  });
  const bridge = { send, isRpcError: () => false, replayOpenRequests: () => {} } as unknown as SessionRpcBridge;
  const listen = () => () => {};
  wire.client = {
    state: "open", isCanonicalGateway: true, supportsRouteGuard: true, hasCapability: tracker.hasCapability.bind(tracker),
    onState: listen, on: listen, onAny: (fn) => { deliver = fn; return () => {}; },
    enableAutoReconnect: vi.fn(), disableAutoReconnect: vi.fn(), connect: async () => {}, forceReconnect: vi.fn(), close: vi.fn(),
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
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}><QueryClientProvider client={qc}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider></Provider>
  );
  const hook = renderHook(() => {
    const gw = useGateway();
    return { gw, send: useSubmitRecoverablePrompt(gw) };
  }, { wrapper });
  const resume = (profile = owner) => hook.result.current.gw.resumeSession(sid, profile);
  const attached = (profile = owner) => hook.result.current.gw.attachedSession(sid, profile);
  const ensure = async () => attached() ?? resume();
  const submit = async ({ deferStart = false } = {}) => {
    await act(async () => {
      await hook.result.current.send({
        kind: "existing", sessionId: sid, persistentId: sid, ownerProfile: owner, expectedRoute: route.token,
        connect: resume, awaitAdmission: true,
      }, { text: ask, attachments: [] }, { updateAttachment: vi.fn() });
    });
    expect(requests).toContain("prompt.submit");
    if (!early && !deferStart) act(start);
  };
  const resolution = (profile = owner) =>
    resolveSessionRuntime(sid, store.get(gwSessionIdAtom), store.get(chatRuntimeBySessionAtom), profile);
  const runtime = () => resolution().runtime;
  const assertRunning = () => {
    const storedMessages = messagesResponseToHermesUIMessages(qc.getQueryData(key));
    act(() => store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: sid, storedMessages }));
    const { runtime: r, runtimeIsBusy, isLiveSession } = resolution();
    const merged = mergeHermesUIMessages(storedMessages, isLiveSession ? r.messages : []);
    const messages = hermesUIMessagesToChatMessages(merged, chatMessageProjectionOptionsFromRuntime({ ...r, hasActiveBlocker: false }));
    const streaming = messages.filter(m => m.role === "assistant" && m.status === "streaming");
    expect(messages.filter(m => m.role === "user" && m.text === ask)).toHaveLength(1);
    expect(streaming).toHaveLength(1);
    expect(runtimeIsBusy).toBe(true);
    expect(resolveDetailTimelineStatus({
      runtimeIsBusy, hasActiveBlocker: false, hasStreamingAssistant: true, interrupted: r.interrupted,
      statusKind: r.statusKind, statusMessage: r.statusMessage, renderedCount: messages.length,
      historyLoadFailed: false, historyLoadError: null,
    })).toBeUndefined();
  };
  const refetch = () => act(() => {
    const latest = { ...row(9, "user", ask), display_metadata: { submission_id: input } };
    qc.setQueryData<MessagesResponse>(key, prev => reconcileRefetchedTail(prev, page([...old, latest])));
  });
  const wait = (admission = aid, generation = 5) =>
    act(() => frame("status.update", { kind: "provider_wait", text: waitText }, admission, generation));
  const cold = () => act(() => store.set(chatRuntimeBySessionAtom, {}));
  const stop = () => act(async () => { await hook.result.current.gw.interruptSession(sid); });
  return { submit, resume, ensure, attached, assertRunning, wait, refetch, cold, stop, requests, runtime, resolution, frame, store, start, tracker, send, overrides };
}

it("coalesces forced same-id resumes and retains the live row, clock, applied cursor and text", async () => {
  const p = setup();
  await p.submit();
  expect(resolveGatewaySessionId(sid)).toBe(sid);
  act(() => p.frame("message.interim", { text: "partial" }));
  const before = p.runtime();
  await act(async () => {
    const first = p.resume();
    expect(p.attached()).toBeUndefined();
    await Promise.all([first, p.ensure(), p.resume(), reattachActiveSessionAfterReconnect()]);
  });
  expect(p.requests.filter(x => x === "session.resume")).toHaveLength(2);
  expect(p.runtime()).toMatchObject({
    activeAssistantId: before.activeAssistantId, turnStartedAt: before.turnStartedAt,
    lastEventSeq: before.lastEventSeq, messages: before.messages,
  });
  p.wait();
  p.assertRunning();
  act(() => p.frame("tool.start", { name: "list", tool_id: "t1" }));
  expect(p.runtime().activeAssistantId).toBe(before.activeAssistantId);
  p.assertRunning();
});

it("retains the local send across older pages, provider wait, replay and a fresh tail", async () => {
  const p = setup();
  await p.submit();
  act(() => { qc.setQueryData(key, mergeOlderMessagesPage(pages[0]!, pages[1]!)); });
  p.wait();
  p.assertRunning();
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  p.refetch();
  p.assertRunning();
});

it.each([["queued", true], ["started", false], ["started", true]] as const)(
  "keeps one reply with a %s receipt (start first = %s) and no start time", async (status, early) => {
    const p = setup(status, early, true);
    await p.submit();
    p.overrides.running = undefined;
    await act(async () => { await p.resume(); });
    p.wait();
    p.assertRunning();
    expect(p.runtime().messages).toHaveLength(2);
  },
);

it("does not lose Stop or duplicate a user already in the latest page", async () => {
  const p = setup();
  await p.submit();
  p.refetch();
  await act(async () => { await p.resume(); });
  p.wait();
  p.assertRunning();
});

function openDetail(p: ReturnType<typeof setup>) {
  p.store.set(activeSessionIdAtom, sid);
  const session = {
    id: sid, profile: owner, model: route.model, source: "local", title: "Demo", message_count: 8, route,
    model_config: JSON.stringify({ model: route.model, provider: route.provider }),
  };
  qc.setDefaultOptions({ queries: { enabled: false, retry: false } });
  qc.setQueryData(["session", owner, sid], session);
  let older = 1;
  wire.rest.mockImplementation(url => {
    if (url.includes("/messages")) return url.includes("before_") ? pages[older++] : pages[0];
    if (url.startsWith("/api/sessions?")) return { sessions: [session], total: 1 };
    if (url.includes("/api/sessions/" + sid)) return session;
    if (url.includes("/tools/toolsets")) return [];
    if (url.includes("skills")) return { skills: [] };
    if (url.includes("profiles")) return { profiles: [] };
    if (url.includes("agents")) return { agents: [] };
    return {};
  });
  const observer = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal("ResizeObserver", observer);
  vi.stubGlobal("IntersectionObserver", observer);
  vi.stubGlobal("matchMedia", () => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  const view = render(
    <Provider store={p.store}><QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/tasks/" + sid + "?profile=default&panel=subagents"]}>
        <Routes><Route path="/tasks/:taskId" element={<ConfirmProvider><DetailRoute /></ConfirmProvider>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider></Provider>,
  );
  const node = (selector: string) => view.container.querySelector<HTMLElement>(selector)!;
  return { view, node };
}

it.each(["context", "trace"])("Detail Enter → older pages → %s → provider wait → first tool → terminal", async action => {
  const p = setup();
  const { view, node } = openDetail(p);
  const assertVisible = () => {
    expect(view.getAllByText(ask)).toHaveLength(1);
    expect(node('[aria-label="停止回复"]')).toBeTruthy();
    expect(node('[data-streaming="true"]')).toBeTruthy();
    p.assertRunning();
  };
  await act(async () => {});
  const editor = node('textarea[aria-label="输入消息"]');
  fireEvent.change(editor, { target: { value: ask } });
  fireEvent.keyDown(editor, { key: "Enter", code: "Enter", keyCode: 13 });
  await waitFor(() => expect(p.requests).toContain("prompt.submit"));
  act(p.start);
  assertVisible();
  for (let j = 1; j < pages.length; j++) {
    fireEvent.click(node('[data-part="timeline-load-earlier"] button'));
    await waitFor(() => expect(qc.getQueryData<MessagesResponse>(key)?.messages.length).toBe(4 + 2 * j));
    assertVisible();
  }
  const before = p.requests.length;
  await act(async () => { await Promise.all([p.ensure(), p.ensure()]); });
  const target = action === "context" ? node('[aria-label="上下文窗口"]')
    : Array.from(view.container.querySelectorAll('button[role="tab"]')).find(b => b.textContent?.includes("轨迹"));
  fireEvent.click(target!);
  await waitFor(() => expect(p.requests.slice(before)).toContain("session.context_inventory"));
  p.wait();
  assertVisible();
  expect(view.getAllByText(localized)).toHaveLength(1);
  expect(p.send).toHaveBeenCalledWith("session.context_inventory", { session_id: sid, profile: owner });
  expect(p.requests.filter(x => x === "session.resume")).toHaveLength(1);
  expect(p.requests.filter(x => x === "prompt.submit")).toHaveLength(1);
  const id = p.runtime().activeAssistantId;
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  act(() => p.frame("tool.start", { name: "list", tool_id: "t1" }));
  expect(p.runtime().activeAssistantId).toBe(id);
  assertVisible();
  if (action === "trace") {
    fireEvent.click(node('[aria-label="停止回复"]'));
    await waitFor(() => expect(p.send).toHaveBeenCalledWith("session.interrupt", {
      session_id: sid, profile: owner, execution_generation: 5,
    }));
  }
  act(() => p.frame("message.complete", { status: "complete", text: "done", turn_id: tid }));
  p.wait();
  expect(node('[aria-label="停止回复"]')).toBeNull();
  expect(view.queryByText(localized)).toBeNull();
});

it("cold running resume without a cursor restores pending input before REST and Stop on the right generation", async () => {
  const p = setup();
  await p.submit();
  p.cold();
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  p.wait();
  p.assertRunning();
  expect(p.runtime().turnStartedAt).toBeUndefined();
  p.refetch();
  p.assertRunning();
  act(() => p.frame("tool.start", { name: "list", tool_id: "t1" }));
  expect(p.runtime().turnStartedAt).toBeUndefined();
  p.assertRunning();
  await p.stop();
  expect(p.send).toHaveBeenCalledWith("session.interrupt", { session_id: sid, profile: owner, execution_generation: 5 });
  p.wait();
  expect(p.runtime().statusMessage).toBe("");
});

it("rejects mismatched epochs, admissions, generations and profiles, even after terminal", async () => {
  const p = setup();
  await p.submit();
  expect(p.tracker.noteEvent({ type: "status.update", session_id: sid, replay_epoch: "foreign", seq: 10, payload: {} })).toBe(false);
  act(() => {
    p.frame("session.info", { running: false });
    p.frame("turn.phase", { turn_id: "prior", phase: "waiting_first_token" }, "prior", 4);
    p.frame("turn.phase", { phase: "waiting_first_token", model: route.model, text: "等待首个 token", at: 130 });
  });
  p.assertRunning();
  expect(p.resolution("copy").runtime.messages).toHaveLength(0);
  p.wait("other");
  p.wait(aid, 4);
  expect(p.tracker.getSession(sid, owner)?.executionGeneration).toBe(5);
  expect(p.runtime().statusMessage).not.toContain("70");
  act(() => p.frame("message.complete", { status: "complete", text: "done", turn_id: tid }));
  p.wait();
  expect(p.runtime().statusMessage).toBe("");
});

it("cold detail opens a running canonical session without requiring a click or a restored gateway id", async () => {
  const p = setup();
  Object.assign(p.overrides, {
    running: true, execution_generation: 8,
    pending: [{ ref: { profile_id: "/abs/path/hermes-home", session_id: sid }, input_id: "cold", admission_id: aid,
      execution_generation: 8, text: ask, status: "started" }],
  });
  const { view, node } = openDetail(p);
  await waitFor(() => expect(node('[aria-label="停止回复"]')).toBeTruthy());
  expect(p.requests.filter(m => m === "session.resume")).toHaveLength(1);
  expect(p.requests).not.toContain("prompt.submit");
  p.wait(aid, 8);
  expect(view.getAllByText(ask)).toHaveLength(1);
  expect(view.getAllByText(localized)).toHaveLength(1);
  expect(p.runtime().turnStartedAt).toBeUndefined();
  expect(p.runtime().lastEventSeq).toBe(1);
  fireEvent.click(node('[aria-label="停止回复"]'));
  await waitFor(() => expect(p.send).toHaveBeenCalledWith("session.interrupt", {
    session_id: sid, execution_generation: 8, profile: owner,
  }));
  act(() => p.frame("message.complete", { status: "complete", text: "done" }, aid, 8));
});

it("attaches once per owner and connection, requiring a current subscription and an open socket", async () => {
  const p = setup();
  await act(async () => { await Promise.all([p.ensure(), p.ensure(), p.resume()]); });
  expect(p.attached()).toBe(sid);
  expect(p.attached("copy")).toBeUndefined();
  expect(p.requests).toEqual(["session.resume"]);
  wire.client!.state = "closed";
  expect(p.attached()).toBeUndefined();
  wire.client!.state = "open";
  p.tracker.resetSubscriptions();
  expect(p.attached()).toBeUndefined();
  await act(async () => { await p.ensure(); });
  expect(p.attached()).toBe(sid);
  invalidateAttachedSessions();
  expect(p.attached()).toBeUndefined();
  await act(async () => { await Promise.all([p.ensure(), p.ensure()]); });
  expect(p.requests.filter(m => m === "session.resume")).toHaveLength(3);
});

it("discards a delayed result from a disconnected socket, without poisoning a newer flight", async () => {
  const p = setup();
  let finish!: (value: unknown) => void;
  const stale = new Promise(resolve => { finish = resolve; });
  const mock = vi.spyOn(wire.client!, "request").mockImplementationOnce(() => stale);
  await act(async () => {
    const old = p.resume();
    invalidateAttachedSessions();
    await p.ensure();
    finish({ session_id: sid, running: true, execution_generation: 14 });
    await expect(old).rejects.toThrow("当前对话已切换");
  });
  expect(mock).toHaveBeenCalledTimes(2);
  expect(p.attached()).toBe(sid);
  expect(p.resolution().runtimeIsBusy).toBe(false);
});

it("never joins two profiles' requests or lets a late response populate the mounted copy", async () => {
  const p = setup();
  const mount = (profile: string) => p.store.set(mountedSessionOwnerAtom, { profile, sessionIds: [sid] });
  let finish!: (value: unknown) => void;
  const stale = new Promise(resolve => { finish = resolve; });
  const mock = vi.spyOn(wire.client!, "request").mockImplementationOnce(() => stale);
  await act(async () => {
    mount(owner);
    const first = p.resume();
    mount("copy");
    await p.resume("copy");
    finish({ session_id: sid, running: true, execution_generation: 8 });
    await expect(first).rejects.toThrow("当前对话已切换");
  });
  expect(mock.mock.calls.map(([, params]) => params?.profile)).toEqual([owner, "copy"]);
  expect(p.attached()).toBeUndefined();
  expect(p.attached("copy")).toBe(sid);
  expect(p.resolution("copy").runtimeIsBusy).toBe(false);
  expect(p.resolution(owner).isLiveSession).toBe(false);
  expect(() => p.store.set(startPromptAtom, { sessionId: sid, ownerProfile: owner, text: "stale" })).toThrow("当前对话已切换");
  expect(p.resolution("copy").runtime.messages).toHaveLength(0);
});

it("keeps queued input pending even during the running=false claim window and settles only after it drains", async () => {
  const p = setup();
  Object.assign(p.overrides, {
    running: false, pending: [{ admission_id: aid, request_id: "input", status: "queued", text: ask }],
  });
  await act(async () => { await p.resume(); });
  p.assertRunning();
  const id = p.runtime().activeAssistantId;
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  p.assertRunning();
  expect(p.runtime().activeAssistantId).toBe(id);
  p.overrides.pending = [];
  await act(async () => { await p.resume(); });
  await waitFor(() => expect(p.resolution().runtimeIsBusy).toBe(false));
  p.wait();
  expect(p.runtime().statusMessage).toBe("");
});

it("restores a busy assistant from running alone and never fabricates timestamps, input or TTFT", async () => {
  const p = setup();
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  Object.assign(p.overrides, { running: true, pending: [], execution_generation: 5 });
  await act(async () => { await p.resume(); });
  expect(invalidate).toHaveBeenCalledWith({ queryKey: key, exact: true });
  expect(p.resolution().runtimeIsBusy).toBe(true);
  expect(p.runtime().messages.map(m => m.role)).toEqual(["assistant"]);
  expect(p.runtime().turnStartedAt).toBeUndefined();
  act(() => p.frame("message.delta", { text: "partial" }));
  act(() => p.frame("message.complete", { status: "complete", text: "partial" }));
  expect(p.runtime().messages.at(-1)?.metadata?.timing?.ttftMs).toBeUndefined();
  expect(p.runtime().messages.at(-1)?.metadata?.timing?.durationMs).toBeUndefined();
});

it("never projects another profile's input, stale generation, or internal automation as user text", async () => {
  const p = setup();
  const input = { admission_id: aid, input_id: "input", text: ask, status: "started" };
  Object.assign(p.overrides, {
    running: true, execution_generation: 5,
    pending: [
      { ...input, profile: "foreign", ref: { profile_id: "/abs/path/hermes-home/profiles/foreign", session_id: sid } },
      { ...input, ref: { profile_id: "/abs/path/hermes-home", session_id: "other" } },
      { ...input, execution_generation: 3 }, { ...input, automation: true },
    ],
  });
  await act(async () => { await p.resume(); });
  expect(p.runtime().messages.map(m => m.role)).toEqual(["assistant"]);
});

it("a new pending submission cannot consume an older identical prompt with a different id", async () => {
  const p = setup();
  const prior = { ...row(7, "user", ask), display_metadata: { submission_id: "prior" } };
  const last = row(8, "assistant", "prior reply");
  const current = { ...row(9, "user", ask), display_metadata: { submission_id: "new" } };
  qc.setQueryData(key, page([prior, last]));
  Object.assign(p.overrides, {
    running: true, pending: [{ admission_id: aid, input_id: "new", text: ask, status: "started" }],
  });
  await act(async () => { await p.resume(); });
  for (const rows of [[prior, last], [prior, last, current]]) {
    const merged = mergeHermesUIMessages(messagesResponseToHermesUIMessages(page(rows)), p.runtime().messages);
    expect(merged.map(m => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(merged.at(-1)?.status).toBe("streaming");
  }
});

it("cannot settle a local send that has not yet reached admission or one begun after the snapshot request", async () => {
  const p = setup();
  const begin = (input: string, now: number) => p.store.set(startPromptAtom, {
    sessionId: sid, ownerProfile: owner, text: input, clientMessageId: input, now,
  });
  act(() => begin("first", 100));
  await act(async () => { await p.resume(); });
  expect(p.runtime().activeAssistantId).toBe("live-assistant-100");
  act(p.start);
  let finish!: (value: unknown) => void;
  const stale = new Promise(resolve => { finish = resolve; });
  vi.spyOn(wire.client!, "request").mockImplementationOnce(() => stale);
  await act(async () => {
    const pending = p.resume();
    begin("new", 200);
    finish({ session_id: sid, running: false, pending: [] });
    await pending;
  });
  expect(p.runtime().activeAssistantId).toBe("live-assistant-200");
  expect(p.runtime().streamStatus).toBe("streaming");
});

it("backfills newly verified input on an untimed cold row without replacing its reply", async () => {
  const p = setup();
  Object.assign(p.overrides, { running: true, execution_generation: 5 });
  await act(async () => { await p.resume(); });
  const id = p.runtime().activeAssistantId;
  act(() => {
    p.frame("message.delta", { text: "partial" });
    p.frame("session.info", { running: true, execution_generation: 5,
      pending: [{ admission_id: aid, input_id: "new", status: "started", text: ask }] });
  });
  p.wait();
  p.assertRunning();
  expect(p.runtime().activeAssistantId).toBe(id);
  expect(p.runtime().messages.at(-1)?.parts).toContainEqual({ type: "text", text: "partial" });
  expect(p.runtime().turnStartedAt).toBeUndefined();
});

const second = { admission_id: "aid-2", input_id: "request-2", status: "started", execution_generation: 6, text: "second prompt" };

it("joins a newer generation after Stop without inheriting the previous assistant, clock or stopping latch", async () => {
  const p = setup();
  await p.submit();
  act(() => p.frame("message.interim", { text: "first partial" }));
  const previous = p.runtime().activeAssistantId;
  await p.stop();
  expect(p.runtime().interrupted).toBe(true);
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  expect(p.runtime().interrupted).toBe(true);
  expect(p.runtime().activeAssistantId).toBe(previous);
  Object.assign(p.overrides, { running: true, execution_generation: 6, pending: [second] });
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  const current = p.runtime();
  expect(current.interrupted).toBeUndefined();
  expect(current.activeAssistantId).not.toBe(previous);
  expect(current.turnStartedAt).toBeUndefined();
  expect(current.turnFirstTokenAt).toBeUndefined();
  expect(current.streamStatus).toBe("streaming");
  expect(p.store.get(stoppingTurnsAtom)[sid]).toBeUndefined();
  expect(current.messages.filter(m => m.status === "streaming")).toHaveLength(1);
  expect(current.messages.find(m => m.id === previous)?.parts).toContainEqual({ type: "text", text: "first partial" });
  expect(current.messages.at(-2)?.parts).toEqual([{ type: "text", text: second.text }]);
  p.wait();
  expect(p.runtime().statusMessage).toBe("");
  p.wait(second.admission_id, 6);
  expect(p.runtime().statusMessage).toBe(localized);
  act(() => {
    p.frame("message.delta", { text: "new content" }, second.admission_id, 6);
    // A non-buffered frame flushes the delta coalescer synchronously.
    p.frame("turn.phase", { phase: "streaming" }, second.admission_id, 6);
  });
  expect(p.runtime().messages.at(-1)?.parts).toContainEqual({ type: "text", text: "new content" });
  const { node } = openDetail(p);
  expect(node('[aria-label="停止回复"]')).toBeTruthy();
  fireEvent.click(node('[aria-label="停止回复"]'));
  await waitFor(() => expect(p.send).toHaveBeenCalledWith("session.interrupt", {
    session_id: sid, profile: owner, execution_generation: 6,
  }));
  act(() => p.frame("message.complete", { status: "complete" }, second.admission_id, 6));
});

it("resumes a previously unseen queued admission after completion even before generation assignment", async () => {
  const p = setup();
  await p.submit();
  act(() => p.frame("message.complete", { turn_id: tid, status: "complete", text: "first" }));
  const queued = { ...second, status: "queued", execution_generation: null };
  Object.assign(p.overrides, { running: false, execution_generation: 5, turn_started_at: 101, pending: [{ ...queued, admission_id: aid }] });
  await act(async () => { await p.resume(); });
  expect(p.resolution().runtimeIsBusy).toBe(false);
  p.overrides.pending = [queued];
  await act(async () => { await p.resume(); await p.resume(); });
  expect(p.resolution().runtimeIsBusy).toBe(true);
  expect(p.runtime().settledTurn).toBeUndefined();
  expect(p.runtime().turnStartedAt).toBeUndefined();
  expect(p.runtime().messages.filter(m => m.role === "user" && m.metadata?.clientMessageId === second.input_id)).toHaveLength(1);
  const id = p.runtime().activeAssistantId;
  act(() => p.frame("message.start", { turn_id: "turn-2" }, second.admission_id, 6));
  expect(p.runtime().activeAssistantId).toBe(id);
  expect(p.runtime().executionGeneration).toBe(6);
  expect(p.runtime().messages.filter(m => m.status === "streaming")).toHaveLength(1);
  expect(p.requests.filter(method => method === "prompt.submit")).toHaveLength(1);
});

it("joins running generation 6 without pending after generation 5 settled and survives history reconciliation", async () => {
  const p = setup();
  await p.submit();
  act(() => p.frame("message.complete", { turn_id: tid, status: "complete", text: "first" }));
  Object.assign(p.overrides, { running: true, execution_generation: 5, pending: [] });
  await act(async () => { await p.resume(); });
  expect(p.resolution().runtimeIsBusy).toBe(false);
  p.overrides.execution_generation = 6;
  await act(async () => { await p.resume(); });
  p.assertRunning();
  expect(p.runtime().executionGeneration).toBe(6);
  expect(p.runtime().turnStartedAt).toBeUndefined();
  expect(p.runtime().settledTurn).toBeUndefined();
  const id = p.runtime().activeAssistantId;
  act(() => p.frame("tool.start", { tool_id: "t6", name: "list" }, second.admission_id, 6));
  expect(p.runtime().activeAssistantId).toBe(id);
  expect(p.runtime().messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ type: "tool", toolCallId: "t6" }));
});

it("prefers the live binding over a later visit to a same-id profile when reconnecting without a mounted route", async () => {
  const p = setup();
  await p.submit();
  const id = p.runtime().activeAssistantId;
  rememberSessionProfile(sid, "copy");
  await act(async () => { await reattachActiveSessionAfterReconnect(); });
  const resumes = p.send.mock.calls.filter(([method]) => method === "session.resume");
  expect(resumes.at(-1)?.[1].profile).toBe(owner);
  expect(p.runtime().activeAssistantId).toBe(id);
  p.assertRunning();
});

it("sends retry_now to the mounted profile after another copy of the id entered the registry", async () => {
  const p = setup();
  await p.submit();
  const { view } = openDetail(p);
  act(() => p.frame("status.update", {
    kind: "provider_wait", text: "retrying", attempt: 2, max_attempts: 3,
    retry_in_s: 60, retry_at_ms: Date.now() + 60_000, can_retry_now: true,
  }));
  const retry = await view.findByRole("button", { name: "立即重试" });
  rememberSessionProfile(sid, "copy");
  fireEvent.click(retry);
  await waitFor(() => expect(p.send).toHaveBeenCalledWith("session.retry_now", { session_id: sid, profile: owner }));
});

it("rejects an unmounted resume of A that completes after B mounts", async () => {
  const p = setup();
  let finish!: (value: unknown) => void;
  const deferred = new Promise(resolve => { finish = resolve; });
  vi.spyOn(wire.client!, "request").mockImplementationOnce(() => deferred);
  await act(async () => {
    const resume = p.resume();
    p.store.set(mountedSessionOwnerAtom, { profile: owner, sessionIds: ["session-b"] });
    p.store.set(gwSessionIdAtom, "session-b");
    finish({ session_id: sid, running: true, execution_generation: 5 });
    await expect(resume).rejects.toThrow("当前对话已切换");
  });
  expect(p.store.get(gwSessionIdAtom)).toBe("session-b");
  expect(p.attached()).toBeUndefined();
  expect(p.store.get(chatRuntimeBySessionAtom)[sid]).toBeUndefined();
});

it("restores approval and clarification for the newly accepted generation after Stop", async () => {
  const p = setup();
  await p.submit();
  await p.stop();
  Object.assign(p.overrides, {
    running: true, execution_generation: 6, pending: [second],
    prompts: [
      { kind: "approval", prompt_id: "approval-2", execution_generation: 6, command: "list", choices: ["once", "deny"] },
      { kind: "clarify", prompt_id: "question-2", execution_generation: 6, question: "choose a folder" },
    ],
  });
  await act(async () => { await p.resume(); });
  expect(p.runtime().pendingApprovals).toMatchObject([{ requestId: "approval-2", executionGeneration: 6 }]);
  expect(p.runtime().pendingClarifications).toMatchObject([{ requestId: "question-2", executionGeneration: 6 }]);
});

it("retains the terminal admission fence after dropping detached rows", async () => {
  const p = setup();
  await p.submit();
  Object.assign(p.overrides, { running: false, pending: [] });
  await act(async () => { await p.resume(); });
  await waitFor(() => expect(p.runtime().streamStatus).toBe("idle"));
  expect(p.runtime().messages).toHaveLength(0);
  p.overrides.pending = [{ admission_id: aid, status: "queued", execution_generation: null }];
  await act(async () => { await p.resume(); });
  expect(p.resolution().runtimeIsBusy).toBe(false);
  p.overrides.pending = [{ ...second, status: "queued", execution_generation: null }];
  await act(async () => { await p.resume(); });
  expect(p.resolution().runtimeIsBusy).toBe(true);
  expect(p.runtime().messages.at(-2)?.parts).toEqual([{ type: "text", text: second.text }]);
});

it.each([
  ["session.info", "started"],
  ["session.resume", "started"],
  ["session.resume", "queued"],
] as const)("does not revive an admission stopped before message.start via %s (%s)", async (source, status) => {
  const p = setup();
  await p.submit({ deferStart: true });
  await p.stop();
  const stopped = p.runtime();
  expect(stopped.interrupted).toBe(true);
  expect(stopped.executionGeneration).toBeUndefined();
  expect(stopped.messages.at(-1)?.metadata?.admissionId).toBe(aid);
  const snapshot = {
    running: status === "started", execution_generation: 5,
    pending: [{ admission_id: aid, status, execution_generation: status === "started" ? 5 : null }],
  };
  if (source === "session.info") {
    act(() => p.frame("session.info", snapshot));
  } else {
    Object.assign(p.overrides, snapshot);
    await act(async () => { await p.resume(); });
  }
  p.wait();
  expect(p.runtime().interrupted).toBe(true);
  expect(p.runtime().activeAssistantId).toBe(stopped.activeAssistantId);
  expect(p.runtime().messages).toEqual(stopped.messages);
  expect(p.runtime().statusMessage).toBe("");
  expect(p.store.get(stoppingTurnsAtom)[sid]?.waiting).toBe(true);
  act(() => p.frame("message.complete", { status: "interrupted" }));
});
