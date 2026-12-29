// @vitest-environment jsdom
import { Profiler } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary, SessionsResponse } from "@hermes/protocol";
import {
  __resetConnectionFenceForTests,
  beginConnectionTransition,
  endConnectionTransition,
} from "@/lib/connection-fence";
import { scopedSessionKey } from "@/lib/session-key";
import { invalidateAttachedSessions } from "@/lib/session-map";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import {
  readPinnedSessionIds,
  writePinnedSessionIds,
} from "@/lib/session-ui-state";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  createWorkspaceProject,
  moveSessionWorkspaces,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
} from "@/lib/workspaces";
import {
  archiveUndoEntriesAtom,
  rememberArchivedSession,
} from "@/stores/archive-undo";
import { activeProfileAtom } from "@/stores/ui";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

const gatewayReq = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({ request: gatewayReq, state: "closed", socketOpen: false }),
  };
});
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));

import { useArchiveSession, useUnarchiveSession } from "@/hooks/use-sessions";
import { useWorkspaceActions } from "@/hooks/use-workspace-actions";
import { markSessionRead } from "@/lib/session-unread";
import { WorkbenchSidebar } from "@/components/app-shell/workbench-sidebar";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setRuntime(config: Record<string, unknown>) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    ...config,
  };
}

function makeSession(id: string, profile: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    profile,
    title: `会话 ${id}`,
    source: "web",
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

describe("R3 P1-1..P1-4 regressions: stale-pin loop, WS jitter settlement, pre-write abort recovery, and workspace relocation decoding", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    getDefaultStore().set(archiveUndoEntriesAtom, []);
    __resetConnectionFenceForTests();
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeProfileAtom, "default");
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("P1-1: stale pins in Remote and attached Local modes settle cleanly without infinite React re-render loop", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // 1) Remote A with a legacy bare pin, a stale Remote A scoped pin, and a Remote B scoped pin
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    const staleRemoteAPin = scopedSessionKey({ id: "gone-a", profile: "default" });
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-b.example" });
    const remoteBPin = scopedSessionKey({ id: "keep-b", profile: "default" });

    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    writePinnedSessionIds(["legacy-bare", staleRemoteAPin, remoteBPin]);

    transport.fetchJSON.mockResolvedValue({
      sessions: [makeSession("live-a", "default")],
      total: 1,
      limit: 50,
      offset: 0,
    });

    let commits = 0;
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData<SessionsResponse>(["sessions", "default", 50, 0, "active"], {
      sessions: [makeSession("live-a", "default")],
      total: 1,
      limit: 50,
      offset: 0,
    });

    const rendered = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <Profiler id="sidebar-remote" onRender={() => { commits += 1; }}>
            <WorkbenchSidebar />
          </Profiler>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(readPinnedSessionIds().has(staleRemoteAPin)).toBe(false);
    });
    expect(commits).toBeLessThan(15);
    expect(readPinnedSessionIds().has("legacy-bare")).toBe(true);
    expect(readPinnedSessionIds().has(remoteBPin)).toBe(true);
    const maxDepthErrors = errorSpy.mock.calls.filter((args) =>
      String(args[0] ?? "").includes("Maximum update depth"),
    );
    expect(maxDepthErrors).toHaveLength(0);
    rendered.unmount();

    // 2) Attached Local mode with a stale scoped pin
    setRuntime({ connectionMode: "local", apiBaseUrl: "http://127.0.0.1:8642" });
    const staleLocalPin = scopedSessionKey({ id: "gone-local", profile: "default" });
    writePinnedSessionIds(["legacy-bare", staleLocalPin]);
    let localCommits = 0;
    const qc2 = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc2.setQueryData<SessionsResponse>(["sessions", "default", 50, 0, "active"], {
      sessions: [makeSession("live-local", "default")],
      total: 1,
      limit: 50,
      offset: 0,
    });

    render(
      <QueryClientProvider client={qc2}>
        <MemoryRouter initialEntries={["/"]}>
          <Profiler id="sidebar-local" onRender={() => { localCommits += 1; }}>
            <WorkbenchSidebar />
          </Profiler>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(readPinnedSessionIds().has(staleLocalPin)).toBe(false);
    });
    expect(localCommits).toBeLessThan(15);
    expect(readPinnedSessionIds().has("legacy-bare")).toBe(true);
  });

  it("P1-2: transient same-host WS disconnect (attachmentGeneration +1) never drops confirmed HTTP archive/unarchive settlement or undo entry", async () => {
    setRuntime({ connectionMode: "managed" });
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const listKey = ["sessions", "B", 200, 0, "all"];
    qc.setQueryData<SessionsResponse>(listKey, {
      sessions: [makeSession("S", "B", { title: "B 的对话" })],
      total: 1,
      limit: 200,
      offset: 0,
    });

    const postDeferred = deferred<{ ok: boolean }>();
    transport.postJSON.mockReturnValueOnce(postDeferred.promise);

    const { result: archHook } = renderHook(() => useArchiveSession(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    const pArchive = archHook.current.mutateAsync({ id: "S", profile: "B" });
    await waitFor(() => expect(transport.postJSON).toHaveBeenCalledTimes(1));

    // Same-host transient WS disconnect bumps attachmentGeneration while HTTP archive is in flight
    invalidateAttachedSessions();

    postDeferred.resolve({ ok: true });
    await pArchive;

    const store = getDefaultStore();
    expect(store.get(archiveUndoEntriesAtom).map((e) => [e.profile, e.title])).toEqual([
      ["B", "B 的对话"],
    ]);
    expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true);

    // Unarchive with transient WS disconnect removes undo entry cleanly
    rememberArchivedSession({ sessionId: "S", profile: "A", title: "A 的对话" });
    const delDeferred = deferred<{ ok: boolean }>();
    transport.deleteJSON.mockReturnValueOnce(delDeferred.promise);

    const { result: unarchHook } = renderHook(() => useUnarchiveSession(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    const pUnarchive = unarchHook.current.mutateAsync({ id: "S", profile: "B" });
    await waitFor(() => expect(transport.deleteJSON).toHaveBeenCalledTimes(1));
    invalidateAttachedSessions();
    delDeferred.resolve({ ok: true });
    await pUnarchive;

    expect(store.get(archiveUndoEntriesAtom).map((e) => [e.profile, e.title])).toEqual([
      ["A", "A 的对话"],
    ]);
  });

  it("P1-3: failed transition recovery reconciles pre-write aborted unread clear and archive optimistic state on the retained host", async () => {
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const listKey = ["sessions", "default", 50, 0, "active"];
    qc.setQueryData<SessionsResponse>(listKey, {
      sessions: [makeSession("s-u1", "default", { title: "old", unread: true, last_read_at: 0 })],
      total: 1,
      limit: 50,
      offset: 0,
    });

    // 1) Unread clear aborted by a transition that subsequently fails and retains Remote A
    const snap = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockReturnValueOnce(snap.promise);

    const pRead = markSessionRead(qc, { id: "s-u1", profile: "default" });
    // Rename happens concurrently
    qc.setQueryData<SessionsResponse>(listKey, (prev) =>
      prev
        ? { ...prev, sessions: prev.sessions.map((r) => (r.id === "s-u1" ? { ...r, title: "fresh" } : r)) }
        : prev,
    );

    beginConnectionTransition();
    snap.resolve({ session_id: "s-u1", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pRead;
    expect(transport.patchJSON).not.toHaveBeenCalled();

    // Switch fails and confirms Remote A is retained -> MUST restore unread=true (keeping title="fresh") & invalidate
    endConnectionTransition(false);

    const afterReadRecover = qc.getQueryData<SessionsResponse>(listKey)!;
    expect(afterReadRecover.sessions[0]?.unread).toBe(true);
    expect(afterReadRecover.sessions[0]?.title).toBe("fresh");
    expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true);

    // 2) Remote archive aborted mid-snapshot by a transition that subsequently fails -> active list MUST restore row
    qc.setQueryData<SessionsResponse>(listKey, {
      sessions: [makeSession("s-a1", "default", { title: "Stay Visible" })],
      total: 1,
      limit: 50,
      offset: 0,
    });
    const archSnap = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockReturnValueOnce(archSnap.promise);

    const { result: archHook } = renderHook(() => useArchiveSession({ recordUndoToast: false }), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    const pArch = archHook.current.mutateAsync({ id: "s-a1", profile: "default" }).catch(() => {});
    await waitFor(() => expect(transport.fetchJSON).toHaveBeenCalledTimes(2));
    beginConnectionTransition();
    archSnap.resolve({ session_id: "s-a1", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pArch;
    expect(transport.patchJSON).not.toHaveBeenCalled();

    endConnectionTransition(false);

    const afterArchRecover = qc.getQueryData<SessionsResponse>(listKey)!;
    expect(afterArchRecover.sessions.map((s) => s.id)).toEqual(["s-a1"]);
    expect(qc.getQueryState(listKey)?.isInvalidated).toBe(true);
  });

  it("P1-4: relocateProjectFolder decodes composite workspace keys into bare session_key + owner profile and keeps old folder on failure", async () => {
    setRuntime({ connectionMode: "managed" });
    const project = createWorkspaceProject("Reloc", ["/before"]);
    moveSessionWorkspaces(["dup"], "/before", "alpha");

    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    transport.fetchJSON.mockResolvedValue({ path: "/after", entries: [], error: null });
    gatewayReq.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      rpcCalls.push({ method, params });
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.workspace.move") {
        // Real gateway accepts bare "dup", rejects serialized JSON storage keys!
        if (params.session_key !== "dup") {
          throw new Error("Session not found");
        }
        return { cwd: "/after" };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useWorkspaceActions(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    // Off-page session (knownSessions = []) MUST still decode alpha/dup cleanly!
    const outcome = await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", []),
    );

    const moveCall = rpcCalls.find((c) => c.method === "session.workspace.move");
    expect(moveCall?.params).toMatchObject({
      session_key: "dup",
      profile: "alpha",
      cwd: "/after",
    });
    expect(outcome.moved).toEqual(["dup"]);
    expect(outcome.keptOldFolder).toBe(false);
    expect(
      readSessionWorkspaceMap()[scopedSessionKey({ id: "dup", profile: "alpha" })],
    ).toBe("/after");

    // Failure case: off-page composite session fails to move -> keptOldFolder MUST be true!
    const project2 = createWorkspaceProject("RelocFail", ["/before2"]);
    moveSessionWorkspaces(["dup2"], "/before2", "alpha");
    gatewayReq.mockImplementation(async (method: string) => {
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.workspace.move") {
        throw Object.assign(new Error("Session not found"), { code: -32001 });
      }
      return {};
    });

    const failOutcome = await act(async () =>
      result.current.relocateProjectFolder(project2, "/before2", "/after2", []),
    );
    expect(failOutcome.keptOldFolder).toBe(true);
    const updatedProj2 = readWorkspaceProjects().find((p) => p.id === project2.id);
    expect(updatedProj2?.folders).toContain("/before2");
  });
});
