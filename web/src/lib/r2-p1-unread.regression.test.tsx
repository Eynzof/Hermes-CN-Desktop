// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail, SessionSummary, SessionsResponse } from "@hermes/protocol";
import { __resetUiStoreForTests, invalidateUiStoreForReconciliation } from "@/lib/ui-store";
import { __resetConnectionFenceForTests } from "@/lib/connection-fence";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { useSession } from "@/hooks/use-sessions";
import { useDetailOriginAndRead } from "@/routes/use-detail-origin-and-read";
import { markSessionRead } from "@/lib/session-unread";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSummary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    profile: "work",
    title: `会话 ${id}`,
    source: "feishu",
    model: "claude-opus-4-6",
    started_at: 100,
    ended_at: null,
    last_active: 200,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

function DetailReadProbe({ sessionId, profile }: { sessionId: string; profile: string }) {
  const { data } = useSession(sessionId, profile);
  useDetailOriginAndRead({
    sessionId,
    profile,
    sessionData: data,
  });
  return <div data-testid="unread-flag">{String(data?.unread ?? "none")}</div>;
}

describe("R2 P1-1 regression: detail unread no self-cancel loop and surgical field-only rollback", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    __resetConnectionFenceForTests();
    __resetUiStoreForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("P1-1: direct detail open with real useSession keeps its own optimistic unread clear alive (1 GET + 1 PATCH, zero self-cancel loop)", async () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      backendReady: true,
    };
    const snap = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    let snapshotCalls = 0;
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/mutation-snapshot")) {
        snapshotCalls += 1;
        return snap.promise;
      }
      return {
        ...makeSummary("s-detail", { unread: true, last_read_at: 0 }),
      };
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData<SessionDetail>(["session", "work", "s-detail"], {
      ...makeSummary("s-detail", { unread: true, last_read_at: 0 }),
    } as SessionDetail);

    render(
      <QueryClientProvider client={qc}>
        <DetailReadProbe sessionId="s-detail" profile="work" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(snapshotCalls).toBe(1);
    });

    // Resolve delayed snapshot AFTER optimistic unread=false has already re-rendered DetailReadProbe
    await act(async () => {
      snap.resolve({ session_id: "s-detail", exists: true, runtime_revision: 3, runtime_generation: 1 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(transport.patchJSON).toHaveBeenCalledTimes(1);
    });
    expect(snapshotCalls).toBe(1);
  });

  it("P1-1: 409 rollback reverts ONLY target unread fields and preserves sibling row read state and concurrent renames", async () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      backendReady: true,
    };
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const listKey = ["sessions", "work", 50, 0, "active"];
    qc.setQueryData<SessionsResponse>(listKey, {
      sessions: [
        makeSummary("s-a", { title: "old", unread: true, last_read_at: 0 }),
        makeSummary("s-b", { title: "sibling", unread: true, last_read_at: 0 }),
      ],
      total: 2,
      limit: 50,
      offset: 0,
    });
    qc.setQueryData<SessionDetail>(["session", "work", "s-a"], {
      ...makeSummary("s-a", { title: "old", unread: true, last_read_at: 0 }),
    } as SessionDetail);

    const snapA = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/s-a/mutation-snapshot")) return snapA.promise;
      return { session_id: "s-b", exists: true, runtime_revision: 1, runtime_generation: 1 };
    });
    transport.patchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/s-a")) throw new Error('HTTP 409: {"detail":"revision_conflict"}');
      return { ok: true };
    });

    const pA = markSessionRead(qc, { id: "s-a", profile: "work" });
    // Concurrently clear sibling s-b AND rename s-a to "fresh"
    await markSessionRead(qc, { id: "s-b", profile: "work" });
    qc.setQueryData<SessionsResponse>(listKey, (prev) =>
      prev
        ? {
            ...prev,
            sessions: prev.sessions.map((r) => (r.id === "s-a" ? { ...r, title: "fresh" } : r)),
          }
        : prev,
    );
    qc.setQueryData<SessionDetail>(["session", "work", "s-a"], (prev) =>
      prev ? { ...prev, title: "fresh" } : prev,
    );

    snapA.resolve({ session_id: "s-a", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pA;

    const list = qc.getQueryData<SessionsResponse>(listKey)!;
    const rowA = list.sessions.find((r) => r.id === "s-a")!;
    const rowB = list.sessions.find((r) => r.id === "s-b")!;
    const detailA = qc.getQueryData<SessionDetail>(["session", "work", "s-a"])!;

    // s-a's unread rolled back, BUT its new title "fresh" and sibling s-b's read state MUST survive!
    expect(rowA.unread).toBe(true);
    expect(rowA.title).toBe("fresh");
    expect(detailA.unread).toBe(true);
    expect(detailA.title).toBe("fresh");
    expect(rowB.unread).toBe(false);

    // Also test UI-store generation invalidation mid-flight preserves concurrent rename "fresh-2"
    qc.setQueryData<SessionDetail>(["session", "work", "s-c"], {
      ...makeSummary("s-c", { title: "old-c", unread: true, last_read_at: 0 }),
    } as SessionDetail);
    const snapC = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockReturnValueOnce(snapC.promise);
    const pC = markSessionRead(qc, { id: "s-c", profile: "work" });
    qc.setQueryData<SessionDetail>(["session", "work", "s-c"], (prev) =>
      prev ? { ...prev, title: "fresh-2" } : prev,
    );
    // Advance uiStoreGeneration while snapshot is in flight
    invalidateUiStoreForReconciliation();
    snapC.resolve({ session_id: "s-c", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pC;
    const detailC = qc.getQueryData<SessionDetail>(["session", "work", "s-c"])!;
    expect(detailC.unread).toBe(true);
    expect(detailC.title).toBe("fresh-2");
  });
});
