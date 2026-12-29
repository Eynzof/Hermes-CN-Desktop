// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { invalidateAttachedSessions } from "@/lib/session-map";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { deleteSessionsInBatches, archiveSessionsInBatches } from "@/lib/session-bulk-ops";
import { requestSessionOrganizePlan } from "@/lib/session-organize";
import { usePendingArchiveQueue } from "@/components/app-shell/use-pending-archive-queue";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ManagedRuntimePanel } from "@/routes/managed-runtime-panel";
import { ConnectionSection } from "@/routes/settings-connection-section";
import { useArchiveSession } from "@/hooks/use-sessions";
import * as connectionFence from "@/lib/connection-fence";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSession(id: string, profile: string, preview = "preview"): SessionSummary {
  return {
    id,
    profile,
    title: `会话 ${id}`,
    preview,
    source: "web",
    model: "claude-opus-4-6",
    started_at: 100,
    ended_at: null,
    last_active: 200,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

function setRuntime(
  config: Record<string, unknown>,
  desktop?: Record<string, unknown>,
) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    ...config,
  };
  if (desktop !== undefined) {
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = desktop;
  }
}

describe("R2 P0-1 & P0-3 regressions: shared connection transition lock across /kernel, /settings, bulk ops, quick archive, and organize", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    const reset = (connectionFence as Record<string, unknown>).__resetConnectionFenceForTests as
      | (() => void)
      | undefined;
    reset?.();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    delete (window as Window & { hermesDesktop?: unknown }).hermesDesktop;
  });

  it("P0-1 (/kernel): switching to managed runtime mid-batch aborts the remaining remote delete before any managed snapshot or DELETE", async () => {
    const firstDelete = deferred<{ ok: boolean }>();
    const applySwitch = deferred<{ ok: boolean; error?: string }>();
    let currentDest = "remote-a";

    setRuntime(
      {
        connectionMode: "remote",
        apiBaseUrl: "https://remote-a.example",
        managedRuntimeLifecycleState: "stopped",
        managedRuntimeDesiredState: "stopped",
      },
      {
        getManagedRuntimeControl: vi.fn().mockResolvedValue({
          installed: true,
          running: false,
          lifecycleState: "stopped",
          desiredState: "stopped",
        }),
        getRuntimeUpdateStatus: vi.fn().mockResolvedValue(null),
        applyConnectionConfig: vi.fn(async () => {
          invalidateAttachedSessions();
          const res = await applySwitch.promise;
          currentDest = "managed";
          return res;
        }),
      },
    );

    const calls: string[] = [];
    transport.fetchJSON.mockImplementation(async (path: string) => {
      calls.push(`${currentDest}:GET:${path}`);
      return { session_id: "x", exists: true, runtime_revision: 1, runtime_generation: 1 };
    });
    transport.deleteJSON.mockImplementation(async (path: string) => {
      calls.push(`${currentDest}:DELETE:${path}`);
      if (path.includes("/first")) return firstDelete.promise;
      return { ok: true };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={["/kernel"]}>
            <ManagedRuntimePanel />
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>,
    );

    const batchPromise = deleteSessionsInBatches([
      { id: "first", profile: "default" },
      { id: "dup", profile: "default" },
    ]);

    await waitFor(() => {
      expect(calls.some((c) => c.startsWith("remote-a:DELETE:/api/sessions/first"))).toBe(true);
    });

    const switchBtn = await screen.findByRole("button", { name: /启动并切换到内置内核/ });
    fireEvent.click(switchBtn);

    // Switch completes natively before reload; renderer __HERMES_RUNTIME__ hasn't reloaded yet.
    applySwitch.resolve({ ok: true });
    await act(async () => {
      await Promise.resolve();
    });

    firstDelete.resolve({ ok: true });
    const result = await batchPromise;

    expect(result.abortedByConnectionSwitch).toBe(true);
    expect(calls.some((c) => c.includes("/dup"))).toBe(false);
    expect(calls.some((c) => c.startsWith("managed:"))).toBe(false);
  });

  it("P0-1 (/settings): blocks NEW delete/archive/organize operations while switch is pending and during post-ok reload window, and recovers if switch fails", async () => {
    const applySwitch = deferred<{ ok: boolean; error?: string }>();
    const applyMock = vi.fn(() => applySwitch.promise);
    setRuntime(
      { connectionMode: "remote", apiBaseUrl: "https://remote-a.example" },
      {
        getConnectionConfig: vi.fn().mockResolvedValue({
          mode: "remote",
          localUrl: "http://127.0.0.1:8642",
          remoteUrl: "https://remote-b.example",
          remoteTokenSet: true,
          remoteAuthMode: "token",
          effectiveMode: "remote",
        }),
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

    const applyBtn = (await screen.findByRole("button", { name: /保存并连接远程 Hermes/ })) as HTMLButtonElement;
    await waitFor(() => {
      expect(applyBtn.disabled).toBe(false);
    });
    fireEvent.click(applyBtn);
    await waitFor(() => {
      expect(applyMock).toHaveBeenCalledTimes(1);
    });

    // While switch is in flight, a NEWLY started batch delete MUST abort immediately with zero HTTP calls
    const duringDel = await deleteSessionsInBatches([{ id: "new-1", profile: "default" }]);
    expect(duringDel.abortedByConnectionSwitch).toBe(true);
    expect(transport.fetchJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();

    // A NEWLY started bulk archive MUST abort immediately with zero HTTP calls
    const duringArch = await archiveSessionsInBatches([{ id: "new-2", profile: "default" }], true);
    expect(duringArch.abortedByConnectionSwitch).toBe(true);
    expect(transport.patchJSON).not.toHaveBeenCalled();

    // A NEWLY started single archive mutation MUST reject without sending any request
    const { result: archHook } = renderHook(() => useArchiveSession({ recordUndoToast: false }), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });
    await expect(
      archHook.current.mutateAsync({ id: "new-3", profile: "default" }),
    ).rejects.toThrow(/connection_switched/);
    expect(transport.patchJSON).not.toHaveBeenCalled();
    expect(transport.postJSON).not.toHaveBeenCalled();

    // Resolve switch as FAILED -> lock must release so user can recover
    applySwitch.resolve({ ok: false, error: "unreachable" });
    await waitFor(() => {
      expect(screen.getByText(/unreachable/)).toBeTruthy();
    });

    transport.fetchJSON.mockResolvedValue({
      session_id: "ok-1",
      exists: true,
      runtime_revision: 1,
      runtime_generation: 1,
    });
    transport.deleteJSON.mockResolvedValue({ ok: true });
    const afterFail = await deleteSessionsInBatches([{ id: "ok-1", profile: "default" }]);
    expect(afterFail.abortedByConnectionSwitch).toBe(false);
    expect(afterFail.successCount).toBe(1);
  });

  it("P0-1 (quick archive timer): drops queued quick archive when connection transitions before timer/collapse or unmount flush", () => {
    vi.useFakeTimers();
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    const onCommit = vi.fn();

    const { result, unmount } = renderHook(() =>
      usePendingArchiveQueue({
        onCommit,
        durationMs: 4000,
        collapseMs: 220,
      }),
    );

    act(() => {
      result.current.scheduleArchive("key-remote-1");
    });

    // Connection transitions while countdown is pending
    const begin = (connectionFence as Record<string, unknown>).beginConnectionTransition as
      | (() => void)
      | undefined;
    if (begin) begin();
    else connectionFence.bumpBackendConnectionEpoch();

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    unmount();

    expect(onCommit).not.toHaveBeenCalled();
  });

  it("P0-3 (organize loop): aborts second profile POST when backend switches mid-organize, preventing alpha preview leak to remote", async () => {
    setRuntime({ connectionMode: "managed" });
    const firstPost = deferred<Record<string, unknown>>();
    const postedProfiles: string[] = [];

    transport.fetchJSON.mockImplementation(async (_path: string, init?: { body?: string }) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { profile?: string };
      postedProfiles.push(body.profile ?? "none");
      if (body.profile === "default") return firstPost.promise;
      return { new_folders: [], assignments: [] };
    });

    const planPromise = requestSessionOrganizePlan({
      folders: [{ id: "fld_1", name: "工作", icon: "folder", color: "neutral", createdAt: 1, updatedAt: 1 }],
      sessions: [
        makeSession("s-def", "default", "default-preview"),
        makeSession("s-alpha", "alpha", "alpha-secret-preview"),
      ],
      ownerOf: (s) => s.profile ?? "default",
      profile: "default",
    });

    await waitFor(() => {
      expect(postedProfiles).toEqual(["default"]);
    });

    // Switch initiated while first profile POST is still in flight
    const begin = (connectionFence as Record<string, unknown>).beginConnectionTransition as
      | (() => void)
      | undefined;
    if (begin) begin();
    else connectionFence.bumpBackendConnectionEpoch();

    firstPost.resolve({ new_folders: [], assignments: [] });
    await expect(planPromise).rejects.toThrow(/connection_switched/);

    // Alpha's preview MUST NEVER be POSTed to the new backend!
    expect(postedProfiles).toEqual(["default"]);
  });
});
