// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchResult, SessionSummary, SessionsResponse } from "@hermes/protocol";
import {
  __resetConnectionFenceForTests,
  beginConnectionTransition,
  endConnectionTransition,
  isConnectionTransitioning,
} from "@/lib/connection-fence";
import { scopedSessionKey } from "@/lib/session-key";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  createWorkspaceProject,
  moveSessionWorkspaces,
  readSessionWorkspaceMap,
  rememberSessionWorkspace,
  resolveSessionWorkspaceForOwner,
} from "@/lib/workspaces";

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

import { useArchiveSession } from "@/hooks/use-sessions";
import { useWorkspaceActions } from "@/hooks/use-workspace-actions";
import { deleteSessionsInBatches } from "@/lib/session-bulk-ops";
import { markSessionRead } from "@/lib/session-unread";
import { ConnectionSection } from "@/routes/settings-connection-section";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setRuntime(config: Record<string, unknown>, desktop?: Record<string, unknown>) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    ...config,
  };
  if (desktop !== undefined) {
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = desktop;
  }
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

describe("R4 final regressions: P0-1/P1-1/P1-2 relocation isolation, P0-2 Remote URL path case, and P1-3 surgical archive rollback", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    __resetConnectionFenceForTests();
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  });

  it("P0-1: obsolete bare mapping under /before never moves default when default already has scoped mapping at /manual (moves only alpha)", async () => {
    setRuntime({ connectionMode: "managed" });
    const sessionId = "20261220_000000_abcdef";
    const project = createWorkspaceProject("LegacyReloc", ["/before"]);

    // Legacy bare mapping written prior to scoping + alpha scoped to /before
    rememberSessionWorkspace(sessionId, "/before");
    rememberSessionWorkspace(sessionId, "/before", "alpha");
    // Now default moves to /manual via explicit scoped mapping
    moveSessionWorkspaces([sessionId], "/manual", "default");

    const moveCalls: Array<Record<string, unknown>> = [];
    transport.fetchJSON.mockResolvedValue({ path: "/after", entries: [], error: null });
    gatewayReq.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.workspace.move") {
        moveCalls.push(params);
        return { cwd: "/after" };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useWorkspaceActions(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    const outcome = await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", []),
    );

    // MUST move ONLY alpha, NEVER default!
    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]).toMatchObject({ session_key: sessionId, profile: "alpha", cwd: "/after" });
    expect(outcome.moved).toEqual([sessionId]);
    expect(
      resolveSessionWorkspaceForOwner(readSessionWorkspaceMap(), sessionId, "/manual", "default"),
    ).toBe("/manual");
    expect(
      resolveSessionWorkspaceForOwner(readSessionWorkspaceMap(), sessionId, "/after", "alpha"),
    ).toBe("/after");
  });

  it("P0-2: case-distinct Remote path switch (/TenantA -> /tenantA) rejected after adoption keeps lock engaged and blocks cached deletes", async () => {
    const applyMock = vi.fn(async () => {
      throw new Error("IPC channel closed after adoption");
    });
    setRuntime(
      { connectionMode: "remote", apiBaseUrl: "https://example.invalid/TenantA" },
      {
        getConnectionConfig: vi.fn(async () => ({
          mode: "remote",
          localUrl: "http://127.0.0.1:8642",
          remoteUrl: "https://example.invalid/tenantA",
          remoteTokenSet: true,
          remoteAuthMode: "token",
          remoteSessionSet: false,
          envOverride: false,
          effectiveMode: "remote",
        })),
        applyConnectionConfig: applyMock,
      },
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/settings"]}>
          <ConnectionSection />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const btn = (await screen.findByRole("button", { name: /保存并连接远程 Hermes/ })) as HTMLButtonElement;
    await waitFor(() => expect(btn.disabled).toBe(false));
    fireEvent.click(btn);
    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/重新加载|IPC channel/)).toBeTruthy());

    // /TenantA vs /tenantA are distinct case-sensitive paths -> MUST stay locked!
    expect(isConnectionTransitioning()).toBe(true);
    const del = await deleteSessionsInBatches([{ id: "dup", profile: "default" }]);
    expect(del.abortedByConnectionSwitch).toBe(true);
    expect(transport.fetchJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();
  });

  it("P1-1: visible default/dup at /manual never suppresses off-page alpha/dup relocation from /before to /after", async () => {
    setRuntime({ connectionMode: "managed" });
    const project = createWorkspaceProject("OffPageAlpha", ["/before"]);
    rememberSessionWorkspace("dup", "/before", "alpha");

    const moveCalls: Array<Record<string, unknown>> = [];
    transport.fetchJSON.mockResolvedValue({ path: "/after", entries: [], error: null });
    gatewayReq.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.workspace.move") {
        moveCalls.push(params);
        return { cwd: "/after" };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useWorkspaceActions(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    // Only default/dup (cwd=/manual) is on the current page; alpha/dup is off-page
    const visibleDefault = makeSession("dup", "default", { cwd: "/manual" });
    const outcome = await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", [visibleDefault]),
    );

    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]).toMatchObject({ session_key: "dup", profile: "alpha", cwd: "/after" });
    expect(outcome.moved).toEqual(["dup"]);
    expect(
      readSessionWorkspaceMap()[scopedSessionKey({ id: "dup", profile: "alpha" })],
    ).toBe("/after");
  });

  it("P1-2: default/dup busy or failed during partial relocation never blocks alpha/dup local workspace update", async () => {
    setRuntime({ connectionMode: "managed" });
    const project = createWorkspaceProject("PartialReloc", ["/before"]);
    rememberSessionWorkspace("dup", "/before", "default");
    rememberSessionWorkspace("dup", "/before", "alpha");

    transport.fetchJSON.mockResolvedValue({ path: "/after", entries: [], error: null });
    gatewayReq.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "session.active_list") {
        // default/dup is busy; alpha/dup is idle
        return params.profile === "alpha"
          ? { sessions: [] }
          : { sessions: [{ id: "dup", session_key: "dup", status: "working" }] };
      }
      if (method === "session.workspace.move") {
        return { cwd: "/after" };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useWorkspaceActions(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    const outcome = await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", []),
    );

    expect(outcome.keptOldFolder).toBe(true);
    expect(outcome.busy).toEqual(["dup"]);
    expect(outcome.moved).toEqual(["dup"]);

    const map = readSessionWorkspaceMap();
    // alpha/dup MUST be updated locally to /after while default/dup stays at /before!
    expect(resolveSessionWorkspaceForOwner(map, "dup", "/after", "alpha")).toBe("/after");
    expect(resolveSessionWorkspaceForOwner(map, "dup", "/before", "default")).toBe("/before");
  });

  it("P1-3: aborted or failed archive rollback restores ONLY the target row and preserves sibling unread=false, fresh titles, and arriving rows", async () => {
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    const listKey = ["sessions", "default", 50, 0, "active"];
    const searchKey = ["sessions-search", "default", "dup"];

    qc.setQueryData<SessionsResponse>(listKey, {
      sessions: [
        makeSession("dup", "default", { title: "Target Dup" }),
        makeSession("other", "default", { title: "Old Title", unread: true, last_read_at: 0 }),
      ],
      total: 2,
      limit: 50,
      offset: 0,
    });
    qc.setQueryData<{ results: SearchResult[] }>(searchKey, {
      results: [
        { session_id: "dup", title: "Target Dup", snippet: "", score: 1, started_at: 100 } as unknown as SearchResult,
        { session_id: "other", title: "Old Title", snippet: "", score: 1, started_at: 100 } as unknown as SearchResult,
      ],
    });

    const dupSnap = deferred<{ session_id: string; exists: boolean; runtime_revision: number; runtime_generation: number }>();
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/dup/mutation-snapshot")) return dupSnap.promise;
      if (path.includes("/other/mutation-snapshot")) {
        return { session_id: "other", exists: true, runtime_revision: 1, runtime_generation: 1 };
      }
      return { sessions: [], total: 0, limit: 50, offset: 0 };
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    const { result: archHook } = renderHook(() => useArchiveSession({ recordUndoToast: false }), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    // 1. Start archiving "dup" (pauses at dup's snapshot)
    const pArchive = archHook.current.mutateAsync({ id: "dup", profile: "default" }).catch(() => {});
    await waitFor(() =>
      expect(transport.fetchJSON).toHaveBeenCalledWith(
        expect.stringContaining("/dup/mutation-snapshot"),
      ),
    );

    // 2. Concurrently complete sibling markSessionRead, rename sibling, and receive a new arriving row
    await markSessionRead(qc, { id: "other", profile: "default" });
    qc.setQueryData<SessionsResponse>(listKey, (prev) =>
      prev
        ? {
            ...prev,
            total: prev.total + 1,
            sessions: [
              ...prev.sessions.map((r) => (r.id === "other" ? { ...r, title: "Fresh Title" } : r)),
              makeSession("arrived", "default", { title: "Arrived Row" }),
            ],
          }
        : prev,
    );
    qc.setQueryData<{ results: SearchResult[] }>(searchKey, (prev) =>
      prev
        ? {
            results: prev.results.map((r) =>
              r.session_id === "other" ? { ...r, title: "Fresh Title" } : r,
            ),
          }
        : prev,
    );

    // 3. Abort archive during a failed switch that retains Remote A
    beginConnectionTransition();
    dupSnap.resolve({ session_id: "dup", exists: true, runtime_revision: 1, runtime_generation: 1 });
    await pArchive;
    endConnectionTransition(false);

    const list = qc.getQueryData<SessionsResponse>(listKey)!;
    const otherRow = list.sessions.find((s) => s.id === "other")!;
    expect(list.sessions.map((s) => s.id)).toContain("dup");
    expect(list.sessions.map((s) => s.id)).toContain("arrived");
    expect(otherRow.unread).toBe(false);
    expect(otherRow.title).toBe("Fresh Title");

    const searchRes = qc.getQueryData<{ results: SearchResult[] }>(searchKey)!;
    expect(searchRes.results.map((r) => r.session_id)).toContain("dup");
    expect((searchRes.results.find((r) => r.session_id === "other") as { title?: string } | undefined)?.title).toBe("Fresh Title");
  });
});
