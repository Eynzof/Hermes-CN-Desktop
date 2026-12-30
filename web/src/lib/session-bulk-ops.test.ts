// @vitest-environment jsdom
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import {
  __resetConnectionFenceForTests,
  beginConnectionTransition,
  bumpBackendConnectionEpoch,
  captureConnectionFence,
} from "@/lib/connection-fence";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetWebappAuthRedirectForTests } from "@/lib/webapp-auth";
import { __resetDemoFlagForTests, setDemoModeSnapshotInternal } from "@/demo/flag";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { archiveSessionRequest, archiveSessionsInBatches } from "@/lib/session-bulk-ops";
import { fetchSessionsList } from "@/hooks/use-sessions";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetEnv() {
  delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  delete (window as Window & { __HERMES_UI_SURFACE__?: string }).__HERMES_UI_SURFACE__;
  delete (window as Window & { __HERMES_DASHBOARD_PROFILE__?: string }).__HERMES_DASHBOARD_PROFILE__;
  delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as Window & { hermesDesktop?: unknown }).hermesDesktop;
}

function setGatewayWebappEnv(activeProfile = "work") {
  resetEnv();
  window.__HERMES_UI_SURFACE__ = "webapp";
  window.__HERMES_DASHBOARD_PROFILE__ = "default";
  getDefaultStore().set(activeProfileAtom, activeProfile);
}

function setTauriDesktopEnv(connectionMode: "managed" | "local" | "remote", apiBaseUrl?: string) {
  resetEnv();
  window.__TAURI_INTERNALS__ = {};
  window.hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
  } as unknown as Window["hermesDesktop"];
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode,
    backendReady: true,
    ...(apiBaseUrl ? { apiBaseUrl } : {}),
  };
}

