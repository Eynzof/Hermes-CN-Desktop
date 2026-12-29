// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const watchMock = vi.hoisted(() => ({
  ensureActivityWatchIfConnected: vi.fn(),
}));
vi.mock("@/lib/gateway-activity-watch", () => watchMock);

import { useWorkbenchSessionFilters } from "./use-workbench-session-filters";

describe("useWorkbenchSessionFilters Minor #4: late profiles hydration triggers activity watch sync", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("re-runs ensureActivityWatchIfConnected when ['profiles'] query populates after sidebar mount", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(Provider, { store }, children),
      );

    renderHook(
      () =>
        useWorkbenchSessionFilters({
          sessions: [],
          statusFilter: "all",
          setStatusFilter: vi.fn(),
          visualStateOf: () => ({
            status: "completed",
            pendingHumanCount: 0,
            pendingApprovalCount: 0,
            waitingTaskCount: 0,
            interrupted: false,
          }),
          botAgentBySessionId: new Map(),
          ownerOf: () => "default",
          folderNameOf: () => undefined,
          resolveProfileLabel: (p) => p,
        }),
      { wrapper },
    );

    expect(watchMock.ensureActivityWatchIfConnected).toHaveBeenCalledTimes(1);

    // Populate ['profiles'] query cache AFTER mount with a secondary sibling profile
    act(() => {
      qc.setQueryData(
        ["profiles"],
        [
          { name: "default", is_default: true, active: true },
          { name: "research", is_default: false, active: false },
        ],
      );
    });

    expect(watchMock.ensureActivityWatchIfConnected).toHaveBeenCalledTimes(2);
  });
});
