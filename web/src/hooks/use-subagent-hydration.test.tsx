// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAppVisibilityForTests, setNativeWindowHidden } from "@/lib/app-visibility";
import { GatewayRpcError } from "@/lib/gateway-client";
import { invalidateAttachedSessions } from "@/lib/session-map";
import { gwConnectionAtom } from "@/stores/chat";
import {
  __resetNativeSubagentSessions,
  subagentsBySessionAtom,
  subagentsForProfile,
} from "@/stores/subagents";

const mocks = vi.hoisted(() => ({
  requestSubagentList: vi.fn(),
  listeners: new Map<string, Set<(event: unknown) => void>>(),
}));

vi.mock("@/lib/subagent-rpc", () => ({
  requestSubagentList: mocks.requestSubagentList,
}));

vi.mock("@/lib/gateway-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gateway-client")>(
    "@/lib/gateway-client",
  );
  return {
    ...actual,
    getGatewayClient: () => ({
      on: (type: string, cb: (event: unknown) => void) => {
        const set = mocks.listeners.get(type) ?? new Set();
        set.add(cb);
        mocks.listeners.set(type, set);
        return () => set.delete(cb);
      },
    }),
  };
});

import { useSubagentHydration } from "./use-subagent-hydration";

function Probe({ sessionId, ownerProfile }: { sessionId?: string; ownerProfile?: string }) {
  const { hydrated } = useSubagentHydration({ sessionId, ownerProfile });
  return <span data-testid="hydrated">{String(hydrated)}</span>;
}

beforeEach(() => {
  mocks.requestSubagentList.mockReset();
  mocks.listeners.clear();
  __resetAppVisibilityForTests();
  __resetNativeSubagentSessions();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetAppVisibilityForTests();
});

describe("useSubagentHydration", () => {
  it("hydrates subagent.list with ownerProfile on open connection, skips when hidden/disconnected, and refreshes when returning visible", async () => {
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

    expect(mocks.requestSubagentList).not.toHaveBeenCalled();

    setNativeWindowHidden(true);
    act(() => {
      store.set(gwConnectionAtom, "open");
    });
    expect(mocks.requestSubagentList).not.toHaveBeenCalled();

    act(() => {
      setNativeWindowHidden(false);
    });
    await waitFor(() => {
      expect(mocks.requestSubagentList).toHaveBeenCalledWith("sess-1", "work");
    });
    await waitFor(() => {
      const list = store.get(subagentsBySessionAtom)["sess-1"] ?? [];
      expect(subagentsForProfile(list, "work").map((x) => x.id)).toEqual(["sa-hyd-1"]);
      expect(subagentsForProfile(list, "default")).toEqual([]);
    });
  });

  it("P1-6: invalidates in-flight responses on cleanup and BackendConnectionFence bump", async () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    mocks.requestSubagentList
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-A" ownerProfile="default" />
      </Provider>,
    );

    // Switch session while sess-A request is still in-flight -> cleanup must invalidate sess-A response.
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-B" ownerProfile="default" />
      </Provider>,
    );

    await act(async () => {
      resolveFirst({
        subagents: [{ subagent_id: "sa-stale-A", goal: "Stale A", status: "running" }],
        delegations: [],
      });
      await Promise.resolve();
    });
    expect(store.get(subagentsBySessionAtom)["sess-A"]).toBeUndefined();

    // Bump attachment generation while sess-B request is in-flight -> connection fence blocks commit.
    invalidateAttachedSessions();
    await act(async () => {
      resolveSecond({
        subagents: [{ subagent_id: "sa-stale-B", goal: "Stale B", status: "running" }],
        delegations: [],
      });
      await Promise.resolve();
    });
    expect(store.get(subagentsBySessionAtom)["sess-B"]).toBeUndefined();
  });

  it("P1-6: schedules one bounded retry on transient 4001 pre-attach error after reconnect", async () => {
    vi.useFakeTimers();
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    mocks.requestSubagentList
      .mockRejectedValueOnce(new GatewayRpcError(4001, "session not found or not owned"))
      .mockResolvedValueOnce({
        subagents: [{ subagent_id: "sa-after-attach", goal: "Recovered", status: "running" }],
        delegations: [],
      });

    render(
      <Provider store={store}>
        <Probe sessionId="sess-reattach" ownerProfile="default" />
      </Provider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.requestSubagentList).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(1_300);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.requestSubagentList).toHaveBeenCalledTimes(2);
    expect(store.get(subagentsBySessionAtom)["sess-reattach"]?.[0]?.id).toBe("sa-after-attach");
  });

  it("H273 P0-1: tracks per-(sessionId, ownerProfile) hydrated settled flag, waits through 4001 retry, and isolates profiles", async () => {
    vi.useFakeTimers();
    const store = createStore();
    store.set(gwConnectionAtom, "open");

    mocks.requestSubagentList
      .mockRejectedValueOnce(new GatewayRpcError(4001, "session not found or not owned"))
      .mockResolvedValueOnce({ subagents: [], delegations: [] });

    const { getByTestId, rerender } = render(
      <Provider store={store}>
        <Probe sessionId="sess-hyd" ownerProfile="work" />
      </Provider>,
    );

    // First call failed with transient 4001 -> bounded retry scheduled -> still not settled!
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getByTestId("hydrated").textContent).toBe("false");

    // Once retry settles, hydrated flips true for (sess-hyd, work).
    await act(async () => {
      vi.advanceTimersByTime(1_300);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getByTestId("hydrated").textContent).toBe("true");

    // Switching to another profile starts unsettled until its own subagent.list resolves.
    mocks.requestSubagentList.mockImplementationOnce(() => new Promise(() => {}));
    rerender(
      <Provider store={store}>
        <Probe sessionId="sess-hyd" ownerProfile="default" />
      </Provider>,
    );
    expect(getByTestId("hydrated").textContent).toBe("false");
  });
});
