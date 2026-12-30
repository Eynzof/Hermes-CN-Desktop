// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupRoom } from "@hermes/protocol";
import { groupRoomsSnapshotAtom } from "@/stores/group-chat-ui";

const mocks = vi.hoisted(() => ({
  demoMode: false,
  backendReady: true,
  gatewayState: "open" as "open" | "closed",
  stateListeners: new Set<(s: string) => void>(),
  fetchGroupCapabilities: vi.fn(),
  fetchGroupRooms: vi.fn(),
  fetchGroupState: vi.fn(),
  fetchGroupLog: vi.fn(),
  fetchJSON: vi.fn(),
  preloadRoute: vi.fn(),
}));

vi.mock("@/demo/flag", () => ({
  isDemoMode: () => mocks.demoMode,
}));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      isBackendReady: () => mocks.backendReady,
    },
  };
});

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      get state() {
        return mocks.gatewayState;
      },
      onState: (listener: (s: string) => void) => {
        mocks.stateListeners.add(listener);
        return () => mocks.stateListeners.delete(listener);
      },
      on: () => () => {},
      onAny: () => () => {},
      enableAutoReconnect: () => {},
      disableAutoReconnect: () => {},
      setActiveSessionResolver: () => {},
      setResumeHandler: () => {},
      connect: () => {},
      request: vi.fn(),
    }),
  };
});

vi.mock("@/components/group-chat/group-collab-rail", () => ({
  GroupCollabRail: () => null,
}));

vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: () => null,
  ProfileModelDialog: () => null,
}));

vi.mock("@/lib/group-chat/client", () => ({
  fetchGroupCapabilities: (...args: unknown[]) => mocks.fetchGroupCapabilities(...args),
  fetchGroupRooms: (...args: unknown[]) => mocks.fetchGroupRooms(...args),
  fetchGroupState: (...args: unknown[]) => mocks.fetchGroupState(...args),
  fetchGroupLog: (...args: unknown[]) => mocks.fetchGroupLog(...args),
  uploadGroupAttachment: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => mocks.fetchJSON(...args),
}));

vi.mock("@/lib/route-preload", () => ({
  preloadRoute: (...args: unknown[]) => mocks.preloadRoute(...args),
}));

import {
  GROUP_HOVER_PREFETCH_DELAY_MS,
  GROUPS_PREWARM_DELAY_MS,
  scheduleGroupsIdlePrewarm,
} from "./use-group-prefetch";
import { WorkbenchGroupsPane } from "@/components/app-shell/workbench-groups-pane";
import { GroupRoomRoute } from "@/routes/group-room";

