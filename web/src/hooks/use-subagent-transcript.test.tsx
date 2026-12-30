// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import { gwConnectionAtom } from "@/stores/chat";

const mocks = vi.hoisted(() => ({
  requestSubagentTranscript: vi.fn(),
  requestSubagentTail: vi.fn(),
}));

vi.mock("@/lib/subagent-rpc", () => ({
  requestSubagentTranscript: mocks.requestSubagentTranscript,
  requestSubagentTail: mocks.requestSubagentTail,
}));

import {
  __resetSubagentTranscriptUnsupportedLatchForTests,
  useSubagentTranscript,
} from "./use-subagent-transcript";

function Probe({
  sessionId,
  subagentId,
  running = false,
  pollIntervalMs = 3_000,
}: {
  sessionId: string;
  subagentId: string;
  running?: boolean;
  pollIntervalMs?: number;
}) {
  const state = useSubagentTranscript({ sessionId, subagentId, running, pollIntervalMs });
  return (
    <div>
      <span data-testid="source">{state.source}</span>
      <span data-testid="available">{String(state.available)}</span>
      <span data-testid="loading">{String(state.loading)}</span>
      <span data-testid="rows">{state.rows.map((r) => r.text).join("|")}</span>
      <span data-testid="tail">{state.tailText}</span>
      <span data-testid="child">{state.childSessionId ?? ""}</span>
    </div>
  );
}

beforeEach(() => {
  mocks.requestSubagentTranscript.mockReset();
  mocks.requestSubagentTail.mockReset();
  __resetSubagentTranscriptUnsupportedLatchForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSubagentTranscript", () => {
  it("loads structured rows from session.transcript(subagent_id)", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    mocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-1",
      available: true,
      running: false,
      child_session_id: "child-99",
      next_cursor: "c1",
      reset: false,
      rows: [
        { role: "user", row_kind: "message", text: "Check logs" },
        { role: "assistant", row_kind: "message", text: "Handshake took 38ms" },
      ],
    });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-1" />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("source").textContent).toBe("transcript");
    });
    expect(screen.getByTestId("available").textContent).toBe("true");
    expect(screen.getByTestId("rows").textContent).toBe("Check logs|Handshake took 38ms");
    expect(screen.getByTestId("child").textContent).toBe("child-99");
    expect(mocks.requestSubagentTail).not.toHaveBeenCalled();
  });

  it("falls back to subagent.tail when session.transcript reports available: false", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    mocks.requestSubagentTranscript.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-live",
      available: false,
      running: true,
      next_cursor: null,
      reset: true,
      rows: [],
    });
    mocks.requestSubagentTail.mockResolvedValue({
      subagent_id: "sa-live",
      available: true,
      text: "running cargo check...",
      truncated: false,
    });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-live" running={false} />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("source").textContent).toBe("tail");
    });
    expect(screen.getByTestId("available").textContent).toBe("true");
    expect(screen.getByTestId("tail").textContent).toBe("running cargo check...");
  });

  it("P2-10: latches -32601 unsupported session.transcript per connection generation so subsequent polls only call subagent.tail", async () => {
    vi.useFakeTimers();
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    mocks.requestSubagentTranscript.mockRejectedValue(new GatewayRpcError(-32601, "Method not found"));
    mocks.requestSubagentTail
      .mockResolvedValueOnce({
        subagent_id: "sa-old",
        available: true,
        text: "tail tick 1",
        truncated: false,
      })
      .mockResolvedValueOnce({
        subagent_id: "sa-old",
        available: true,
        text: "tail tick 2",
        truncated: false,
      });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-old" running pollIntervalMs={3_000} />
      </Provider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);
    expect(mocks.requestSubagentTail).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("tail").textContent).toBe("tail tick 1");

    // Next 3s poll skips session.transcript completely and calls subagent.tail directly.
    await act(async () => {
      vi.advanceTimersByTime(3_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);
    expect(mocks.requestSubagentTail).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("tail").textContent).toBe("tail tick 2");
  });

  it("P1-7: avoids overlapping 3s poll starvation, does quiet incremental catch-up on running->false, and resets loading on identity switch", async () => {
    vi.useFakeTimers();
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    let resolveInitial!: (value: unknown) => void;
    mocks.requestSubagentTranscript
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitial = resolve;
          }),
      )
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-live",
        available: true,
        running: false,
        next_cursor: "cur-2",
        reset: false,
        rows: [{ role: "assistant", row_kind: "message", text: "final row" }],
      });

    const { rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-live" running pollIntervalMs={3_000} />
      </Provider>,
    );

    expect(screen.getByTestId("loading").textContent).toBe("true");
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);

    // Slow initial request (>3s): poll tick MUST NOT overlap or starve the in-flight request.
    await act(async () => {
      vi.advanceTimersByTime(3_500);
      await Promise.resolve();
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);

    // Resolve initial request cleanly.
    await act(async () => {
      resolveInitial({
        session_id: "sess-1",
        subagent_id: "sa-live",
        available: true,
        running: true,
        next_cursor: "cur-1",
        reset: false,
        rows: [{ role: "assistant", row_kind: "message", text: "row 1" }],
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("loading").textContent).toBe("false");
    expect(screen.getByTestId("rows").textContent).toBe("row 1");

    // Transition running: true -> false performs quiet incremental catch-up with cursor (no loading flicker).
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-live" running={false} pollIntervalMs={3_000} />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("false");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(2);
    expect(mocks.requestSubagentTranscript).toHaveBeenLastCalledWith(
      "sess-1",
      "sa-live",
      expect.objectContaining({ cursor: "cur-1" }),
    );
    expect(screen.getByTestId("rows").textContent).toBe("row 1|final row");

    // Switching to another subagent while disconnected clears loading instead of sticking true.
    mocks.requestSubagentTranscript.mockImplementationOnce(() => new Promise(() => {}));
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-next" running={false} />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("true");

    act(() => {
      store.set(gwConnectionAtom, "closed");
    });
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-other" running={false} />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("false");
  });
});
