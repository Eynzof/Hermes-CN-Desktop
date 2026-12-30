// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetAppVisibilityForTests } from "@/lib/app-visibility";
import { gwConnectionAtom } from "@/stores/chat";
import { activeProfileAtom } from "@/stores/ui";

const mocks = vi.hoisted(() => ({
  refreshSubagentRosterForProfiles: vi.fn(),
  clearSubagentRoster: vi.fn(),
}));

vi.mock("@/stores/subagent-roster", () => ({
  refreshSubagentRosterForProfiles: mocks.refreshSubagentRosterForProfiles,
  clearSubagentRoster: mocks.clearSubagentRoster,
}));

vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({
    on: () => () => {},
  }),
}));

import { useSubagentRosterSync } from "./use-subagent-roster-sync";

function Probe() {
  useSubagentRosterSync();
  return null;
}

beforeEach(() => {
  mocks.refreshSubagentRosterForProfiles.mockReset();
  mocks.clearSubagentRoster.mockReset();
  __resetAppVisibilityForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetAppVisibilityForTests();
});

describe("useSubagentRosterSync (P2-8)", () => {
  it("refreshes promptly when cached ['profiles'] list grows or activeProfileAtom changes", async () => {
    vi.useFakeTimers();
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <Provider store={store}>
          <Probe />
        </Provider>
      </QueryClientProvider>,
    );

    expect(mocks.refreshSubagentRosterForProfiles).toHaveBeenCalledTimes(1);
    expect(mocks.refreshSubagentRosterForProfiles).toHaveBeenLastCalledWith(store, ["default"]);

    // Populating cached ["profiles"] triggers debounced refresh with the newly discovered profile (without waiting 20s).
    act(() => {
      qc.setQueryData(["profiles"], [{ name: "default" }, { name: "work" }]);
    });
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(mocks.refreshSubagentRosterForProfiles).toHaveBeenCalledTimes(2);
    expect(mocks.refreshSubagentRosterForProfiles).toHaveBeenLastCalledWith(store, [
      "default",
      "work",
    ]);

    // Soft-switching activeProfileAtom refreshes immediately.
    act(() => {
      store.set(activeProfileAtom, "ops");
    });
    expect(mocks.refreshSubagentRosterForProfiles).toHaveBeenCalledTimes(3);
    expect(mocks.refreshSubagentRosterForProfiles).toHaveBeenLastCalledWith(store, [
      "ops",
      "default",
      "work",
    ]);
  });
});
