// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";
import { scopedSessionKey } from "@/lib/session-key";
import { invalidateAttachedSessions } from "@/lib/session-map";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  clearGatewayActiveSessions,
  gatewayActiveSessionsAtom,
  refreshActiveSessionsForProfiles,
} from "@/stores/gateway-active-sessions";
import { resetSessionSyncOnGatewayDisconnect } from "@/lib/session-query-sync";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { markSessionRead } from "@/lib/session-unread";
import { archiveSessionsInBatches } from "@/lib/session-bulk-ops";
import { fetchSessionsList } from "@/hooks/use-sessions";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSession(id: string, profile: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    profile,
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

function setRuntime(config: Record<string, unknown>) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    ...config,
  };
}

describe("P1-3, P1-4, P1-5 regressions: unread race/rollback, active_list ordering/disconnect, and Remote #588 archive", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    const store = getDefaultStore();
    clearGatewayActiveSessions(store);
    store.set(activeProfileAtom, "default");
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    invalidateAttachedSessions();
    __resetSessionProfilesForTests();
    __resetUiStoreForTests();
  });

  it("P1-3: coalesces concurrent read clears for the same composite key into a single PATCH", async () => {
    setRuntime({ connectionMode: "managed" });
    const snap = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockReturnValue(snap.promise);
    transport.patchJSON.mockResolvedValue({ ok: true });

    const qc = new QueryClient();
    const p1 = markSessionRead(qc, { id: "s-coalesce", profile: "work" });
    const p2 = markSessionRead(qc, { id: "s-coalesce", profile: "work" });

    snap.resolve({ session_id: "s-coalesce", exists: true, runtime_revision: 4, runtime_generation: 1 });
    await Promise.all([p1, p2]);

    expect(transport.fetchJSON).toHaveBeenCalledTimes(1);
    expect(transport.patchJSON).toHaveBeenCalledTimes(1);
  });

  it("P1-3: aborts PATCH after delayed snapshot when unmounted, generation advances, or backend switches; rolls back and invalidates on 409", async () => {
    setRuntime({ connectionMode: "managed" });
    const qc = new QueryClient();
    const row = makeSession("s-race", "work", { unread: true });
    qc.setQueryData(["sessions", "work", 50, 0, "active"], { sessions: [row], total: 1, limit: 50, offset: 0 });

    // 1) Generation advance while snapshot is in flight -> zero PATCH sent & rollback unread
    const snap1 = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockReturnValueOnce(snap1.promise);
    const pGen = markSessionRead(qc, { id: "s-race", profile: "work" });
    invalidateAttachedSessions();
    snap1.resolve({ session_id: "s-race", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pGen;
    expect(transport.patchJSON).not.toHaveBeenCalled();

    // 2) Unmount abort while snapshot is in flight -> zero PATCH sent
    const snap2 = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockReturnValueOnce(snap2.promise);
    const ac = new AbortController();
    const pAbort = (markSessionRead as (qc: QueryClient, ref: { id: string; profile: string }, opts?: { signal?: AbortSignal }) => Promise<void>)(
      qc,
      { id: "s-race", profile: "work" },
      { signal: ac.signal },
    );
    ac.abort();
    snap2.resolve({ session_id: "s-race", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pAbort;
    expect(transport.patchJSON).not.toHaveBeenCalled();

    // 3) 409 rejection rolls back optimistic unread: false and invalidates query cache
    qc.setQueryData(["sessions", "work", 50, 0, "active"], {
      sessions: [makeSession("s-409", "work", { unread: true })],
      total: 1,
      limit: 50,
      offset: 0,
    });
    transport.fetchJSON.mockResolvedValueOnce({
      session_id: "s-409",
      exists: true,
      runtime_revision: 2,
      runtime_generation: 1,
    });
    transport.patchJSON.mockRejectedValueOnce(new Error('HTTP 409: {"detail":"revision_conflict"}'));

    await markSessionRead(qc, { id: "s-409", profile: "work" });

    const cached = qc.getQueryData<{ sessions: SessionSummary[] }>(["sessions", "work", 50, 0, "active"]);
    expect(cached?.sessions[0]?.unread).toBe(true);
    expect(qc.getQueryState(["sessions", "work", 50, 0, "active"])?.isInvalidated).toBe(true);
  });

  it("P1-4: discards out-of-order stale session.active_list responses and late responses arriving after disconnect", async () => {
    const store = getDefaultStore();
    const key = scopedSessionKey({ id: "s-live", profile: "default" });

    const req1 = deferred<{ sessions: Array<{ id: string; status: string }> }>();
    const req2 = deferred<{ sessions: Array<{ id: string; status: string }> }>();
    let callIdx = 0;
    const requestFn = vi.fn(async () => {
      callIdx += 1;
      return callIdx === 1 ? req1.promise : req2.promise;
    }) as unknown as <T>(method: string, params?: Record<string, unknown>) => Promise<T>;

    const p1 = refreshActiveSessionsForProfiles(store, ["default"], requestFn);
    const p2 = refreshActiveSessionsForProfiles(store, ["default"], requestFn);

    // Newer idle response resolves FIRST
    req2.resolve({ sessions: [] });
    await p2;
    expect(store.get(gatewayActiveSessionsAtom)[key]).toBeUndefined();

    // Older working response resolves SECOND -> MUST be ignored
    req1.resolve({ sessions: [{ id: "s-live", status: "working" }] });
    await p1;
    expect(store.get(gatewayActiveSessionsAtom)[key]).toBeUndefined();

    // Now test disconnect while an active_list call is in flight
    const req3 = deferred<{ sessions: Array<{ id: string; status: string }> }>();
    const p3 = refreshActiveSessionsForProfiles(
      store,
      ["default"],
      (() => req3.promise) as unknown as <T>(method: string, params?: Record<string, unknown>) => Promise<T>,
    );
    resetSessionSyncOnGatewayDisconnect(store);
    req3.resolve({ sessions: [{ id: "s-live", status: "working" }] });
    await p3;
    expect(store.get(gatewayActiveSessionsAtom)).toEqual({});
  });

  it("P1-5: in Remote mode uses archived=include on list reads and fenced PATCH { archived } for archive/unarchive; preserves Managed archive subresource", async () => {
    // 1) Remote mode
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote.example" });
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/mutation-snapshot")) {
        return { session_id: "dup", exists: true, runtime_revision: 5, runtime_generation: 2 };
      }
      return { sessions: [], total: 0, limit: 200, offset: 0 };
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    await fetchSessionsList(200, 0, { includeArchived: true, profile: "work" });
    const listUrl = String(transport.fetchJSON.mock.calls[0]?.[0] ?? "");
    expect(listUrl).toContain("archived=include");
    expect(listUrl).not.toContain("include_archived=true");

    const archiveRes = await archiveSessionsInBatches([{ id: "dup", profile: "default" }], true);
    expect(archiveRes.successCount).toBe(1);
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/dup",
      expect.objectContaining({
        archived: true,
        expected_revision: 5,
        expected_generation: 2,
      }),
    );

    transport.patchJSON.mockClear();
    const unarchiveRes = await archiveSessionsInBatches([{ id: "dup", profile: "work" }], false);
    expect(unarchiveRes.successCount).toBe(1);
    expect(transport.deleteJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/dup?profile=work",
      expect.objectContaining({
        archived: false,
        profile: "work",
        expected_revision: 5,
        expected_generation: 2,
      }),
    );

    // 2) Managed mode preserves local Rust proxy contract
    vi.clearAllMocks();
    setRuntime({ connectionMode: "managed" });
    transport.fetchJSON.mockResolvedValue({ sessions: [], total: 0, limit: 200, offset: 0 });
    transport.postJSON.mockResolvedValue({ ok: true });

    await fetchSessionsList(200, 0, { includeArchived: true, profile: "work" });
    expect(String(transport.fetchJSON.mock.calls[0]?.[0])).toContain("include_archived=true");

    await archiveSessionsInBatches([{ id: "dup", profile: "work" }], true);
    expect(transport.postJSON).toHaveBeenCalledWith(
      "/api/sessions/dup/archive?profile=work",
      {},
      expect.anything(),
    );
    expect(transport.patchJSON).not.toHaveBeenCalled();
  });
});
