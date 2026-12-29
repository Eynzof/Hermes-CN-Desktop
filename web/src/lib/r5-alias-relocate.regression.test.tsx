// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetConnectionFenceForTests } from "@/lib/connection-fence";
import { scopedSessionKey } from "@/lib/session-key";
import { invalidateAttachedSessions, rememberSessionMapping } from "@/lib/session-map";
import {
  __resetSessionProfilesForTests,
  noteListedSessions,
  rememberSessionProfile,
} from "@/lib/session-profile";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import {
  createWorkspaceProject,
  mirrorSessionWorkspaceMapping,
  readSessionWorkspaceMap,
  rememberSessionWorkspace,
  resolveSessionWorkspaceForOwner,
  sessionRefsInWorkspace,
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

import { useWorkspaceActions } from "@/hooks/use-workspace-actions";

const PID = "20261220_000000_abcdef";
const LEGACY_PID = "20261220_000000_111111";

function setManagedRuntime() {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    connectionMode: "managed",
  };
}

describe("R5 regression: legacy bare gateway alias must never move active/default profile during folder relocation", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    invalidateAttachedSessions();
    __resetConnectionFenceForTests();
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("cold start with 25h-old bare gw-previous -> shared PID, default scoped at /manual and alpha at /before moves ONLY alpha", async () => {
    setManagedRuntime();
    const project = createWorkspaceProject("R5Cold", ["/before"]);

    // 25h-old expired gateway alias mapping pointing to shared persistent ID
    writeUiValue("hermes:gateway-session-map", {
      "gw-previous": { persistentId: PID, ts: Date.now() - 25 * 60 * 60 * 1000 },
    });
    noteListedSessions("default", [PID]);
    noteListedSessions("alpha", [PID]);
    rememberSessionProfile("gw-previous", "alpha");

    // Pre-existing workspace store: legacy bare gw-previous -> /before,
    // default explicitly scoped at /manual, alpha explicitly scoped at /before.
    writeUiValue("hermes-cn-ui.sessionWorkspaces", {
      "gw-previous": "/before",
      [scopedSessionKey({ id: PID, profile: "default" })]: "/manual",
      [scopedSessionKey({ id: PID, profile: "alpha" })]: "/before",
    });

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

    // ProjectFolders passes active profile ("default") with both rows off-page (knownSessions=[])
    const outcome = await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", [], "default"),
    );

    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]).toMatchObject({ session_key: PID, profile: "alpha", cwd: "/after" });
    expect(outcome.moved).toEqual([PID]);
    expect(
      resolveSessionWorkspaceForOwner(readSessionWorkspaceMap(), PID, "/manual", "default"),
    ).toBe("/manual");
    expect(
      resolveSessionWorkspaceForOwner(readSessionWorkspaceMap(), PID, "/after", "alpha"),
    ).toBe("/after");
  });

  it("old unscoped store with NO default-scoped record and alpha-owned bare gw-previous moves ONLY alpha", async () => {
    setManagedRuntime();
    const project = createWorkspaceProject("R5Unscoped", ["/before"]);

    writeUiValue("hermes:gateway-session-map", {
      "gw-previous": { persistentId: PID, ts: Date.now() - 25 * 60 * 60 * 1000 },
    });
    rememberSessionProfile("gw-previous", "alpha");
    rememberSessionProfile(PID, "alpha");

    // No default-scoped record at all; only bare gw-previous and explicit alpha scoped entry
    writeUiValue("hermes-cn-ui.sessionWorkspaces", {
      "gw-previous": "/before",
      [scopedSessionKey({ id: PID, profile: "alpha" })]: "/before",
    });

    expect(sessionRefsInWorkspace("/before")).toEqual([
      { sessionId: PID, profile: "alpha", scoped: true },
    ]);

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

    await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", [], "default"),
    );

    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]).toMatchObject({ session_key: PID, profile: "alpha", cwd: "/after" });
  });

  it("changeSessionCwd on default followed by later gateway alias registration and mirror moves ONLY alpha", async () => {
    setManagedRuntime();
    const project = createWorkspaceProject("R5Resume", ["/before"]);

    // Initially bare gw-previous -> /before exists before gateway-session-map links it to PID
    writeUiValue("hermes-cn-ui.sessionWorkspaces", {
      "gw-previous": "/before",
      [scopedSessionKey({ id: PID, profile: "alpha" })]: "/before",
    });

    const moveCalls: Array<Record<string, unknown>> = [];
    transport.fetchJSON.mockResolvedValue({ path: "/after", entries: [], error: null });
    gatewayReq.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.workspace.move") {
        moveCalls.push(params);
        return { cwd: String(params.cwd ?? "/after") };
      }
      return {};
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useWorkspaceActions(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    // 1. default changes cwd to /manual BEFORE gw-previous -> PID alias is registered
    await act(async () =>
      result.current.changeSessionCwd({
        cwd: "/manual",
        storedSessionId: PID,
        profile: "default",
      }),
    );
    moveCalls.length = 0;

    // 2. Later alpha resumes / registers alias and mirrors workspace mapping
    rememberSessionProfile("gw-previous", "alpha");
    rememberSessionProfile(PID, "alpha");
    rememberSessionMapping("gw-previous", PID, "alpha");
    mirrorSessionWorkspaceMapping("gw-previous", PID, "alpha");
    // Even an unscoped mirror call must not recreate a bare PID -> /before entry
    mirrorSessionWorkspaceMapping("gw-previous", PID);

    expect(readSessionWorkspaceMap()[PID]).toBeUndefined();

    // 3. Relocate /before -> /after with ProjectFolders active profile = "default"
    await act(async () =>
      result.current.relocateProjectFolder(project, "/before", "/after", [], "default"),
    );

    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]).toMatchObject({ session_key: PID, profile: "alpha", cwd: "/after" });
  });

  it("control: pure legacy single-profile unshared bare gateway alias still relocates cleanly", async () => {
    setManagedRuntime();
    const project = createWorkspaceProject("R5LegacySingle", ["/before"]);

    writeUiValue("hermes:gateway-session-map", {
      "gw-legacy": { persistentId: LEGACY_PID, ts: Date.now() - 25 * 60 * 60 * 1000 },
    });
    rememberSessionWorkspace("gw-legacy", "/before");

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
      result.current.relocateProjectFolder(project, "/before", "/after", [], "default"),
    );

    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]).toMatchObject({ session_key: LEGACY_PID, cwd: "/after" });
    expect(outcome.moved).toEqual([LEGACY_PID]);
  });
});
