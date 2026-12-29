// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { activeProfileAtom } from "@/stores/ui";
import { __resetSessionProfilesForTests, noteListedSessions } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { rememberSessionAlias } from "@/lib/session-map";
import {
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
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({ request: gatewayReq }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => getDefaultStore().get(activeProfileAtom),
  useProfiles: () => ({
    data: [{ name: "default" }, { name: "alpha" }],
    isSuccess: true,
  }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));
vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({
    branchSession: vi.fn(),
    branchingSessionId: null,
    error: "",
    clearError: vi.fn(),
  }),
}));

import { useWorkspaceActions } from "@/hooks/use-workspace-actions";
import { HistoryRoute } from "@/routes/history";

function makeSession(
  id: string,
  profile: string,
  title: string,
  cwd: string,
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    profile,
    title,
    cwd,
    source: "web",
    model: "claude-opus-4-6",
    started_at: nowSec - 120,
    ended_at: null,
    last_active: nowSec - 60,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

describe("R2 P0-2 regression: changeSessionCwd stops writing bare workspace aliases and ignores conflicting bare keys", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    getDefaultStore().set(activeProfileAtom, "default");
    __resetSessionProfilesForTests();
    __resetUiStoreForTests();
  });

  it("P0-2: moving alpha/dup to /moved never writes bare dup->/moved, never alters default/dup cache, and /history?workspace=/moved only deletes alpha/dup", async () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      backendReady: true,
    };
    vi.spyOn(runtime, "isManaged").mockReturnValue(true);

    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);
    rememberSessionAlias("gw-alpha", "dup");

    gatewayReq.mockResolvedValue({ ok: true, cwd: "/moved" });

    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    qc.setQueryData(["sessions", "default", 200, 0, "all"], {
      sessions: [makeSession("dup", "default", "Default Dup", "/default")],
      total: 1,
      limit: 200,
      offset: 0,
    });
    qc.setQueryData(["sessions", "alpha", 200, 0, "all"], {
      sessions: [makeSession("dup", "alpha", "Alpha Dup", "/alpha")],
      total: 1,
      limit: 200,
      offset: 0,
    });

    const { result } = renderHook(() => useWorkspaceActions(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    });

    await act(async () => {
      await result.current.changeSessionCwd({
        cwd: "/moved",
        runtimeSessionId: "gw-alpha",
        storedSessionId: "dup",
        profile: "alpha",
        sessionIds: ["gw-alpha", "dup"],
      });
    });

    // 1. Default's cached cwd MUST stay /default, not /moved
    const defCache = qc.getQueryData<{ sessions: SessionSummary[] }>(["sessions", "default", 200, 0, "all"]);
    expect(defCache?.sessions[0]?.cwd).toBe("/default");

    // 2. Local workspace map MUST NOT contain bare "dup" -> "/moved"
    const rawMap = readSessionWorkspaceMap();
    expect(rawMap["dup"]).toBeUndefined();

    // 3. Clear cache and open /history?workspace=/moved -> 全部档案 -> 全选删除 -> ONLY alpha receives DELETE
    qc.clear();
    const deletedUrls: string[] = [];
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("/mutation-snapshot")) {
        return { session_id: "dup", exists: true, runtime_revision: 1, runtime_generation: 1 };
      }
      if (path.includes("profile=alpha")) {
        return {
          sessions: [makeSession("dup", "alpha", "Alpha Dup", "/moved")],
          total: 1,
          limit: 200,
          offset: 0,
        };
      }
      return {
        sessions: [makeSession("dup", "default", "Default Dup", "/default")],
        total: 1,
        limit: 200,
        offset: 0,
      };
    });
    transport.deleteJSON.mockImplementation(async (path: string) => {
      deletedUrls.push(path);
      return { ok: true };
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history?workspace=%2Fmoved"]}>
          <HistoryRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "全部档案" }));
    await screen.findByText("Alpha Dup");
    expect(screen.queryByText("Default Dup")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    fireEvent.click(screen.getByRole("button", { name: "全选筛选结果" }));
    fireEvent.click(screen.getByRole("button", { name: /删除所选/ }));
    fireEvent.click(screen.getByRole("button", { name: /确认删除/ }));

    await waitFor(() => {
      expect(deletedUrls).toHaveLength(1);
    });
    expect(deletedUrls[0]).toContain("profile=alpha");
  });

  it("P0-2: conflicting Core cwd takes precedence over ambiguous legacy bare workspace mapping", () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      backendReady: true,
    };
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);
    rememberSessionWorkspace("dup", "/moved"); // legacy bare key

    const map = readSessionWorkspaceMap();
    // Core explicitly says default/dup is in /default -> legacy bare /moved MUST NOT win!
    expect(resolveSessionWorkspaceForOwner(map, "dup", "/default", "default")).toBe("/default");
    expect(resolveSessionWorkspaceForOwner(map, "dup", "/moved", "alpha")).toBe("/moved");
    // When Core has NO cwd and session is not colliding, legacy bare still works for launch owner
    rememberSessionWorkspace("legacy-only", "/legacy");
    expect(resolveSessionWorkspaceForOwner(readSessionWorkspaceMap(), "legacy-only", null, "default")).toBe("/legacy");
  });
});
