// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, getDefaultStore, Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";

const { postJSON, fetchJSON } = vi.hoisted(() => ({
  postJSON: vi.fn(async () => ({
    ok: true,
    applied: ["abcd1234"],
    failed: [],
    warnings: [],
    pending_count: 0,
  })),
  fetchJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON,
  postJSON,
}));

import {
  approvePendingMemoryWrite,
  discardPendingMemoryWrite,
  useApprovePendingMemory,
  useDiscardPendingMemory,
} from "./use-memory-pending";

function wrapperFor(client: QueryClient, store: ReturnType<typeof createStore>) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <JotaiProvider store={store}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </JotaiProvider>
    );
  };
}

describe("use-memory-pending explicit profile query", () => {
  beforeEach(() => {
    postJSON.mockClear();
    fetchJSON.mockClear();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  afterEach(() => {
    getDefaultStore().set(activeProfileAtom, "default");
  });

  describe("direct mutation helpers", () => {
    it("always includes ?profile=default when active profile is default", async () => {
      getDefaultStore().set(activeProfileAtom, "default");

      await approvePendingMemoryWrite({ pendingId: "abcd1234", profile: "default" });
      await discardPendingMemoryWrite({ pendingId: "abcd1234", profile: "default" });
      await approvePendingMemoryWrite({ pendingId: "all", ids: ["abcd1234"] });
      await discardPendingMemoryWrite({ pendingId: "all", ids: ["abcd1234"], profile: "  " });

      expect(postJSON).toHaveBeenNthCalledWith(
        1,
        "/api/memory/pending/abcd1234/approve?profile=default",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        2,
        "/api/memory/pending/abcd1234/discard?profile=default",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        3,
        "/api/memory/pending/all/approve?profile=default",
        { ids: ["abcd1234"] },
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        4,
        "/api/memory/pending/all/discard?profile=default",
        { ids: ["abcd1234"] },
        expect.anything(),
      );
    });

    it("always includes ?profile=alice when active profile is alice", async () => {
      getDefaultStore().set(activeProfileAtom, "alice");

      await approvePendingMemoryWrite({ pendingId: "abcd1234", profile: "alice" });
      await discardPendingMemoryWrite({ pendingId: "abcd1234", profile: "alice" });
      await approvePendingMemoryWrite({ pendingId: "ef567890" });
      await discardPendingMemoryWrite({ pendingId: "ef567890", profile: null });

      expect(postJSON).toHaveBeenNthCalledWith(
        1,
        "/api/memory/pending/abcd1234/approve?profile=alice",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        2,
        "/api/memory/pending/abcd1234/discard?profile=alice",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        3,
        "/api/memory/pending/ef567890/approve?profile=alice",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        4,
        "/api/memory/pending/ef567890/discard?profile=alice",
        {},
        expect.anything(),
      );
    });
  });

  describe("mutation hooks", () => {
    it("sends explicit ?profile=default for approve and discard when active profile is default", async () => {
      const store = createStore();
      store.set(activeProfileAtom, "default");
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const wrapper = wrapperFor(client, store);

      const { result: approveHook } = renderHook(() => useApprovePendingMemory(), { wrapper });
      const { result: discardHook } = renderHook(() => useDiscardPendingMemory(), { wrapper });

      await act(async () => {
        await approveHook.current.mutateAsync({ pendingId: "abcd1234" });
        await discardHook.current.mutateAsync({ pendingId: "abcd1234" });
      });

      expect(postJSON).toHaveBeenNthCalledWith(
        1,
        "/api/memory/pending/abcd1234/approve?profile=default",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        2,
        "/api/memory/pending/abcd1234/discard?profile=default",
        {},
        expect.anything(),
      );
    });

    it("sends explicit ?profile=alice for approve and discard when active profile is alice", async () => {
      const store = createStore();
      store.set(activeProfileAtom, "alice");
      getDefaultStore().set(activeProfileAtom, "alice");
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const wrapper = wrapperFor(client, store);

      const { result: approveHook } = renderHook(() => useApprovePendingMemory(), { wrapper });
      const { result: discardHook } = renderHook(() => useDiscardPendingMemory(), { wrapper });

      await act(async () => {
        await approveHook.current.mutateAsync({ pendingId: "abcd1234" });
        await discardHook.current.mutateAsync({ pendingId: "abcd1234" });
      });

      expect(postJSON).toHaveBeenNthCalledWith(
        1,
        "/api/memory/pending/abcd1234/approve?profile=alice",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        2,
        "/api/memory/pending/abcd1234/discard?profile=alice",
        {},
        expect.anything(),
      );
    });

    it("respects explicit profile override even when it matches or differs from active profile", async () => {
      const store = createStore();
      store.set(activeProfileAtom, "default");
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const wrapper = wrapperFor(client, store);

      const { result: approveHook } = renderHook(() => useApprovePendingMemory("alice"), { wrapper });
      const { result: discardHook } = renderHook(() => useDiscardPendingMemory("alice"), { wrapper });

      await act(async () => {
        await approveHook.current.mutateAsync({ pendingId: "abcd1234" });
        await discardHook.current.mutateAsync({ pendingId: "abcd1234", profile: "default" });
      });

      expect(postJSON).toHaveBeenNthCalledWith(
        1,
        "/api/memory/pending/abcd1234/approve?profile=alice",
        {},
        expect.anything(),
      );
      expect(postJSON).toHaveBeenNthCalledWith(
        2,
        "/api/memory/pending/abcd1234/discard?profile=default",
        {},
        expect.anything(),
      );
    });
  });
});
