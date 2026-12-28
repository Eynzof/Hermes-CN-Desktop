// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeCanonicalResult } from "@hermes/gateway-client";
import { applyGatewayEventAtom, chatRuntimeBySessionAtom } from "@/stores/chat";
import { recordSessionRouteAtom } from "@/stores/session-route";
import { activeProfileAtom } from "@/stores/ui";
import { useGateway } from "./use-gateway";
import { useSubmitRecoverablePrompt } from "./use-submit-recoverable-prompt";

const { gatewayRequest, submitOperation } = vi.hoisted(() => ({
  gatewayRequest: vi.fn(),
  submitOperation: vi.fn(),
}));

vi.mock("@/lib/session-mutations", async (original) => ({
  ...await original<typeof import("@/lib/session-mutations")>(),
  fetchSessionMutationSnapshot: async () => ({ exists: true, runtime_revision: 3, runtime_generation: 4 }),
}));

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      state: "open",
      isCanonicalGateway: true,
      supportsRouteGuard: true,
      confirmedWithoutRouteGuard: false,
      describeState: "resolved",
      hasCapability: (c: string) => c === "route-guard-v1",
      enableAutoReconnect: vi.fn(),
      disableAutoReconnect: vi.fn(),
      onState: () => () => {},
      onAny: () => () => {},
      on: () => () => {},
      request: gatewayRequest, submitOperation,
    }),
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const routeA = {
  model: "qwen3:32b",
  provider: "custom:strata",
  source: "session_pick" as const,
  revision: 2,
  token: "rt1:11111111111111111111111111111111",
  pending: null,
  conflict: null,
};

function setup() {
  const store = createStore();
  store.set(activeProfileAtom, "chief");
  store.set(recordSessionRouteAtom, {
    profile: "chief",
    sessionIds: ["gw-s1"],
    route: routeA,
    fromWireRouteView: true,
    origin: "rpc_resume",
  });
  const queryClient = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <Provider store={store}>{children}</Provider>
    </QueryClientProvider>
  );
  const { result } = renderHook(
    () => {
      const gateway = useGateway();
      const submit = useSubmitRecoverablePrompt(gateway);
      return { gateway, submit };
    },
    { wrapper },
  );
  return { store, result };
}