describe("session archive routing across Gateway Webapp, Tauri Remote, and Tauri Local/Managed (V110-P0-04)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    transport.fetchJSON.mockReset();
    transport.postJSON.mockReset();
    transport.deleteJSON.mockReset();
    transport.patchJSON.mockReset();
    resetEnv();
    __resetConnectionFenceForTests();
    __resetSessionProfilesForTests();
    __resetUiStoreForTests();
    __resetWebappAuthRedirectForTests();
    __resetDemoFlagForTests();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("uses fenced PATCH /api/sessions/{id} (never POST/DELETE .../archive) for single archive & unarchive in Gateway Webapp across work and default profiles", async () => {
    setGatewayWebappEnv("work");
    let workRev = 1;
    let defaultRev = 4;
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path === "/api/sessions/sess-1/mutation-snapshot?profile=work") {
        return { session_id: "sess-1", exists: true, runtime_revision: workRev, runtime_generation: 2 };
      }
      if (path === "/api/sessions/sess-1/mutation-snapshot?profile=default") {
        return { session_id: "sess-1", exists: true, runtime_revision: defaultRev, runtime_generation: 7 };
      }
      throw new Error(`unexpected GET ${path}`);
    });
    transport.patchJSON.mockImplementation(async (path: string) => {
      if (path.includes("profile=work")) workRev += 1;
      if (path.includes("profile=default")) defaultRev += 1;
      return { ok: true };
    });

    // Archive work session
    await archiveSessionRequest("sess-1", "work", true, captureConnectionFence());
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenLastCalledWith(
      "/api/sessions/sess-1?profile=work",
      expect.objectContaining({
        archived: true,
        profile: "work",
        expected_revision: 1,
        expected_generation: 2,
        request_id: expect.any(String),
      }),
    );

    // Unarchive work session (reads fresh revision 2)
    await archiveSessionRequest("sess-1", "work", false, captureConnectionFence());
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenLastCalledWith(
      "/api/sessions/sess-1?profile=work",
      expect.objectContaining({
        archived: false,
        profile: "work",
        expected_revision: 2,
        expected_generation: 2,
        request_id: expect.any(String),
      }),
    );

    // Archive default session with colliding ID — exact profile=default, zero cross-profile bleed
    await archiveSessionRequest("sess-1", "default", true, captureConnectionFence());
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenLastCalledWith(
      "/api/sessions/sess-1?profile=default",
      expect.objectContaining({
        archived: true,
        profile: "default",
        expected_revision: 4,
        expected_generation: 7,
        request_id: expect.any(String),
      }),
    );
  });

  it("routes bulk archive and bulk unarchive through patchSessionFenced with isolated profiles in Gateway Webapp", async () => {
    setGatewayWebappEnv("work");
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path === "/api/sessions/dup/mutation-snapshot?profile=work") {
        return { session_id: "dup", exists: true, runtime_revision: 3, runtime_generation: 1 };
      }
      if (path === "/api/sessions/dup/mutation-snapshot?profile=default") {
        return { session_id: "dup", exists: true, runtime_revision: 9, runtime_generation: 5 };
      }
      throw new Error(`unexpected GET ${path}`);
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    const archiveResult = await archiveSessionsInBatches(
      [
        { id: "dup", profile: "work" },
        { id: "dup", profile: "default" },
      ],
      true,
    );

    expect(archiveResult.successCount).toBe(2);
    expect(archiveResult.failureCount).toBe(0);
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledTimes(2);
    expect(transport.patchJSON).toHaveBeenNthCalledWith(
      1,
      "/api/sessions/dup?profile=work",
      expect.objectContaining({
        archived: true,
        profile: "work",
        expected_revision: 3,
        expected_generation: 1,
      }),
    );
    expect(transport.patchJSON).toHaveBeenNthCalledWith(
      2,
      "/api/sessions/dup?profile=default",
      expect.objectContaining({
        archived: true,
        profile: "default",
        expected_revision: 9,
        expected_generation: 5,
      }),
    );

    transport.patchJSON.mockClear();
    const unarchiveResult = await archiveSessionsInBatches(
      [{ id: "dup", profile: "work" }],
      false,
    );
    expect(unarchiveResult.successCount).toBe(1);
    expect(transport.deleteJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/dup?profile=work",
      expect.objectContaining({
        archived: false,
        profile: "work",
        expected_revision: 3,
        expected_generation: 1,
      }),
    );
  });

  it("uses archived=include (never include_archived=true) on Gateway Webapp session list reads so Core-archived rows remain visible", async () => {
    setGatewayWebappEnv("work");
    transport.fetchJSON.mockResolvedValue({ sessions: [], total: 0, limit: 100, offset: 0 });

    await fetchSessionsList(50, 0, { includeArchived: true, profile: "work" });
    expect(transport.fetchJSON).toHaveBeenLastCalledWith(
      "/api/sessions?limit=50&offset=0&order=recent&archived=include&profile=work",
      expect.anything(),
      expect.anything(),
    );

    await fetchSessionsList(50, 0, { includeArchived: true, profile: "default" });
    expect(transport.fetchJSON).toHaveBeenLastCalledWith(
      "/api/sessions?limit=50&offset=0&order=recent&archived=include&profile=default",
      expect.anything(),
      expect.anything(),
    );
  });

  it("enforces connection fence in Gateway Webapp between mutation-snapshot and PATCH and aborts remaining bulk items", async () => {
    setGatewayWebappEnv("work");
    const snap = deferred<{
      session_id: string;
      exists: boolean;
      runtime_revision: number;
      runtime_generation: number;
    }>();
    transport.fetchJSON.mockReturnValueOnce(snap.promise);

    const fence = captureConnectionFence();
    const pending = archiveSessionRequest("fenced-1", "work", true, fence);
    bumpBackendConnectionEpoch();
    snap.resolve({ session_id: "fenced-1", exists: true, runtime_revision: 1, runtime_generation: 1 });

    await expect(pending).rejects.toThrow(/connection_switched/);
    expect(transport.patchJSON).not.toHaveBeenCalled();
    expect(transport.postJSON).not.toHaveBeenCalled();

    // Active transition blocks an entire bulk batch immediately
    beginConnectionTransition();
    const batch = await archiveSessionsInBatches(
      [
        { id: "b1", profile: "work" },
        { id: "b2", profile: "default" },
      ],
      true,
    );
    expect(batch.abortedByConnectionSwitch).toBe(true);
    expect(batch.successCount).toBe(0);
    expect(batch.failureCount).toBe(2);
    expect(transport.patchJSON).not.toHaveBeenCalled();
  });

  it("uses fenced PATCH for explicit non-Tauri browser runtime (platform=web, connectionMode=managed, no browserCompanion)", async () => {
    resetEnv();
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "managed",
      backendReady: true,
    };
    transport.fetchJSON.mockResolvedValue({
      session_id: "web-1",
      exists: true,
      runtime_revision: 2,
      runtime_generation: 1,
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    await archiveSessionRequest("web-1", "work", true, captureConnectionFence());

    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/web-1?profile=work",
      expect.objectContaining({
        archived: true,
        profile: "work",
        expected_revision: 2,
        expected_generation: 1,
      }),
    );
  });

  it("keeps fenced PATCH in Tauri Remote mode", async () => {
    setTauriDesktopEnv("remote", "https://remote.example");
    transport.fetchJSON.mockResolvedValue({
      session_id: "rem-1",
      exists: true,
      runtime_revision: 6,
      runtime_generation: 3,
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    await archiveSessionRequest("rem-1", "work", true, captureConnectionFence());
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/rem-1?profile=work",
      expect.objectContaining({
        archived: true,
        profile: "work",
        expected_revision: 6,
        expected_generation: 3,
      }),
    );
  });

  it("preserves Rust api_proxy POST/DELETE .../archive and include_archived=true in Tauri Managed and Local modes", async () => {
    for (const mode of ["managed", "local"] as const) {
      vi.clearAllMocks();
      setTauriDesktopEnv(mode);
      transport.fetchJSON.mockResolvedValue({ sessions: [], total: 0, limit: 50, offset: 0 });
      transport.postJSON.mockResolvedValue({ ok: true });
      transport.deleteJSON.mockResolvedValue({ ok: true });

      await archiveSessionRequest("desk-1", "work", true, captureConnectionFence());
      expect(transport.postJSON).toHaveBeenCalledWith(
        "/api/sessions/desk-1/archive?profile=work",
        {},
        expect.anything(),
      );
      expect(transport.patchJSON).not.toHaveBeenCalled();

      await archiveSessionRequest("desk-1", "work", false, captureConnectionFence());
      expect(transport.deleteJSON).toHaveBeenCalledWith(
        "/api/sessions/desk-1/archive?profile=work",
        undefined,
        expect.anything(),
      );
      expect(transport.patchJSON).not.toHaveBeenCalled();

      await fetchSessionsList(50, 0, { includeArchived: true, profile: "work" });
      expect(String(transport.fetchJSON.mock.calls[0]?.[0])).toContain("include_archived=true");
      expect(String(transport.fetchJSON.mock.calls[0]?.[0])).not.toContain("archived=include");
    }
  });

  it("preserves Rust api_proxy routing for Browser Companion Local and Demo mode, and uses fenced PATCH for Browser Companion Remote", async () => {
    // 1) Browser Companion Local -> goes through Rust api_proxy (ConnectionMode::Local)
    resetEnv();
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      browserCompanion: true,
      connectionMode: "local",
      apiBaseUrl: "http://127.0.0.1:9550",
      backendReady: true,
    };
    transport.postJSON.mockResolvedValue({ ok: true });
    await archiveSessionRequest("bc-1", "work", true, captureConnectionFence());
    expect(transport.postJSON).toHaveBeenCalledWith(
      "/api/sessions/bc-1/archive?profile=work",
      {},
      expect.anything(),
    );
    expect(transport.patchJSON).not.toHaveBeenCalled();

    // 2) Browser Companion Remote -> skips Rust local archive, uses fenced PATCH
    vi.clearAllMocks();
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      browserCompanion: true,
      connectionMode: "remote",
      apiBaseUrl: "http://127.0.0.1:9550",
      backendReady: true,
    };
    transport.fetchJSON.mockResolvedValue({
      session_id: "bc-2",
      exists: true,
      runtime_revision: 1,
      runtime_generation: 1,
    });
    transport.patchJSON.mockResolvedValue({ ok: true });
    await archiveSessionRequest("bc-2", "work", true, captureConnectionFence());
    expect(transport.postJSON).not.toHaveBeenCalled();
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/bc-2?profile=work",
      expect.objectContaining({ archived: true, profile: "work" }),
    );

    // 3) Demo mode (even on a webapp host) -> handled by demo/rest-router.ts (/archive + include_archived)
    vi.clearAllMocks();
    setGatewayWebappEnv("default");
    setDemoModeSnapshotInternal({ active: true });
    transport.postJSON.mockResolvedValue({ ok: true });
    await archiveSessionRequest("demo-1", "default", true, captureConnectionFence());
    expect(transport.postJSON).toHaveBeenCalledWith(
      "/api/sessions/demo-1/archive?profile=default",
      {},
      expect.anything(),
    );
    expect(transport.patchJSON).not.toHaveBeenCalled();
  });
});
