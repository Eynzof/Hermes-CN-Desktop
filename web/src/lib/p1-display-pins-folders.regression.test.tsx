// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { cliDelegationsBySessionAtom, type CliDelegationEntry } from "@/stores/cli-delegations";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { deriveSessionVisualState } from "@/lib/session-activity";
import { deriveSidebarSessionLists } from "@/lib/sidebar-session-lists";
import {
  __resetSessionProfilesForTests,
  noteListedSessions,
} from "@/lib/session-profile";
import {
  isSessionPinned,
  pinSession,
  readPinnedSessionIds,
  unpinScopedSessions,
} from "@/lib/session-ui-state";
import {
  assignSessionToFolder,
  createSessionFolder,
  getSessionFolderId,
  readSessionGroupingState,
  resolveSessionFolderId,
  SESSION_FOLDERS_STORAGE_KEY,
} from "@/lib/session-folders";
import { applySessionOrganizePlan } from "@/lib/session-folders-organize";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { sessionDragId } from "@/components/app-shell/workbench-dnd-wrappers";

const mocks = vi.hoisted(() => ({
  sessions: [] as SessionSummary[],
}));

vi.mock("@/hooks/use-sessions", () => ({
  useAllProfilesSessions: () => ({
    data: { sessions: mocks.sessions, total: mocks.sessions.length, limit: 50, offset: 0 },
    complete: true,
  }),
  prefetchSessionMessages: vi.fn(),
  useArchiveSession: () => ({ mutate: vi.fn() }),
  useUnarchiveSession: () => ({ mutate: vi.fn() }),
  useDeleteSessions: () => ({ mutateAsync: vi.fn(), isPending: false }),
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
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => getDefaultStore().get(activeProfileAtom),
}));

import { WorkbenchSidebar } from "@/components/app-shell/workbench-sidebar";

function makeSession(
  id: string,
  profile: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    id,
    profile,
    title,
    source: "web",
    model: "claude-opus-4-6",
    started_at: nowSec - 120,
    ended_at: nowSec - 60,
    last_active: nowSec - 60,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("P1-1 & P1-2 regressions: scoped sidebar summary/CLI delegations, pins, folders, remote URLs, and drag IDs", () => {
  afterEach(() => {
    cleanup();
    const store = getDefaultStore();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(cliDelegationsBySessionAtom, {});
    store.set(activeProfileAtom, "default");
    store.set(activeSessionIdAtom, null);
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    mocks.sessions = [];
    __resetSessionProfilesForTests();
    __resetUiStoreForTests();
  });

  it("P1-1: isolates settled runtime preview text and running CLI delegation status by row owner", () => {
    const store = getDefaultStore();
    store.set(activeProfileAtom, "default");
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);

    const alphaRuntime = {
      ...createEmptyChatRuntime(1000),
      ownerProfile: "alpha",
      streamStatus: "complete" as const,
      messages: [
        {
          id: "m-alpha",
          sessionId: "dup",
          role: "assistant" as const,
          createdAt: 1000,
          status: "complete" as const,
          parts: [{ type: "text" as const, text: "alpha private text" }],
        },
      ],
    };
    store.set(chatRuntimeBySessionAtom, { dup: alphaRuntime });

    const defaultDup = makeSession("dup", "default", "Default Dup", {
      preview: "default safe preview",
    });
    const alphaDup = makeSession("dup", "alpha", "Alpha Dup", {
      preview: "alpha fallback preview",
    });
    mocks.sessions = [defaultDup, alphaDup];

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <WorkbenchSidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // "alpha private text" must appear ONLY once (under alpha/dup), NEVER under default/dup
    expect(screen.getAllByText("alpha private text")).toHaveLength(1);
    expect(screen.getByText("default safe preview")).toBeTruthy();

    // Local CLI delegation in alpha must NOT make default/dup show "waiting"
    const alphaDelegation: CliDelegationEntry = {
      id: "del-1",
      agent: "codex",
      origin: "events",
      execution: "foreground",
      status: "running",
      profile: "alpha",
      promptExcerpt: "",
      outputTail: "",
      timeline: [],
      startedAt: 1000,
    };
    const cliMap = { dup: [alphaDelegation] };
    expect(
      deriveSessionVisualState(defaultDup, { cliDelegationsBySession: cliMap }).status,
    ).toBe("completed");
    expect(
      deriveSessionVisualState(alphaDup, { cliDelegationsBySession: cliMap }).status,
    ).toBe("waiting");
  });

  it("P1-2: pinning one duplicate never hides its sibling, and unpinning alpha keeps default pinned", () => {
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);
    const defaultDup = makeSession("dup", "default", "Default Dup");
    const alphaDup = makeSession("dup", "alpha", "Alpha Dup");

    pinSession("dup", "default");
    const lists = deriveSidebarSessionLists(
      [defaultDup, alphaDup],
      readPinnedSessionIds(),
      () => false,
    );

    expect(lists.pinned.map((s) => s.profile)).toEqual(["default"]);
    expect(lists.recent.map((s) => s.profile)).toEqual(["alpha"]);

    // Unpinning alpha/dup must leave default/dup pinned
    unpinScopedSessions([{ id: "dup", profile: "alpha" }]);
    expect(isSessionPinned("dup", "default")).toBe(true);
    expect(isSessionPinned("dup", "alpha")).toBe(false);
  });

  it("P1-2: alpha organize/folder move preserves default legacy bare assignment, isolates remote URLs, and uses distinct drag IDs", () => {
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);

    const folderA = createSessionFolder({ name: "Folder A" })!;
    const folderB = createSessionFolder({ name: "Folder B" })!;
    // Legacy bare assignment belonging to default
    writeUiValue(SESSION_FOLDERS_STORAGE_KEY, {
      ...readSessionGroupingState(),
      assignments: { dup: folderA.id },
    });

    // Moving alpha/dup via organize must NOT delete default's bare assignment
    applySessionOrganizePlan({
      newFolders: [],
      moves: [{ sessionId: "dup", profile: "alpha", folderId: folderB.id, newFolderName: null }],
    });
    const afterOrganize = readSessionGroupingState();
    expect(resolveSessionFolderId(afterOrganize, "dup", "default")).toBe(folderA.id);
    expect(resolveSessionFolderId(afterOrganize, "dup", "alpha")).toBe(folderB.id);

    // Direct assignSessionToFolder for alpha/dup also preserves default's bare assignment
    assignSessionToFolder("dup", folderA.id, "alpha");
    expect(readSessionGroupingState().assignments.dup).toBe(folderA.id);

    // Remote URL isolation: folder keys on Remote A must NOT resolve on Remote B
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "remote",
      apiBaseUrl: "https://remote-a.example",
    };
    const remoteFolderA = createSessionFolder({ name: "Remote A Folder" })!;
    assignSessionToFolder("dup", remoteFolderA.id, "alpha");
    expect(getSessionFolderId("dup", "alpha")).toBe(remoteFolderA.id);

    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "remote",
      apiBaseUrl: "https://remote-b.example",
    };
    expect(getSessionFolderId("dup", "alpha")).toBeNull();

    // Drag IDs distinguish same session_id across different profiles
    const defaultDup = makeSession("dup", "default", "Default Dup");
    const alphaDup = makeSession("dup", "alpha", "Alpha Dup");
    expect(sessionDragId(defaultDup)).not.toBe(sessionDragId(alphaDup));
  });
});
