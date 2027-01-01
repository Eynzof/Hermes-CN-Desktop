// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetSessionRouteStoreForTests,
  formatRouteChangeNotice,
  recordSessionRouteAtom,
  readSessionRouteFromStore,
  useMidTurnRouteControls,
} from "@/stores/session-route";
import { GooseComposer } from "./goose-composer";

const mockRequestConfigSet = vi.fn();
let mockIsCanonicalGateway = true;

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      ...actual.getGatewayClient(),
      get isCanonicalGateway() {
        return mockIsCanonicalGateway;
      },
    }),
  };
});

vi.mock("@/lib/gateway-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-rpc")>();
  return {
    ...actual,
    requestConfigSet: (...args: unknown[]) => mockRequestConfigSet(...args),
  };
});

afterEach(() => {
  cleanup();
  mockRequestConfigSet.mockReset();
  mockIsCanonicalGateway = true;
  __resetSessionRouteStoreForTests();
});

describe("H246 0.1 mid-turn route unlock & deferred reasoning", () => {
  it("unlocks model picker button while loading when modelPicker.disabled is false and cancels pending route/reasoning pills", () => {
    const onCancelPendingRoute = vi.fn();
    const onCancelPendingReasoning = vi.fn();

    render(
      <MemoryRouter>
        <GooseComposer
          loading
          busySubmitMode="queue"
          modelPicker={{
            selected: { model: "claude-opus", provider: "anthropic" },
            pendingRoute: { model: "gpt-5.4", provider: "openai", token: "t2", state: "queued" },
            disabled: false,
            onSelect: vi.fn(),
          }}
          reasoningPicker={{
            value: "medium",
            onSelect: vi.fn(),
            disabled: false,
          }}
          onCancelPendingRoute={onCancelPendingRoute}
          pendingReasoningEffort="high"
          onCancelPendingReasoning={onCancelPendingReasoning}
        />
      </MemoryRouter>,
    );

    const modelBtn = document.querySelector<HTMLButtonElement>('button[data-role="model-picker"]')!;
    expect(modelBtn.disabled).toBe(false);

    const pendingRoutePill = screen.getByTestId("composer-pending-route");
    expect(pendingRoutePill.textContent).toContain("下轮将切换为 gpt-5.4");
    fireEvent.click(screen.getByRole("button", { name: "取消下轮模型切换" }));
    expect(onCancelPendingRoute).toHaveBeenCalledOnce();

    const pendingReasoningPill = screen.getByTestId("composer-pending-reasoning");
    expect(pendingReasoningPill.textContent).toContain("下轮思考：高");
    fireEvent.click(screen.getByRole("button", { name: "取消下轮思考深度切换" }));
    expect(onCancelPendingReasoning).toHaveBeenCalledOnce();
  });

  it("defers reasoning effort while busy without mutating active effort, promotes on settle, and announces route switch", async () => {
    const store = createStore();
    mockRequestConfigSet.mockResolvedValue({ status: "deferred", deferred: true, key: "reasoning", value: "high" });
    const setPickedEffort = vi.fn();
    const setSessionReasoningEffort = vi.fn(async () => ({ key: "reasoning", value: "high" }));
    const setSessionModel = vi.fn(async () => ({ key: "model", value: "model-a" }));
    const appendNotice = vi.fn();

    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    );

    // Seed initial authoritative route
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["sess-1", "gw-1"],
      route: { model: "model-a", provider: "p1", source: "session_pick", revision: 1, token: "tok1", pending: null, conflict: null },
      fromWireRouteView: true,
      origin: "rpc_resume",
    });

    const { result, rerender } = renderHook(
      ({ busy }: { busy: boolean }) =>
        useMidTurnRouteControls({
          ownerProfile: "default",
          taskId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          queueKey: null,
          runtimeIsBusy: busy,
          authoritativeRoute: {
            model: "model-a",
            provider: "p1",
            source: "session_pick",
            revision: 1,
            token: "tok1",
            pending: { model: "model-b", provider: "p2", token: "tok2", state: "queued" },
            conflict: null,
          },
          activeReasoningEffort: "low",
          ensureGatewaySession: async () => "gw-1",
          setSessionModel,
          setSessionReasoningEffort,
          setPickedEffort,
          appendNotice,
        }),
      { initialProps: { busy: true }, wrapper },
    );

    // Pick reasoning effort while busy -> does NOT mutate active effort via setPickedEffort
    await act(async () => {
      await result.current.onReasoningEffortSelect("high");
    });
    expect(setPickedEffort).not.toHaveBeenCalled();
    expect(result.current.pendingReasoningEffort).toBe("high");

    // Emit ws_event route transition (session.updated) -> emits localized route change notice
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "default",
        sessionIds: ["sess-1", "gw-1"],
        route: { model: "model-b", provider: "p2", source: "session_pick", revision: 2, token: "tok2", pending: null, conflict: null },
        fromWireRouteView: true,
        origin: "ws_event",
      });
    });
    await waitFor(() =>
      expect(appendNotice).toHaveBeenCalledWith({
        sessionId: "gw-1",
        text: "已将当前会话模型从 model-a 切换为 model-b，后续回复将使用新模型。",
        level: "system",
      }),
    );

    // Turn settles -> pending reasoning promotes to active effort
    rerender({ busy: false });
    await waitFor(() => expect(setPickedEffort).toHaveBeenCalledWith(["gw-1", "sess-1"], "high"));
    expect(result.current.pendingReasoningEffort).toBeNull();
    expect(formatRouteChangeNotice("claude-3", "gpt-5")).toBe(
      "已将当前会话模型从 claude-3 切换为 gpt-5，后续回复将使用新模型。",
    );
    expect(formatRouteChangeNotice("same", "same")).toBe("");
  });

  it("P0-1: hides cancel on canonical gateway and never optimistically clears pendingRoute on confirm_required/refused/error", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const routeWithPending = {
      model: "model-a",
      provider: "p1",
      source: "session_pick" as const,
      revision: 1,
      token: "tok1",
      pending: { model: "model-b", provider: "p2", token: "tok2", state: "queued" as const },
      conflict: null,
    };
    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["sess-1", "gw-1"],
      route: routeWithPending,
      fromWireRouteView: true,
      origin: "rpc_resume",
    });

    const setSessionModel = vi.fn();
    const appendNotice = vi.fn();
    const baseArgs = {
      ownerProfile: "default",
      taskId: "sess-1",
      restSessionId: "sess-1",
      runtimeSessionId: "gw-1",
      queueKey: null,
      runtimeIsBusy: true,
      authoritativeRoute: routeWithPending,
      activeReasoningEffort: "low" as const,
      ensureGatewaySession: async () => "gw-1",
      setSessionModel,
      setSessionReasoningEffort: vi.fn(),
      setPickedEffort: vi.fn(),
      appendNotice,
    };

    // Canonical gateway -> Core DEFERRED_PICK_PREFIX cannot be side-effect-free cancelled -> canCancelPendingRoute is false
    mockIsCanonicalGateway = true;
    const { result: canonicalResult, unmount } = renderHook(() => useMidTurnRouteControls(baseArgs), { wrapper });
    expect(canonicalResult.current.canCancelPendingRoute).toBe(false);
    unmount();

    // Non-canonical gateway -> canCancelPendingRoute is true, but MUST await confirmation before clearing
    mockIsCanonicalGateway = false;
    const { result } = renderHook(() => useMidTurnRouteControls(baseArgs), { wrapper });
    expect(result.current.canCancelPendingRoute).toBe(true);

    // 1. Server returns confirm_required -> keep pendingRoute & emit warning notice
    setSessionModel.mockResolvedValueOnce({ confirm_required: true, confirm_message: "需要二次确认" });
    await act(async () => { await result.current.onCancelPendingRoute(); });
    expect(readSessionRouteFromStore(store, "default", ["sess-1", "gw-1"])?.route.pending?.model).toBe("model-b");
    expect(appendNotice).toHaveBeenCalledWith(expect.objectContaining({ level: "warning", text: "需要二次确认" }));

    // 2. Server throws RPC error -> keep pendingRoute & emit error notice
    setSessionModel.mockRejectedValueOnce(new Error("rpc offline"));
    await act(async () => { await result.current.onCancelPendingRoute(); });
    expect(readSessionRouteFromStore(store, "default", ["sess-1", "gw-1"])?.route.pending?.model).toBe("model-b");
    expect(appendNotice).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));

    // 3. Server confirms cleanly -> now clear pendingRoute
    setSessionModel.mockResolvedValueOnce({ key: "model", value: "model-a" });
    await act(async () => { await result.current.onCancelPendingRoute(); });
    expect(readSessionRouteFromStore(store, "default", ["sess-1", "gw-1"])?.route.pending).toBeNull();
  });

  it("P0-2: keeps legacy gateway reasoning strictly client-deferred, cancels canonical deferred effort including null default, and converges across session switches", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const setPickedEffort = vi.fn();
    const setSessionReasoningEffort = vi.fn(async () => ({ key: "reasoning", value: "high" }));
    const appendNotice = vi.fn();

    // Part A: legacy non-canonical gateway MUST NOT call requestConfigSet mid-turn
    mockIsCanonicalGateway = false;
    const { result: legacyRes, rerender: rerenderLegacy, unmount: unmountLegacy } = renderHook(
      ({ taskId, busy }: { taskId: string; busy: boolean }) =>
        useMidTurnRouteControls({
          ownerProfile: "default",
          taskId,
          restSessionId: taskId,
          runtimeSessionId: `gw-${taskId}`,
          queueKey: null,
          runtimeIsBusy: busy,
          authoritativeRoute: null,
          activeReasoningEffort: "low",
          ensureGatewaySession: async () => `gw-${taskId}`,
          setSessionModel: vi.fn(),
          setSessionReasoningEffort,
          setPickedEffort,
          appendNotice,
        }),
      { initialProps: { taskId: "sess-a", busy: true }, wrapper },
    );

    await act(async () => { await legacyRes.current.onReasoningEffortSelect("high"); });
    expect(mockRequestConfigSet).not.toHaveBeenCalled();
    expect(legacyRes.current.pendingReasoningEffort).toBe("high");

    // Switch to idle session B -> must NOT promote A's effort onto B!
    rerenderLegacy({ taskId: "sess-b", busy: false });
    expect(legacyRes.current.pendingReasoningEffort).toBeNull();
    expect(setPickedEffort).not.toHaveBeenCalled();
    expect(setSessionReasoningEffort).not.toHaveBeenCalled();

    // Return to session A which settled while away -> automatically converges & applies on backend
    rerenderLegacy({ taskId: "sess-a", busy: false });
    await waitFor(() => expect(setPickedEffort).toHaveBeenCalledWith(["gw-sess-a", "sess-a"], "high"));
    await waitFor(() => expect(setSessionReasoningEffort).toHaveBeenCalledWith("gw-sess-a", "high", "default"));
    unmountLegacy();

    // Part B: canonical gateway picking activeEffort/cancelling when previousEffort === null sends value: ""
    mockIsCanonicalGateway = true;
    mockRequestConfigSet.mockResolvedValue({ status: "deferred", key: "reasoning", value: "xhigh" });
    const { result: canonicalRes } = renderHook(
      () =>
        useMidTurnRouteControls({
          ownerProfile: "default",
          taskId: "sess-c",
          restSessionId: "sess-c",
          runtimeSessionId: "gw-c",
          queueKey: null,
          runtimeIsBusy: true,
          authoritativeRoute: null,
          activeReasoningEffort: null,
          ensureGatewaySession: async () => "gw-c",
          setSessionModel: vi.fn(),
          setSessionReasoningEffort,
          setPickedEffort,
          appendNotice,
        }),
      { wrapper },
    );

    await act(async () => { await canonicalRes.current.onReasoningEffortSelect("xhigh"); });
    expect(canonicalRes.current.pendingReasoningEffort).toBe("xhigh");

    // Cancel with previousEffort === null -> sends value: "" (unpin_reasoning)
    mockRequestConfigSet.mockResolvedValueOnce({ status: "deferred", key: "reasoning", value: "" });
    await act(async () => { await canonicalRes.current.onCancelPendingReasoning(); });
    expect(mockRequestConfigSet).toHaveBeenLastCalledWith({
      session_id: "gw-c",
      key: "reasoning",
      value: "",
      profile: "default",
    });
    expect(canonicalRes.current.pendingReasoningEffort).toBeNull();
  });

  it("H354: supports resetting reasoning effort to follow default (null) both idle and deferred mid-turn", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const setPickedEffort = vi.fn();
    const setSessionReasoningEffort = vi.fn(async () => ({ key: "reasoning" }));
    mockRequestConfigSet.mockResolvedValue({ status: "deferred", deferred: true, key: "reasoning", value: "" });

    const { result, rerender } = renderHook(
      ({ busy }: { busy: boolean }) =>
        useMidTurnRouteControls({
          ownerProfile: "default",
          taskId: "sess-d",
          restSessionId: "sess-d",
          runtimeSessionId: "gw-d",
          queueKey: null,
          runtimeIsBusy: busy,
          authoritativeRoute: null,
          activeReasoningEffort: "high",
          ensureGatewaySession: async () => "gw-d",
          setSessionModel: vi.fn(),
          setSessionReasoningEffort,
          setPickedEffort,
          appendNotice: vi.fn(),
        }),
      { initialProps: { busy: true }, wrapper },
    );

    // Mid-turn reset to「跟随默认」queues deferred reset ("default") and sends value: ""
    await act(async () => { await result.current.onReasoningEffortSelect(null); });
    expect(mockRequestConfigSet).toHaveBeenLastCalledWith({
      session_id: "gw-d",
      key: "reasoning",
      value: "",
      profile: "default",
    });
    expect(result.current.pendingReasoningEffort).toBe("default");

    // Settle promotes local picked effort to null (follow default)
    rerender({ busy: false });
    await waitFor(() => expect(setPickedEffort).toHaveBeenCalledWith(["gw-d", "sess-d"], null));
    expect(result.current.pendingReasoningEffort).toBeNull();

    // Idle reset to「跟随默认」calls setSessionReasoningEffort with null
    await act(async () => { await result.current.onReasoningEffortSelect(null); });
    expect(setSessionReasoningEffort).toHaveBeenCalledWith("gw-d", null, "default");
  });
});

