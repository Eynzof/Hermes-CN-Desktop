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
  useMidTurnRouteControls,
} from "@/stores/session-route";
import { GooseComposer } from "./goose-composer";

const mockRequestConfigSet = vi.fn();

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

    // Emit ws_event route transition (session.updated) -> emits compact `model-a → model-b` notice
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
        text: "model-a → model-b",
        level: "system",
      }),
    );

    // Turn settles -> pending reasoning promotes to active effort
    rerender({ busy: false });
    await waitFor(() => expect(setPickedEffort).toHaveBeenCalledWith(["gw-1", "sess-1"], "high"));
    expect(result.current.pendingReasoningEffort).toBeNull();
    expect(formatRouteChangeNotice("claude-3", "gpt-5")).toBe("claude-3 → gpt-5");
    expect(formatRouteChangeNotice("same", "same")).toBe("");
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
});
