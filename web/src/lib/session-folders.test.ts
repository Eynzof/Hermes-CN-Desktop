// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SESSION_FOLDERS_STORAGE_KEY,
  addBookmarkedWorkspace,
  assignSessionToFolder,
  createSessionFolder,
  deleteSessionFolder,
  expandSessionFolder,
  folderGroupOrderKey,
  folderNewChatRoute,
  folderTopItemId,
  getSessionFolderId,
  pinTopItemId,
  pruneDeletedSessionsFromFolders,
  readBookmarkedWorkspaces,
  readSessionGroupingState,
  removeBookmarkedWorkspace,
  removeSessionFromGrouping,
  resetFolderGroupSessionOrder,
  resolveSessionFolderId,
  saveFolderGroupSessionOrder,
  savePinnedTopOrder,
  sessionFolderKey,
  toggleBookmarkedWorkspace,
  toggleFolderCollapsed,
  unassignSessionFromFolder,
  updateSessionFolder,
} from "./session-folders";
import { __resetUiStoreForTests, readUiValue, writeUiValue } from "./ui-store";
import {
  __resetWorkbenchSessionOrderForTests,
  WORKBENCH_SESSION_ORDER_STORAGE_KEY,
} from "./workbench-session-order";

describe("session-folders store & migration", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    __resetWorkbenchSessionOrderForTests();
  });

  afterEach(() => {
    __resetUiStoreForTests();
    __resetWorkbenchSessionOrderForTests();
  });

  it("supports virtual folder CRUD without losing sessions when deleting a folder", () => {
    const created = createSessionFolder({
      name: "产品研究与竞品",
      color: "violet",
      icon: "spark",
      defaultCwd: "/Users/demo/work/research/",
    });
    expect(created).not.toBeNull();
    expect(created!.id).toMatch(/^fld_/);
    expect(created!.defaultCwd).toBe("/Users/demo/work/research");
    expect(readBookmarkedWorkspaces()).toContain("/Users/demo/work/research");

    assignSessionToFolder("sess-1", created!.id, "default");
    expect(getSessionFolderId("sess-1", "default")).toBe(created!.id);

    const updated = updateSessionFolder(created!.id, {
      name: "前端架构评审",
      color: "blue",
      icon: "code",
      defaultCwd: null,
    });
    expect(updated).toMatchObject({
      id: created!.id,
      name: "前端架构评审",
      color: "blue",
      icon: "code",
      defaultCwd: null,
    });

    // Deleting a folder removes only the folder & its assignments; sessions fall back cleanly.
    expect(deleteSessionFolder(created!.id)).toBe(true);
    const state = readSessionGroupingState();
    expect(state.folders).toEqual([]);
    expect(state.assignments).toEqual({});
    expect(state.pinnedTopOrder).toEqual([]);
    expect(getSessionFolderId("sess-1", "default")).toBeNull();
  });

  it("isolates assignments across profiles via composite keys while supporting bare sessionId fallback", () => {
    const folderA = createSessionFolder({ name: "默认档案主题", color: "blue" })!;
    const folderB = createSessionFolder({ name: "研发档案主题", color: "green" })!;

    assignSessionToFolder("shared-id", folderA.id, "default");
    assignSessionToFolder("shared-id", folderB.id, "dev");

    expect(getSessionFolderId("shared-id", "default")).toBe(folderA.id);
    expect(getSessionFolderId("shared-id", "dev")).toBe(folderB.id);
    expect(getSessionFolderId("shared-id", "other")).toBeNull();

    // Bare legacy assignment still resolves for any profile as fallback.
    const state = readSessionGroupingState();
    writeUiValue(SESSION_FOLDERS_STORAGE_KEY, {
      ...state,
      assignments: { ...state.assignments, "legacy-bare-id": folderA.id },
    });
    expect(resolveSessionFolderId(readSessionGroupingState(), "legacy-bare-id", "work")).toBe(
      folderA.id,
    );
    expect(sessionFolderKey("abc", "work")).toBe("work::abc");

    unassignSessionFromFolder("shared-id", "default");
    expect(getSessionFolderId("shared-id", "default")).toBeNull();
    expect(getSessionFolderId("shared-id", "dev")).toBe(folderB.id);
  });

  it("performs one-time idempotent lossless migration from legacy workspaceProjects while ignoring implicit empty shell projects", () => {
    window.localStorage.setItem(
      WORKBENCH_SESSION_ORDER_STORAGE_KEY,
      JSON.stringify({
        recent: ["s-rec-2", "s-rec-1"],
        "project:prj-active": ["s-a2", "s-a1"],
      }),
    );

    __resetUiStoreForTests({
      "hermes-cn-ui.workspaceProjects": [
        {
          id: "prj-active",
          path: "/repo/hermes",
          name: "hermes",
          folders: ["/repo/hermes"],
          createdAt: 100,
          updatedAt: 200,
        },
        {
          id: "prj-pinned",
          path: "/repo/pinned-empty",
          name: "pinned-empty",
          folders: ["/repo/pinned-empty"],
          createdAt: 110,
          updatedAt: 210,
        },
        {
          id: "prj-named",
          path: "/repo/raw-dir",
          name: "手动命名项目",
          folders: ["/repo/raw-dir"],
          createdAt: 120,
          updatedAt: 220,
        },
        {
          // Implicit auto-generated empty shell directory project: no sessions, not pinned, leaf-name-equal.
          id: "prj-junk-shell",
          path: "/tmp/workspace",
          name: "workspace",
          folders: ["/tmp/workspace"],
          createdAt: 130,
          updatedAt: 230,
        },
      ],
      "hermes-cn-ui.pinnedWorkspaceProjects": ["prj-pinned"],
      "hermes-cn-ui.sessionWorkspaces": {
        "s-a1": "/repo/hermes",
        "s-a2": "/repo/hermes",
      },
      "hermes-cn-ui.pinnedSessionIds": ["s-pin-1"],
    });

    const migrated = readSessionGroupingState();
    expect(migrated.migratedFromWorkspaceProjectsAt).toBeTypeOf("number");

    // Only the 3 valuable projects become virtual folders; implicit empty "workspace" shell is skipped.
    const names = migrated.folders.map((folder) => folder.name);
    expect(names).toEqual(["hermes", "pinned-empty", "手动命名项目"]);
    expect(names).not.toContain("workspace");

    // Junk shell path is still preserved in bookmarkedWorkspaces for Composer convenience.
    expect(migrated.bookmarkedWorkspaces).toEqual(
      expect.arrayContaining([
        "/repo/hermes",
        "/repo/pinned-empty",
        "/repo/raw-dir",
        "/tmp/workspace",
      ]),
    );

    // Session assignments & per-folder order are snapshotted.
    const hermesFolder = migrated.folders.find((f) => f.name === "hermes")!;
    const pinnedFolder = migrated.folders.find((f) => f.name === "pinned-empty")!;
    expect(hermesFolder.defaultCwd).toBe("/repo/hermes");
    expect(resolveSessionFolderId(migrated, "s-a1", "default")).toBe(hermesFolder.id);
    expect(resolveSessionFolderId(migrated, "s-a2", "default")).toBe(hermesFolder.id);
    expect(migrated.groupSessionOrder[folderGroupOrderKey(hermesFolder.id)]).toEqual([
      "s-a2",
      "s-a1",
    ]);
    expect(migrated.groupSessionOrder.recent).toEqual(["s-rec-2", "s-rec-1"]);

    // Pinned sessions first, then previously pinned projects, then remaining migrated folders.
    expect(migrated.pinnedTopOrder.slice(0, 2)).toEqual([
      pinTopItemId("s-pin-1"),
      folderTopItemId(pinnedFolder.id),
    ]);

    // Legacy keys are kept intact (read-only) for safe rollback.
    expect(readUiValue<unknown[]>("hermes-cn-ui.workspaceProjects", [])).toHaveLength(4);

    // Idempotent: deleting a migrated folder does NOT re-trigger migration on subsequent reads.
    deleteSessionFolder(hermesFolder.id);
    const afterDelete = readSessionGroupingState();
    expect(afterDelete.folders.map((f) => f.name)).toEqual(["pinned-empty", "手动命名项目"]);
  });

  it("removes folder assignment on archive and returns previousFolderId for undo restoration", () => {
    const folder = createSessionFolder({ name: "本周重点", color: "amber" })!;
    assignSessionToFolder("sess-arc", folder.id, "default");
    saveFolderGroupSessionOrder(folderGroupOrderKey(folder.id), ["sess-arc", "sess-keep"]);
    savePinnedTopOrder([pinTopItemId("sess-arc"), folderTopItemId(folder.id)]);

    const { previousFolderId } = removeSessionFromGrouping("sess-arc", "default");
    expect(previousFolderId).toBe(folder.id);
    expect(getSessionFolderId("sess-arc", "default")).toBeNull();
    expect(readSessionGroupingState().groupSessionOrder[folderGroupOrderKey(folder.id)]).toEqual([
      "sess-keep",
    ]);

    // Restoring on undo puts the session right back in its original folder.
    assignSessionToFolder("sess-arc", previousFolderId!, "default");
    expect(getSessionFolderId("sess-arc", "default")).toBe(folder.id);
  });

  it("prunes deleted sessions, toggles collapse, manages bookmarks, and builds folder new-chat routes", () => {
    const folder = createSessionFolder({
      name: "Hermes-Desktop",
      color: "blue",
      defaultCwd: "/Users/demo/Hermes",
    })!;
    expect(folderNewChatRoute(folder)).toBe(
      `/?folder=${encodeURIComponent(folder.id)}&workspace=${encodeURIComponent("/Users/demo/Hermes")}`,
    );

    toggleFolderCollapsed(folder.id);
    expect(readSessionGroupingState().collapsedFolderIds).toEqual([folder.id]);
    expandSessionFolder(folder.id);
    expect(readSessionGroupingState().collapsedFolderIds).toEqual([]);

    assignSessionToFolder("s-del", folder.id, "work");
    saveFolderGroupSessionOrder("recent", ["s-del", "s-live"]);
    pruneDeletedSessionsFromFolders(["s-del"]);
    expect(getSessionFolderId("s-del", "work")).toBeNull();
    expect(readSessionGroupingState().groupSessionOrder.recent).toEqual(["s-live"]);

    resetFolderGroupSessionOrder("recent");
    expect(readSessionGroupingState().groupSessionOrder.recent).toBeUndefined();

    addBookmarkedWorkspace("/Users/demo/alpha/");
    expect(readBookmarkedWorkspaces()).toContain("/Users/demo/alpha");
    toggleBookmarkedWorkspace("/Users/demo/alpha");
    expect(readBookmarkedWorkspaces()).not.toContain("/Users/demo/alpha");
    toggleBookmarkedWorkspace("/Users/demo/beta");
    expect(readBookmarkedWorkspaces()).toContain("/Users/demo/beta");
    removeBookmarkedWorkspace("/Users/demo/beta");
    expect(readBookmarkedWorkspaces()).not.toContain("/Users/demo/beta");
  });
});
