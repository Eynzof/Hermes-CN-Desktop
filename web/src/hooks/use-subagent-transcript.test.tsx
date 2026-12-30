// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gwConnectionAtom } from "@/stores/chat";

const mocks = vi.hoisted(() => ({
  requestSubagentTranscript: vi.fn(),
  requestSubagentTail: vi.fn(),
}));

vi.mock("@/lib/subagent-rpc", () => ({
  requestSubagentTranscript: mocks.requestSubagentTranscript,
  requestSubagentTail: mocks.requestSubagentTail,
}));

import { useSubagentTranscript } from "./use-subagent-transcript";

function Probe({
  sessionId,
  subagentId,
  running = false,
}: {
  sessionId: string;
  subagentId: string;
  running?: boolean;
}) {
  const state = useSubagentTranscript({ sessionId, subagentId, running });
  return (
    <div>
      <span data-testid="source">{state.source}</span>
      <span data-testid="available">{String(state.available)}</span>
      <span data-testid="rows">{state.rows.map((r) => r.text).join("|")}</span>
      <span data-testid="tail">{state.tailText}</span>
      <span data-testid="child">{state.childSessionId ?? ""}</span>
    </div>
  );
}

beforeEach(() => {
  mocks.requestSubagentTranscript.mockReset();
  mocks.requestSubagentTail.mockReset();
});

afterEach(() => {
  cleanup();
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

  it("falls back to subagent.tail when session.transcript fails on older backends", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    mocks.requestSubagentTranscript.mockRejectedValue(new Error("method not found"));
    mocks.requestSubagentTail.mockResolvedValue({
      subagent_id: "sa-old",
      available: true,
      text: "tail output from older core",
      truncated: true,
    });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-1" subagentId="sa-old" />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("source").textContent).toBe("tail");
    });
    expect(screen.getByTestId("tail").textContent).toBe("tail output from older core");
  });
});
