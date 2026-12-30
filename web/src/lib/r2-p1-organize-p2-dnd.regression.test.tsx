// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { scopedSessionKey } from "@/lib/session-key";
import { bumpBackendConnectionEpoch, __resetConnectionFenceForTests } from "@/lib/connection-fence";
import {
  createSessionFolder,
  readSessionGroupingState,
  resolveSessionFolderId,
} from "@/lib/session-folders";
import { __resetSessionProfilesForTests, noteListedSessions } from "@/lib/session-profile";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { useSessionOrganize } from "@/components/app-shell/use-session-organize";
import {
  resolveWorkbenchDragEnd,
  type SessionDragData,
} from "@/components/app-shell/workbench-dnd-wrappers";
import {
  applyGroupSessionOrder,
  hasCustomGroupOrder,
  reorderGroupSessionIds,
} from "@/lib/workbench-session-order";

function makeSession(id: string, profile: string, title = `会话 ${id}`): SessionSummary {
  return {
    id,
    profile,
    title,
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

describe("R2 P1-4 & P2 regressions: organize preview membership/epoch guards and composite-key DnD reordering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    localStorage.clear();
    __resetConnectionFenceForTests();
    __resetSessionProfilesForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("P1-4: organize preview rejects apply when target row disappears from eligible set OR when switch epoch bumps", async () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      backendReady: true,
    };
    const folder = createSessionFolder({ name: "工作" })!;
    const alphaRow = makeSession("s-1", "alpha", "Alpha 1");

    transport.fetchJSON.mockResolvedValue({
      new_folders: [],
      moves: [{ session_id: "s-1", folder_id: folder.id }],
    });

    // Case 1: Row disappears from uncategorizedSessions before user clicks Apply
    const { result, rerender } = renderHook(
      ({ sessions }: { sessions: SessionSummary[] }) =>
        useSessionOrganize({
          folders: [folder],
          uncategorizedSessions: sessions,
          ownerOf: (s) => s.profile ?? "default",
          profile: "default",
        }),
      { initialProps: { sessions: [alphaRow] } },
    );

    act(() => {
      result.current.triggerOrganize();
    });

    await waitFor(() => {
      expect(result.current.previewPlan?.moves).toHaveLength(1);
    });

    // Row vanishes before apply
    rerender({ sessions: [] });

    act(() => {
      result.current.applyPreview({
        newFolders: [],
        moves: [{ sessionId: "s-1", profile: "alpha", folderId: folder.id, newFolderName: null }],
        moveCount: 1,
        newFolderCount: 0,
      });
    });

    expect(resolveSessionFolderId(readSessionGroupingState(), "s-1", "alpha")).toBeNull();

    // Case 2: Switch epoch bumps before user clicks Apply (even while row still exists)
    rerender({ sessions: [alphaRow] });
    act(() => {
      result.current.triggerOrganize();
    });
    await waitFor(() => {
      expect(result.current.previewPlan?.moves).toHaveLength(1);
    });

    bumpBackendConnectionEpoch();

    act(() => {
      result.current.applyPreview({
        newFolders: [],
        moves: [{ sessionId: "s-1", profile: "alpha", folderId: folder.id, newFolderName: null }],
        moveCount: 1,
        newFolderCount: 0,
      });
    });

    expect(resolveSessionFolderId(readSessionGroupingState(), "s-1", "alpha")).toBeNull();
  });

  it("P2: DnD reordering preserves composite identity across colliding same-ID rows (non-null reorder & distinct rank lookup)", () => {
    (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      connectionMode: "managed",
      backendReady: true,
    };
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);

    const defaultDup = makeSession("dup", "default", "Default Dup");
    const alphaDup = makeSession("dup", "alpha", "Alpha Dup");
    const defKey = scopedSessionKey({ id: "dup", profile: "default" });
    const alphaKey = scopedSessionKey({ id: "dup", profile: "alpha" });

    const activeData: SessionDragData = {
      type: "session",
      sessionId: "dup",
      sessionKey: alphaKey,
      groupKey: "recent",
      currentFolderId: null,
      session: alphaDup,
    };
    const overData: SessionDragData = {
      type: "session",
      sessionId: "dup",
      sessionKey: defKey,
      groupKey: "recent",
      currentFolderId: null,
      session: defaultDup,
    };

    const action = resolveWorkbenchDragEnd({
      active: { data: { current: activeData } },
      over: { data: { current: overData } },
    } as unknown as Parameters<typeof resolveWorkbenchDragEnd>[0]);
    expect(action.type).toBe("reorder_group");
    if (action.type !== "reorder_group") throw new Error("expected reorder_group");

    // Must carry distinct composite keys (not collapsed bare "dup" === "dup")
    const typedAction = action as { activeSessionKey?: string; overSessionKey?: string };
    expect(typedAction.activeSessionKey).toBe(alphaKey);
    expect(typedAction.overSessionKey).toBe(defKey);

    // Reordering visible composite keys must return a valid new order (NOT null)
    const visibleKeys = [defKey, alphaKey];
    const nextOrder = reorderGroupSessionIds(
      visibleKeys,
      typedAction.activeSessionKey!,
      typedAction.overSessionKey!,
    );
    expect(nextOrder).toEqual([alphaKey, defKey]);

    // Applying saved composite order must rank alpha/dup BEFORE default/dup
    const sorted = applyGroupSessionOrder([defaultDup, alphaDup], nextOrder!);
    expect(sorted.map((s) => `${s.profile}:${s.id}`)).toEqual(["alpha:dup", "default:dup"]);
    expect(hasCustomGroupOrder({ recent: nextOrder! }, "recent", [defaultDup, alphaDup])).toBe(true);
  });
});
