// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAppVisibilityForTests, setNativeWindowHidden } from "@/lib/app-visibility";
import { gwConnectionAtom } from "@/stores/chat";
import { __resetNativeSubagentSessions, subagentsBySessionAtom } from "@/stores/subagents";

const mocks = vi.hoisted(() => ({
  requestSubagentList: vi.fn(),
}));

vi.mock("@/lib/subagent-rpc", () => ({
  requestSubagentList: mocks.requestSubagentList,
}));

import { useSubagentHydration } from "./use-subagent-hydration";

function Probe({ sessionId, ownerProfile }: { sessionId?: string; ownerProfile?: string }) {
  useSubagentHydration({ sessionId, ownerProfile });
  return null;
}

beforeEach(() => {
  mocks.requestSubagentList.mockReset();
  __resetAppVisibilityForTests();
  __resetNativeSubagentSessions();
});

afterEach(() => {
  cleanup();
  __resetAppVisibilityForTests();
});

describe("useSubagentHydration", () => {
  it("hydrates subagent.list on open connection, skips when hidden/disconnected, and refreshes when returning visible", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "closed");
    mocks.requestSubagentList.mockResolvedValue({
      subagents: [
        {
          subagent_id: "sa-hyd-1",
          goal: "Check boot time",
          status: "running",
          child_session_id: "child-1",
          accepting_steer: true,
        },
      ],
      delegations: [],
    });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-1" ownerProfile="work" />
      </Provider>,
    );

    // Zero calls while disconnected.
    expect(mocks.requestSubagentList).not.toHaveBeenCalled();

    // Opening connection while hidden still makes zero calls.
    setNativeWindowHidden(true);
    act(() => {
      store.set(gwConnectionAtom, "open");
    });
    expect(mocks.requestSubagentList).not.toHaveBeenCalled();

    // Returning to visible hydrates immediately.
    act(() => {
      setNativeWindowHidden(false);
    });
    await waitFor(() => {
      expect(mocks.requestSubagentList).toHaveBeenCalledWith("sess-1", "work");
    });
    await waitFor(() => {
      expect(store.get(subagentsBySessionAtom)["sess-1"]?.[0]?.id).toBe("sa-hyd-1");
    });
  });
});
