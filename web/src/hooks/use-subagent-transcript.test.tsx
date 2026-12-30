// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  enabled = true,
  running = false,
  pollIntervalMs = 3_000,
}: {
  sessionId: string;
  subagentId: string;
  enabled?: boolean;
  running?: boolean;
  pollIntervalMs?: number;
}) {
  const state = useSubagentTranscript({ sessionId, subagentId, enabled, running, pollIntervalMs });
  return (
    <div>
      <span data-testid="source">{state.source}</span>
      <span data-testid="available">{String(state.available)}</span>
      <span data-testid="loading">{String(state.loading)}</span>
      <span data-testid="loading-more">{String(state.loadingMore)}</span>
      <span data-testid="has-more">{String(state.hasMore)}</span>
      <span data-testid="rows">{state.rows.map((r) => r.text).join("|")}</span>
      <span data-testid="tail">{state.tailText}</span>
      <span data-testid="child">{state.childSessionId ?? ""}</span>
      <button type="button" data-testid="load-more" onClick={() => void state.loadMore()}>
        loadMore
      </button>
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

  it("H273 P2: resets loading when enabled flips false or connection drops on the SAME subagentId", () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    mocks.requestSubagentTranscript.mockImplementation(() => new Promise(() => {}));

    const { rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-same" enabled running={false} />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("true");

    // Flipping enabled=false on the exact same subagentId clears loading immediately.
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-same" enabled={false} running={false} />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("false");

    // Re-enable -> loading true again, then drop connection on the SAME subagentId -> loading resets false.
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-same" enabled running={false} />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("true");

    act(() => {
      store.set(gwConnectionAtom, "closed");
    });
    expect(screen.getByTestId("loading").textContent).toBe("false");
  });

  it("H273 P2: schedules one quiet incremental catch-up when running flips true->false while initial fetch is still in-flight", async () => {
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
        subagent_id: "sa-race",
        available: true,
        running: false,
        next_cursor: "cur-final",
        reset: false,
        rows: [{ role: "assistant", row_kind: "message", text: "final summary turn" }],
      });

    const { rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-race" running />
      </Provider>,
    );
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);

    // Child finishes BEFORE the initial fetch resolves!
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-race" running={false} />
      </Provider>,
    );
    // Must not fire an overlapping second call while initial is still in-flight.
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);

    // Resolve initial request -> hook immediately schedules one quiet catch-up with its cursor.
    await act(async () => {
      resolveInitial({
        session_id: "sess-1",
        subagent_id: "sa-race",
        available: true,
        running: true,
        next_cursor: "cur-1",
        reset: false,
        rows: [{ role: "assistant", row_kind: "message", text: "initial turn" }],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(2);
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenLastCalledWith(
      "sess-1",
      "sa-race",
      expect.objectContaining({ cursor: "cur-1", order: "oldest" }),
    );
    expect(screen.getByTestId("rows").textContent).toBe("initial turn|final summary turn");
  });

  it("H273 P2: loads earlier pages on demand via loadMore() with cursor pagination on finished transcripts", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    mocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: false,
        next_cursor: "cur-older-1",
        reset: false,
        rows: [
          { row_id: 201, role: "assistant", row_kind: "message", text: "recent-1" },
          { row_id: 202, role: "assistant", row_kind: "message", text: "recent-2" },
        ],
      })
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: false,
        next_cursor: null,
        reset: false,
        rows: [
          { row_id: 1, role: "user", row_kind: "message", text: "earlier-1" },
          { row_id: 2, role: "assistant", row_kind: "message", text: "earlier-2" },
        ],
      });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-long" running={false} />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe("recent-1|recent-2");
    });
    expect(screen.getByTestId("has-more").textContent).toBe("true");
    expect(mocks.requestSubagentTranscript).toHaveBeenNthCalledWith(
      1,
      "sess-1",
      "sa-long",
      expect.objectContaining({ order: "latest", cursor: undefined }),
    );

    fireEvent.click(screen.getByTestId("load-more"));

    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe(
        "earlier-1|earlier-2|recent-1|recent-2",
      );
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenNthCalledWith(
      2,
      "sess-1",
      "sa-long",
      expect.objectContaining({ order: "latest", cursor: "cur-older-1" }),
    );
    expect(screen.getByTestId("has-more").textContent).toBe("false");
  });
});