describe("H246 1.6 focus restore after model selection", () => {
  it("restores focus to composer textarea after selecting a model unless user clicked elsewhere", async () => {
    const onSelect = vi.fn(async () => {});
    const outsideBtn = document.createElement("button");
    outsideBtn.textContent = "外部按钮";
    document.body.appendChild(outsideBtn);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <GooseComposer
            modelPicker={{
              selected: { model: "gpt-4o", provider: "openai" },
              initialOptions: {
                model: "gpt-4o",
                provider: "openai",
                providers: [
                  {
                    slug: "openai",
                    label: "OpenAI",
                    configured: true,
                    models: ["gpt-4o", "gpt-5.4"],
                  },
                ],
              },
              onSelect,
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    const modelBtn = document.querySelector<HTMLButtonElement>('button[data-role="model-picker"]')!;
    fireEvent.click(modelBtn);

    const targetOption = await screen.findByText("gpt-5.4");
    fireEvent.click(targetOption);

    await waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
    await waitFor(() => expect(document.activeElement).toBe(textarea));

    outsideBtn.remove();
  });

  it("P2: does not steal focus back to textarea when model selection fails and error modal remains open", async () => {
    const onSelect = vi.fn(async () => { throw new Error("provider rejected model"); });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <GooseComposer
            modelPicker={{
              selected: { model: "gpt-4o", provider: "openai" },
              initialOptions: {
                model: "gpt-4o",
                provider: "openai",
                providers: [{ slug: "openai", label: "OpenAI", configured: true, models: ["gpt-4o", "gpt-5.4"] }],
              },
              onSelect,
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    fireEvent.click(document.querySelector<HTMLButtonElement>('button[data-role="model-picker"]')!);
    fireEvent.click(await screen.findByText("gpt-5.4"));

    await waitFor(() => expect(screen.getByText(/操作失败，请稍后重试/)).toBeTruthy());
    await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
    expect(document.activeElement).not.toBe(textarea);
  });
});