describe("end-to-end streaming turn completion with independent admission_id and turn_id (Round 2 P0 #1)", () => {
  it("completes cleanly without hanging in streaming or spawning a duplicate bubble when receipt returns only admission_id and stream events emit an independent turn_id", async () => {
    const { store, result } = setup();
    let capturedClientId: string | undefined;
    gatewayRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "prompt.submit") {
        capturedClientId = String(params.client_message_id ?? "");
        // Simulate real canonical receipt normalized from { admission_id: "adm-1", status: "started" }.
        return normalizeCanonicalResult(
          "prompt.submit",
          { admission_id: "adm-1", status: "started" },
          params,
        );
      }
      return {};
    });

    await act(async () => {
      await result.current.submit(
        {
          kind: "existing",
          sessionId: "gw-s1",
          ownerProfile: "chief",
          expectedRoute: routeA.token,
          awaitAdmission: true,
          connect: async () => "gw-s1",
        },
        { text: "你好", attachments: [] },
        { updateAttachment: vi.fn() },
      );
    });

    expect(capturedClientId).toBeTruthy();

    // Stream emits independent turn_id="turn-999" (distinct from admission_id="adm-1").
    act(() => {
      store.set(applyGatewayEventAtom, {
        type: "message.start",
        session_id: "gw-s1",
        turn_id: "turn-999",
        admission_id: "adm-1",
        payload: { turn_id: "turn-999" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.delta",
        session_id: "gw-s1",
        turn_id: "turn-999",
        payload: { text: "hello from turn-999" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.complete",
        session_id: "gw-s1",
        turn_id: "turn-999",
        payload: { text: "hello from turn-999", status: "complete" },
      } as never);
    });

    const runtime = store.get(chatRuntimeBySessionAtom)["gw-s1"]!;
    // Must NOT remain stuck in streaming ("正在唤醒 Hermes…") and must NOT have duplicate assistant bubbles.
    expect(runtime.streamStatus).toBe("complete");
    expect(runtime.activeAssistantId).toBeUndefined();
    const assistants = runtime.messages.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.status).toBe("complete");
    expect(assistants[0]?.parts).toEqual([{ type: "text", text: "hello from turn-999" }]);
  });

  it("collapses an early message.start/complete arriving BEFORE prompt.submit admission_id receipt into the single optimistic bubble", async () => {
    const { store, result } = setup();
    let resolveReceipt!: (v: unknown) => void;
    gatewayRequest.mockImplementation((method: string, params: Record<string, unknown>) => {
      if (method === "prompt.submit") {
        return new Promise((resolve) => {
          resolveReceipt = (raw) =>
            resolve(normalizeCanonicalResult("prompt.submit", raw, params));
        });
      }
      return Promise.resolve({});
    });

    let submitDone!: Promise<void>;
    act(() => {
      submitDone = result.current.submit(
        {
          kind: "existing",
          sessionId: "gw-s1",
          ownerProfile: "chief",
          expectedRoute: routeA.token,
          awaitAdmission: true,
          connect: async () => "gw-s1",
        },
        { text: "快速回合", attachments: [] },
        { updateAttachment: vi.fn() },
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    // Events with distinct turn_id finish BEFORE receipt returns.
    act(() => {
      store.set(applyGatewayEventAtom, {
        type: "message.start",
        session_id: "gw-s1",
        turn_id: "turn-fast",
        admission_id: "adm-fast",
        payload: { turn_id: "turn-fast" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.delta",
        session_id: "gw-s1",
        turn_id: "turn-fast",
        payload: { text: "fast reply" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.complete",
        session_id: "gw-s1",
        turn_id: "turn-fast",
        payload: { text: "fast reply", status: "complete" },
      } as never);
    });

    await act(async () => {
      resolveReceipt({ admission_id: "adm-fast", status: "started" });
      await submitDone;
    });

    const runtime = store.get(chatRuntimeBySessionAtom)["gw-s1"]!;
    expect(runtime.streamStatus).toBe("complete");
    expect(runtime.activeAssistantId).toBeUndefined();
    const assistants = runtime.messages.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.status).toBe("complete");
    expect(assistants[0]?.parts).toEqual([{ type: "text", text: "fast reply" }]);
  });

  it("P1-1: collapses late queued receipt arriving AFTER message.start/complete into single completed bubble instead of hanging in streaming", async () => {
    const { store, result } = setup();
    let resolveReceipt!: (v: unknown) => void;
    gatewayRequest.mockImplementation((method: string, params: Record<string, unknown>) => {
      if (method === "prompt.submit") {
        return new Promise((resolve) => {
          resolveReceipt = (raw) =>
            resolve(normalizeCanonicalResult("prompt.submit", raw, params));
        });
      }
      return Promise.resolve({});
    });

    let submitDone!: Promise<void>;
    act(() => {
      submitDone = result.current.submit(
        {
          kind: "existing",
          sessionId: "gw-s1",
          ownerProfile: "chief",
          expectedRoute: routeA.token,
          awaitAdmission: true,
          connect: async () => "gw-s1",
        },
        { text: "排队晚回执", attachments: [] },
        { updateAttachment: vi.fn() },
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    // Stream events for admission_id="adm-q" start and complete BEFORE the queued receipt arrives!
    act(() => {
      store.set(applyGatewayEventAtom, {
        type: "message.start",
        session_id: "gw-s1",
        turn_id: "turn-q",
        admission_id: "adm-q",
        payload: { turn_id: "turn-q" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.delta",
        session_id: "gw-s1",
        turn_id: "turn-q",
        payload: { text: "queued fast reply" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.complete",
        session_id: "gw-s1",
        turn_id: "turn-q",
        payload: { text: "queued fast reply", status: "complete" },
      } as never);
    });

    await act(async () => {
      resolveReceipt({ admission_id: "adm-q", status: "queued" });
      await submitDone;
    });

    const runtime = store.get(chatRuntimeBySessionAtom)["gw-s1"]!;
    expect(runtime.streamStatus).toBe("complete");
    expect(runtime.activeAssistantId).toBeUndefined();
    const assistants = runtime.messages.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.status).toBe("complete");
    expect(assistants[0]?.parts).toEqual([{ type: "text", text: "queued fast reply" }]);
  });

  it.each(["started", "queued"])("%s bubble X rejects a foreign Y, then receives its own turn", async (status) => {
    const { store, result } = setup();
    gatewayRequest.mockImplementation(async (method: string, params: Record<string, unknown>) => {
      if (method === "prompt.submit") {
        return normalizeCanonicalResult(
          "prompt.submit",
          { admission_id: "adm-X", status },
          params,
        );
      }
      return {};
    });

    await act(async () => {
      await result.current.submit(
        {
          kind: "existing",
          sessionId: "gw-s1",
          ownerProfile: "chief",
          expectedRoute: routeA.token,
          awaitAdmission: true,
          connect: async () => "gw-s1",
        },
        { text: "排队等待 X", attachments: [] },
        { updateAttachment: vi.fn() },
      );
    });

    // Foreign admission_id="adm-Y" (e.g., earlier queued turn or another turn) starts and completes.
    act(() => {
      store.set(applyGatewayEventAtom, {
        type: "message.start",
        session_id: "gw-s1",
        turn_id: "turn-Y",
        admission_id: "adm-Y",
        payload: { turn_id: "turn-Y" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.delta",
        session_id: "gw-s1",
        turn_id: "turn-Y",
        payload: { text: "reply for Y" },
      } as never);
      store.set(applyGatewayEventAtom, {
        type: "message.complete",
        session_id: "gw-s1",
        turn_id: "turn-Y",
        payload: { text: "reply for Y", status: "complete" },
      } as never);
    });

    const afterY = store.get(chatRuntimeBySessionAtom)["gw-s1"]!;
    const bubbleX = afterY.messages.find((m) => m.role === "assistant" && m.metadata?.admissionId === "adm-X");
    expect(bubbleX).toBeDefined();
    expect(bubbleX?.parts.some((p) => p.type === "text")).toBe(false);
    expect(bubbleX?.metadata?.gatewayTurnId).toBeUndefined();
    const bubbleY = afterY.messages.find((m) => m.metadata?.admissionId === "adm-Y");
    expect(bubbleY?.parts).toEqual([{ type: "text", text: "reply for Y" }]);
    act(() => {
      for (const type of ["message.start", "message.complete"]) {
        store.set(applyGatewayEventAtom, {
          type, session_id: "gw-s1", turn_id: "turn-X", admission_id: "adm-X",
          payload: type === "message.start" ? {} : { text: "reply for X", status: "complete" },
        } as never);
      }
    });
    const final = store.get(chatRuntimeBySessionAtom)["gw-s1"]!;
    expect(final.messages.find((m) => m.id === bubbleX!.id)).toMatchObject({
      metadata: { gatewayTurnId: "turn-X" }, status: "complete", parts: [{ type: "text", text: "reply for X" }],
    });
  });
});


describe("revision-fenced rewrite turn identity", () => {
  it.each(["edit", "regenerate"] as const)("keeps one assistant for %s with distinct admission and turn", async op => {
    const { store, result } = setup();
    submitOperation.mockResolvedValueOnce({ client_message_id: "input", admission_id: "A", status: "started" });
    const common = { profile: "chief", submissionId: "input", expectedRoute: routeA.token };
    await act(async () => {
      const gw = result.current.gateway;
      if (op === "edit") await gw.editSessionMessage("gw-s1", { ...common, rowId: 15, text: "new", keepOriginal: true });
      else await gw.regenerateSessionMessage("gw-s1", { ...common, targetRowId: 15, targetText: "new" });
    });
    expect(submitOperation).toHaveBeenCalledWith(expect.objectContaining({
      op, submission_id: "input", rewind_request_id: expect.any(String), target_message_id: 15,
      expected_generation: 4, expected_revision: 3, frozen_payload: { text: "new", expected_route: routeA.token, attachments: [] },
    }));
    const assistants = () => store.get(chatRuntimeBySessionAtom)["gw-s1"]!.messages.filter(m => m.role === "assistant");
    expect(assistants()[0].metadata?.gatewayTurnId).toBeUndefined();
    act(() => {
      for (const type of ["message.start", "message.delta", "message.complete"]) {
        store.set(applyGatewayEventAtom, { type, session_id: "gw-s1", admission_id: "A", turn_id: "T",
          payload: type === "message.start" ? {} : { text: "reply", status: "complete" } } as never);
      }
    });
    expect(assistants()).toHaveLength(1);
    expect(assistants()[0]).toMatchObject({ status: "complete", metadata: { gatewayTurnId: "T", admissionId: "A" } });
  });
});

it("settles an optimistic send if the idempotent reply already reports terminal", async () => {
  const { store, result } = setup();
  gatewayRequest.mockImplementation(async method => method === "prompt.submit"
    ? { status: "terminal", admission_id: "A" } : {});
  await act(async () => {
    await result.current.gateway.sendPrompt("gw-s1", "already done", { submissionId: "stable" });
  });
  const runtime = store.get(chatRuntimeBySessionAtom)["gw-s1"]!;
  expect(runtime.activeAssistantId).toBeUndefined();
  expect(runtime.streamStatus).toBe("idle");
  expect(runtime.settledTurn).toMatchObject({ admissionId: "A", inputId: "stable" });
});
