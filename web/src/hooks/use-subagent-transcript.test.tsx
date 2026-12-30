// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAppVisibilityForTests, setNativeWindowHidden } from "@/lib/app-visibility";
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
      <span data-testid="auth-running">{String(state.authoritativeRunning)}</span>
      <span data-testid="error">{state.error ?? ""}</span>
      <span data-testid="load-more-error">{String(Boolean(state.loadMoreError))}</span>
      <span data-testid="rows">{state.rows.map((r) => `${r.row_kind ?? "message"}:${r.text ?? r.content ?? ""}`).join("|")}</span>
      <span data-testid="tail">{state.tailText}</span>
      <span data-testid="child">{state.childSessionId ?? ""}</span>
      <button type="button" data-testid="load-more" onClick={() => void state.loadMore()}>
        loadMore
      </button>
      <button
        type="button"
        data-testid="quiet-refresh"
        onClick={() => void state.refresh({ quiet: true })}
      >
        quietRefresh
      </button>
    </div>
  );
}

beforeEach(() => {
  mocks.requestSubagentTranscript.mockReset();
  mocks.requestSubagentTail.mockReset();
  __resetAppVisibilityForTests();
  __resetSubagentTranscriptUnsupportedLatchForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetAppVisibilityForTests();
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
    expect(screen.getByTestId("auth-running").textContent).toBe("false");
    expect(screen.getByTestId("rows").textContent).toBe("message:Check logs|message:Handshake took 38ms");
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
        next_cursor: "cur-older-1",
        reset: true,
        rows: [
          { row_id: 201, role: "assistant", row_kind: "message", text: "row 201" },
          { row_id: 202, role: "assistant", row_kind: "message", text: "final row" },
        ],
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
        reset: true,
        rows: [{ row_id: 1, role: "assistant", row_kind: "message", text: "row 1" }],
      });
      await Promise.resolve();
    });
    expect(screen.getByTestId("loading").textContent).toBe("false");
    expect(screen.getByTestId("rows").textContent).toBe("message:row 1");

    // Transition running: true -> false switches to quiet `order: "latest"` catch-up.
    // Because `[1]` and `[201, 202]` are disjoint (rows 2..200 in the middle), replace cleanly
    // without creating a silent middle gap and keep `hasMore=true` so loadMore reaches middle pages.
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
      expect.objectContaining({ cursor: undefined, order: "latest" }),
    );
    expect(screen.getByTestId("rows").textContent).toBe("message:row 201|message:final row");
    expect(screen.getByTestId("has-more").textContent).toBe("true");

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

  it("H273 P1-6: schedules one quiet latest catch-up when running flips true->false while initial fetch is still in-flight", async () => {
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
        next_cursor: "cur-older",
        reset: true,
        rows: [
          { row_id: 210, role: "assistant", row_kind: "message", text: "final summary turn" },
        ],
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

    // Resolve initial request -> hook immediately schedules one quiet order:"latest" catch-up.
    await act(async () => {
      resolveInitial({
        session_id: "sess-1",
        subagent_id: "sa-race",
        available: true,
        running: true,
        next_cursor: "cur-1",
        reset: true,
        rows: [{ row_id: 1, role: "assistant", row_kind: "message", text: "initial turn" }],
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
      expect.objectContaining({ cursor: undefined, order: "latest" }),
    );
    expect(screen.getByTestId("rows").textContent).toBe("message:final summary turn");
    expect(screen.getByTestId("has-more").textContent).toBe("true");
  });

  it("H273 R2 P1 & P2-2: ignores real Core reset:true on overlapping tail_refresh, preserves boundary compaction handoff & cursor, and replaces disjoint tails without a silent middle gap", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    mocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: false,
        next_cursor: "cur-older-1",
        reset: true,
        rows: [
          { row_id: 201, role: "assistant", row_kind: "message", text: "recent-1" },
          { row_id: 202, role: "assistant", row_kind: "message", text: "recent-2" },
        ],
      })
      .mockRejectedValueOnce(new Error("older page timeout"))
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: false,
        next_cursor: "cur-older-2",
        reset: false,
        rows: [
          // Compaction handoff shares row_id 201 with existing message row -> MUST survive both loadMore and tail_refresh!
          { row_id: 50, role: "user", row_kind: "message", text: "earlier-1" },
          { row_id: 201, role: "system", row_kind: "compaction", text: "handoff-summary" },
        ],
      })
      // Overlapping cursor-less tail_refresh (real Core ALWAYS sets reset: true when cursor is omitted!)
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: true,
        next_cursor: "cur-tail-ignored",
        reset: true,
        rows: [
          { row_id: 201, role: "assistant", row_kind: "message", text: "recent-1" },
          { row_id: 202, role: "assistant", row_kind: "message", text: "recent-2" },
          { row_id: 203, role: "assistant", row_kind: "message", text: "continued-turn" },
        ],
      })
      // Disjoint tail_refresh > limit ahead ([251..450], no overlap with maxExistingRowId=203)
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: true,
        next_cursor: "cur-before-251",
        reset: true,
        rows: [
          { row_id: 251, role: "assistant", row_kind: "message", text: "jumped-251" },
          { row_id: 450, role: "assistant", row_kind: "message", text: "jumped-450" },
        ],
      })
      // Subsequent loadMore MUST use the new disjoint tail's cursor ("cur-before-251") to reach middle pages!
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-long",
        available: true,
        running: false,
        next_cursor: "cur-before-204",
        reset: false,
        rows: [{ row_id: 220, role: "assistant", row_kind: "message", text: "middle-220" }],
      });

    const { rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-long" running={false} />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe("message:recent-1|message:recent-2");
    });
    expect(screen.getByTestId("has-more").textContent).toBe("true");

    // Failed loadMore surfaces error + loadMoreError=true without losing cursor/rows.
    fireEvent.click(screen.getByTestId("load-more"));
    await waitFor(() => {
      expect(screen.getByTestId("error").textContent).toBe("older page timeout");
    });
    expect(screen.getByTestId("load-more-error").textContent).toBe("true");
    expect(screen.getByTestId("has-more").textContent).toBe("true");

    // Retry loadMore succeeds and keeps compaction row sharing row_id=201 alongside message:201.
    fireEvent.click(screen.getByTestId("load-more"));
    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe(
        "message:earlier-1|compaction:handoff-summary|message:recent-1|message:recent-2",
      );
    });
    expect(screen.getByTestId("error").textContent).toBe("");

    // Resuming via subagent.continue (`running: false -> true`) fires cursor-less tail_refresh
    // where real Core returns `reset: true`. Because 201 <= 202 (overlap), earlier pages AND
    // boundary `compaction:handoff-summary` AND older cursor MUST all survive!
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-long" running />
      </Provider>,
    );
    expect(screen.getByTestId("loading").textContent).toBe("false");
    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe(
        "message:earlier-1|compaction:handoff-summary|message:recent-1|message:recent-2|message:continued-turn",
      );
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenLastCalledWith(
      "sess-1",
      "sa-long",
      expect.objectContaining({ order: "latest", cursor: undefined }),
    );
    expect(screen.getByTestId("has-more").textContent).toBe("true");

    // Disjoint tail jump ([251..450], minIncoming 251 > maxExisting 203): replaces cleanly
    // without stitching a silent middle gap and resets cursor to "cur-before-251".
    fireEvent.click(screen.getByTestId("quiet-refresh"));
    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe("message:jumped-251|message:jumped-450");
    });

    // loadMore now requests "cur-before-251" (not stale "cur-older-2") to recover middle pages.
    fireEvent.click(screen.getByTestId("load-more"));
    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe(
        "message:middle-220|message:jumped-251|message:jumped-450",
      );
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenLastCalledWith(
      "sess-1",
      "sa-long",
      expect.objectContaining({ order: "latest", cursor: "cur-before-251" }),
    );
  });

  it("H273 R2 P2-1: defers completion catch-up while tab is hidden and fires tail_refresh on visibility return", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    mocks.requestSubagentTranscript
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-hidden",
        available: true,
        running: true,
        next_cursor: "cur-1",
        reset: true,
        rows: [{ row_id: 1, role: "assistant", row_kind: "message", text: "running-row" }],
      })
      .mockResolvedValueOnce({
        session_id: "sess-1",
        subagent_id: "sa-hidden",
        available: true,
        running: false,
        next_cursor: null,
        reset: true,
        rows: [
          { row_id: 1, role: "assistant", row_kind: "message", text: "running-row" },
          { row_id: 2, role: "assistant", row_kind: "message", text: "finished-while-hidden" },
        ],
      });

    const { rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-hidden" running />
      </Provider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe("message:running-row");
    });

    // Hide tab, then child finishes -> MUST arm pendingCatchUp without firing while hidden.
    act(() => {
      setNativeWindowHidden(true);
    });
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-hidden" running={false} />
      </Provider>,
    );
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(1);

    // Returning visible immediately fires the deferred tail_refresh catch-up.
    act(() => {
      setNativeWindowHidden(false);
    });
    await waitFor(() => {
      expect(screen.getByTestId("rows").textContent).toBe(
        "message:running-row|message:finished-while-hidden",
      );
    });
    expect(mocks.requestSubagentTranscript).toHaveBeenCalledTimes(2);
  });
});