const sampleRoom: GroupRoom = {
  room_id: "r-alpha",
  name: "架构评审群",
  members: [
    { member_id: "chief", profile: "chief", handle: "chief", display_name: "幕僚长" },
    { member_id: "cfo", profile: "cfo", handle: "cfo", display_name: "财务官" },
  ],
  revision: 1,
  created_at: 1_800_000_000,
  updated_at: 1_800_000_100,
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.demoMode = false;
  mocks.backendReady = true;
  mocks.gatewayState = "open";
  mocks.stateListeners.clear();
  mocks.fetchGroupCapabilities.mockReset().mockResolvedValue({ methods: ["groups.create"], driver: true });
  mocks.fetchGroupRooms.mockReset().mockResolvedValue([sampleRoom]);
  mocks.fetchGroupState.mockReset().mockResolvedValue({
    room: sampleRoom,
    context: { routing: "everyone" },
    driver_status: { running: true, working: false, member_activity: [], pending_actions: [] },
  });
  mocks.fetchGroupLog.mockReset().mockResolvedValue({ events: [], cursor: 0, latestSeq: 0 });
  mocks.fetchJSON.mockReset().mockResolvedValue({ profiles: [] });
  mocks.preloadRoute.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("H261 Item 6: Group idle prewarm, hover prefetch & progressive room rendering", () => {
  it("skips idle prewarm completely in Demo mode or when backendReady is false", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    mocks.demoMode = true;
    scheduleGroupsIdlePrewarm(qc);
    vi.advanceTimersByTime(GROUPS_PREWARM_DELAY_MS + 2_000);
    expect(mocks.fetchGroupCapabilities).not.toHaveBeenCalled();
    expect(mocks.fetchGroupRooms).not.toHaveBeenCalled();
    expect(mocks.fetchJSON).not.toHaveBeenCalled();

    mocks.demoMode = false;
    mocks.backendReady = false;
    scheduleGroupsIdlePrewarm(qc);
    vi.advanceTimersByTime(GROUPS_PREWARM_DELAY_MS + 2_000);
    expect(mocks.fetchGroupCapabilities).not.toHaveBeenCalled();
    expect(mocks.fetchGroupRooms).not.toHaveBeenCalled();
    expect(mocks.fetchJSON).not.toHaveBeenCalled();
  });

  it("gently prewarms groups.capabilities, groups.list, and profiles after idle delay when backend is ready", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cancel = scheduleGroupsIdlePrewarm(qc);

    // Zero requests during initial cold-start window
    vi.advanceTimersByTime(GROUPS_PREWARM_DELAY_MS - 10);
    expect(mocks.fetchGroupCapabilities).not.toHaveBeenCalled();
    expect(mocks.fetchGroupRooms).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(50);
      await Promise.resolve();
    });
    expect(mocks.fetchGroupCapabilities).toHaveBeenCalledTimes(1);
    expect(mocks.fetchGroupRooms).toHaveBeenCalledTimes(1);
    expect(mocks.fetchJSON).toHaveBeenCalledWith("/api/profiles", expect.anything(), expect.anything());
    cancel();
  });

  it("debounces sidebar group row hover/focus before prefetching groups.state & groups.log and cancels on mouseleave", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["groups", "list"], [sampleRoom]);
    qc.setQueryData(["groups", "capabilities"], { methods: ["groups.create"], driver: true });

    render(
      <JotaiProvider store={createStore()}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/groups"]}>
            <WorkbenchGroupsPane />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    const rowBtn = screen.getByTitle("架构评审群");

    // Brief hover < 75ms -> cancelled cleanly, zero RPCs
    fireEvent.mouseEnter(rowBtn);
    vi.advanceTimersByTime(GROUP_HOVER_PREFETCH_DELAY_MS - 15);
    fireEvent.mouseLeave(rowBtn);
    vi.advanceTimersByTime(200);
    expect(mocks.fetchGroupState).not.toHaveBeenCalled();
    expect(mocks.fetchGroupLog).not.toHaveBeenCalled();

    // Settled hover >= 75ms -> prefetches both groups.state and groups.log
    fireEvent.mouseEnter(rowBtn);
    await act(async () => {
      vi.advanceTimersByTime(GROUP_HOVER_PREFETCH_DELAY_MS + 10);
      await Promise.resolve();
    });
    expect(mocks.fetchGroupState).toHaveBeenCalledWith("r-alpha");
    expect(mocks.fetchGroupLog).toHaveBeenCalledWith("r-alpha", 0);
  });

  it("renders group room header and composer immediately from known rooms snapshot while state/log are loading instead of full-screen spinner", () => {
    // Keep state & log pending forever to verify progressive shell render
    mocks.fetchGroupState.mockImplementation(() => new Promise(() => {}));
    mocks.fetchGroupLog.mockImplementation(() => new Promise(() => {}));

    const store = createStore();
    store.set(groupRoomsSnapshotAtom, [sampleRoom]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/groups/r-alpha"]}>
            <Routes>
              <Route path="/groups/:roomId" element={<GroupRoomRoute />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Must NOT block behind blank TopBar("群聊") full-screen spinner
    expect(screen.getByText("架构评审群")).toBeTruthy();
    expect(screen.getByTestId("group-log-loading")).toBeTruthy();
    expect(screen.getByLabelText("群聊消息")).toBeTruthy();
  });
});
