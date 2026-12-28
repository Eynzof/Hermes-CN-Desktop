// @vitest-environment jsdom
import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider, createStore } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import { groupRoomsSnapshotAtom, groupRoomSummariesAtom } from "@/stores/group-chat-ui";
import { groupQueryKeys, useGroupRoom, useGroupRoomActions, useGroupRooms, useGroupSidebarMutations } from "./use-group-chat";

vi.mock("@/lib/group-chat/client", () => ({
  disbandGroupRoom: async (room_id: string) => ({ tombstone: { room_id, disbanded_at: 42 } }),
  fetchGroupLog: async () => ({ events: [], cursor: 0 }),
  fetchGroupRooms: async () => [],
  fetchGroupState: async (id: string) => state(id),
}));

afterEach(cleanup);

const room = (room_id: string) => ({
  room_id, name: room_id, revision: 1, updated_at: 1, created_at: 1, members: [],
});

const state = (id: string) => ({
  room: room(id),
  driver_status: { running: true, working: true, blocked: false, pending_actions: [], member_activity: [] },
});

function setup() {
  const store = createStore();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <Provider store={store}><QueryClientProvider client={client}>{children}</QueryClientProvider></Provider>
  );
  const summaries = () => Object.keys(store.get(groupRoomSummariesAtom));
  return { store, client, wrapper, summaries };
}

it("removes only the room being left on switch and unmount", async () => {
  const { wrapper, summaries } = setup();
  const view = renderHook((id) => useGroupRoom(id), { wrapper, initialProps: "a" });
  await waitFor(() => expect(summaries()).toEqual(["a"]));
  view.rerender("b");
  await waitFor(() => expect(summaries()).toEqual(["b"]));
  view.unmount();
  expect(summaries()).toEqual([]);
});

it("excludes disbanded rooms from snapshots and ignores late state after removal", async () => {
  const { store, client, wrapper, summaries } = setup();
  client.setQueryData(groupQueryKeys.list, [room("a"), { ...room("b"), disbanded_at: 42 }]);
  const { result } = renderHook(() => {
    useGroupRooms();
    return useGroupRoom("a").state.data?.change_events;
  }, { wrapper });
  await waitFor(() => expect(summaries()).toEqual(["a"]));
  expect(store.get(groupRoomsSnapshotAtom)).toEqual([room("a")]);
  act(() => { client.setQueryData(groupQueryKeys.list, []); });
  await waitFor(() => expect(summaries()).toEqual([]));
  act(() => { client.setQueryData(groupQueryKeys.state("a"), { ...state("a"), change_events: true }); });
  await waitFor(() => expect(result.current).toBe(true));
  expect(store.get(groupRoomsSnapshotAtom)).toEqual([]);
  expect(summaries()).toEqual([]);
});

it("clears an active summary if the state response is a tombstone", async () => {
  const { client, wrapper, summaries } = setup();
  renderHook(() => useGroupRoom("a"), { wrapper });
  await waitFor(() => expect(summaries()).toEqual(["a"]));
  act(() => { client.setQueryData(groupQueryKeys.state("a"), {
    ...state("a"), room: { ...room("a"), disbanded_at: 42 },
  }); });
  await waitFor(() => expect(summaries()).toEqual([]));
});

it.each(["sidebar", "detail"])("disband through %s evicts only the affected room", async (origin) => {
  const { store, client, wrapper, summaries } = setup();
  const rooms = [room("a"), room("b")];
  client.setQueryData(groupQueryKeys.list, rooms);
  store.set(groupRoomsSnapshotAtom, rooms);
  store.set(groupRoomSummariesAtom, Object.fromEntries(rooms.map(({ room_id }) => [room_id, {
    roomId: room_id, working: true, blocked: false, pendingCount: 0, updatedAt: 1,
  }])));
  const { result } = renderHook(() => ({
    sidebar: useGroupSidebarMutations(), detail: useGroupRoomActions("a"),
  }), { wrapper });
  await act(async () => {
    if (origin === "sidebar") await result.current.sidebar.disband.mutateAsync("a");
    else await result.current.detail.disband.mutateAsync();
  });
  expect(summaries()).toEqual(["b"]);
  expect(store.get(groupRoomsSnapshotAtom)).toEqual([room("b")]);
  expect(client.getQueryData(groupQueryKeys.list)).toEqual([room("b")]);
});
