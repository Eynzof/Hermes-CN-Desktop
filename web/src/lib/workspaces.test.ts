import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addWorkspaceProjectFolder,
  createWorkspaceProject,
  findWorkspaceProject,
  moveSessionWorkspaces,
  projectForWorkspace,
  readWorkspacePath,
  removeWorkspaceProjectFolder,
  renameWorkspaceProject,
  replaceWorkspaceProjectFolder,
  sessionIdsInWorkspace,
  setWorkspaceProjectPrimary,
  workspaceFolderOwner,
  workspaceProjectRoute,
  writeWorkspacePath,
  normalizeWorkspacePath,
  readPinnedWorkspaceProjectPaths,
  readRecentWorkspacePaths,
  mirrorSessionWorkspaceMapping,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  rememberAnnouncedWorkspace,
  rememberSessionWorkspace,
  rememberWorkspaceProject,
  removeWorkspaceProject,
  resolveSessionWorkspace,
  togglePinnedWorkspaceProject,
  unpinWorkspaceProjects,
  writePinnedWorkspaceProjectPaths,
  workspaceNameFromPath,
  workspaceNeedsAnnouncement,
  workspaceStorageScope,
  healedWorkspaceOrigin,
  isWorkspaceAncestor,
  isWorkspaceProjectPinned,
} from "./workspaces";
import { rememberSessionMapping } from "./session-map";
import { __resetUiStoreForTests, writeUiValue } from "./ui-store";

describe("workspace persistence helpers", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    vi.stubGlobal("window", {
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  it("announces a workspace once per session and again after a switch", () => {
    expect(workspaceNeedsAnnouncement(["sid-1"], "")).toBe(false);
    expect(workspaceNeedsAnnouncement(["sid-1", "20261205_013420_b7a8b4"], "/srv/v1")).toBe(true);

    rememberAnnouncedWorkspace(["sid-1", "20261205_013420_b7a8b4"], "/srv/v1/");
    expect(workspaceNeedsAnnouncement(["sid-1"], "/srv/v1")).toBe(false);
    // A resumed chat gets a new gateway id but keeps its persistent id.
    expect(workspaceNeedsAnnouncement(["sid-2", "20261205_013420_b7a8b4"], "/srv/v1")).toBe(false);
    expect(workspaceNeedsAnnouncement(["sid-3"], "/srv/v1")).toBe(true);

    expect(workspaceNeedsAnnouncement(["sid-1"], "/srv/v2")).toBe(true);
    rememberAnnouncedWorkspace(["sid-1"], "/srv/v2");
    expect(workspaceNeedsAnnouncement(["sid-1"], "/srv/v2")).toBe(false);
    expect(workspaceNeedsAnnouncement(["sid-1"], "/srv/v1")).toBe(true);
  });

  it("follows gateway-to-persistent session aliases when checking announcements", () => {
    rememberSessionMapping("gw-9", "20261205_000000_aaaaaa");
    rememberAnnouncedWorkspace(["20261205_000000_aaaaaa"], "/srv/v1");
    expect(workspaceNeedsAnnouncement(["gw-9"], "/srv/v1")).toBe(false);
  });

  it("normalizes paths and derives project names", () => {
    expect(normalizeWorkspacePath(" /Users/claw/Project/ ")).toBe("/Users/claw/Project");
    expect(workspaceNameFromPath("/Users/claw/Project")).toBe("Project");
  });


  it("ignores malformed persisted workspace values from older builds", () => {
    __resetUiStoreForTests({
      "hermes-cn-ui.workspaceProjects": [
        { path: ["/Users/claw/OldA", "/Users/claw/OldB"], name: { label: "old" } },
        { path: "/Users/claw/Project", name: 42, createdAt: "bad", updatedAt: null },
      ],
      "hermes-cn-ui.sessionWorkspaces": {
        "session-1": ["/Users/claw/OldA"],
        "session-2": "/Users/claw/Project",
      },
    });

    expect(normalizeWorkspacePath(["/Users/claw/OldA"])).toBe("");
    expect(readWorkspaceProjects()).toEqual([
      expect.objectContaining({
        path: "/Users/claw/Project",
        name: "Project",
      }),
    ]);
    expect(readSessionWorkspaceMap()).toEqual({
      "session-2": "/Users/claw/Project",
    });
  });

  it("resolveSessionWorkspace prefers the backend cwd over the client map", () => {
    __resetUiStoreForTests({
      "hermes-cn-ui.sessionWorkspaces": { "sess-1": "/Users/claw/from-map" },
    });

    // Backend cwd wins, and is normalized (trailing slash stripped).
    expect(resolveSessionWorkspace("/Users/claw/from-backend/", ["sess-1"])).toBe(
      "/Users/claw/from-backend",
    );
  });

  it("resolveSessionWorkspace falls back to the client map when backend cwd is blank", () => {
    __resetUiStoreForTests({
      "hermes-cn-ui.sessionWorkspaces": { "sess-1": "/Users/claw/from-map" },
    });

    expect(resolveSessionWorkspace(null, ["sess-1"])).toBe("/Users/claw/from-map");
    expect(resolveSessionWorkspace(undefined, ["sess-1"])).toBe("/Users/claw/from-map");
    expect(resolveSessionWorkspace("   ", ["sess-1"])).toBe("/Users/claw/from-map");
  });

  it("resolveSessionWorkspace checks each provided id in order and skips blanks", () => {
    __resetUiStoreForTests({
      "hermes-cn-ui.sessionWorkspaces": { "persistent-id": "/Users/claw/proj" },
    });

    expect(
      resolveSessionWorkspace(null, [null, "  ", "gateway-id", "persistent-id"]),
    ).toBe("/Users/claw/proj");
  });

  it("resolveSessionWorkspace returns empty string when no workspace is known", () => {
    __resetUiStoreForTests();

    expect(resolveSessionWorkspace(null, ["unknown", null])).toBe("");
    expect(resolveSessionWorkspace("", [])).toBe("");
  });

  it("stores workspace projects without duplicating equivalent paths", () => {
    rememberWorkspaceProject("/Users/claw/Project/");
    rememberWorkspaceProject("/Users/claw/Project", "Renamed");

    expect(readWorkspaceProjects()).toEqual([
      expect.objectContaining({
        path: "/Users/claw/Project",
        name: "Renamed",
      }),
    ]);
  });

  it("stores pinned workspace projects without duplicating equivalent paths", () => {
    writePinnedWorkspaceProjectPaths([
      "",
      "/Users/claw/Project/",
      "/Users/claw/Project",
      "/Users/claw/Other",
    ]);

    expect(Array.from(readPinnedWorkspaceProjectPaths())).toEqual([
      "/Users/claw/Project",
      "/Users/claw/Other",
    ]);
  });

  it("toggles and unpins workspace projects", () => {
    expect(Array.from(togglePinnedWorkspaceProject(" /Users/claw/Project/ "))).toEqual([
      "/Users/claw/Project",
    ]);
    expect(Array.from(togglePinnedWorkspaceProject("/Users/claw/Project"))).toEqual([]);

    writePinnedWorkspaceProjectPaths([
      "/Users/claw/Project",
      "/Users/claw/Other",
      "/Users/claw/Third",
    ]);

    expect(Array.from(unpinWorkspaceProjects(["/Users/claw/Other/"]))).toEqual([
      "/Users/claw/Project",
      "/Users/claw/Third",
    ]);
  });

  it("links sessions to workspaces and records recent paths without implicitly creating a project", () => {
    rememberSessionWorkspace("session-1", "/Users/claw/Project");

    expect(readSessionWorkspaceMap()).toEqual({
      "session-1": "/Users/claw/Project",
    });
    expect(readWorkspaceProjects()).toEqual([]);
    expect(readRecentWorkspacePaths()).toEqual(["/Users/claw/Project"]);
  });

  it("resolves workspace links across gateway and persistent session ids", () => {
    rememberSessionMapping("gw-1", "20260426_000000_abcd");
    rememberSessionWorkspace("gw-1", "/Users/claw/Project");

    expect(readSessionWorkspaceMap()).toEqual({
      "gw-1": "/Users/claw/Project",
      "20260426_000000_abcd": "/Users/claw/Project",
    });
  });

  it("keeps historical workspace links after session id mappings become stale", () => {
    writeUiValue("hermes:gateway-session-map", {
      "gw-old": {
        persistentId: "20260426_000000_abcd",
        ts: Date.now() - 25 * 60 * 60 * 1000,
      },
    });
    rememberSessionWorkspace("gw-old", "/Users/claw/Project");

    expect(readSessionWorkspaceMap()).toEqual({
      "gw-old": "/Users/claw/Project",
      "20260426_000000_abcd": "/Users/claw/Project",
    });
  });

  it("mirrors an existing gateway workspace when the persistent id becomes known", () => {
    rememberSessionWorkspace("gw-1", "/Users/claw/Project");
    mirrorSessionWorkspaceMapping("gw-1", "20260426_000000_abcd");

    expect(readSessionWorkspaceMap()).toEqual({
      "gw-1": "/Users/claw/Project",
      "20260426_000000_abcd": "/Users/claw/Project",
    });
  });

  it("removes a workspace project and unlinks its sessions", () => {
    rememberWorkspaceProject("/Users/claw/Project");
    rememberWorkspaceProject("/Users/claw/Other");
    rememberSessionWorkspace("session-1", "/Users/claw/Project");
    rememberSessionWorkspace("session-2", "/Users/claw/Other");
    writePinnedWorkspaceProjectPaths(["/Users/claw/Project", "/Users/claw/Other"]);

    removeWorkspaceProject("/Users/claw/Project/");

    expect(readWorkspaceProjects()).toEqual([
      expect.objectContaining({ path: "/Users/claw/Other" }),
    ]);
    expect(readSessionWorkspaceMap()).toEqual({
      "session-2": "/Users/claw/Other",
    });
    expect(Array.from(readPinnedWorkspaceProjectPaths())).toEqual(["/Users/claw/Other"]);
  });

  it("isolates remote project and workspace records by target address", () => {
    (window as any).__HERMES_RUNTIME__ = {
      connectionMode: "remote",
      dashboardApiBaseUrl: "https://one.example/hermes",
    };
    expect(workspaceStorageScope()).toContain("one.example");
    rememberWorkspaceProject("/srv/one");
    expect(readWorkspaceProjects()).toHaveLength(1);

    (window as any).__HERMES_RUNTIME__.dashboardApiBaseUrl = "https://two.example/hermes";
    expect(readWorkspaceProjects()).toEqual([]);
    rememberWorkspaceProject("/srv/two");
    expect(readWorkspaceProjects()[0]?.path).toBe("/srv/two");

    (window as any).__HERMES_RUNTIME__.dashboardApiBaseUrl = "https://one.example/hermes";
    expect(readWorkspaceProjects()[0]?.path).toBe("/srv/one");
  });

  describe("项目文件夹（多文件夹、可改）", () => {
    it("老数据的 id 就是原路径，置顶和老链接不用迁移", () => {
      __resetUiStoreForTests({
        "hermes-cn-ui.workspaceProjects": [{ path: "/Users/claw/Old", name: "Old", createdAt: 1, updatedAt: 2 }],
        "hermes-cn-ui.pinnedWorkspaceProjects": ["/Users/claw/Old/"],
      });
      const [project] = readWorkspaceProjects();
      expect(project).toMatchObject({ id: "/Users/claw/Old", path: "/Users/claw/Old", folders: ["/Users/claw/Old"] });
      // 老版本按路径记的置顶，新版本按 id 读出来还是置顶。
      expect(isWorkspaceProjectPinned(project.id)).toBe(true);
      renameWorkspaceProject(project.id, "改过名");
      expect(Array.from(readPinnedWorkspaceProjectPaths())).toEqual([project.id]);
      expect(findWorkspaceProject(readWorkspaceProjects(), "/Users/claw/Old/")?.id).toBe("/Users/claw/Old");
      expect(workspaceProjectRoute(project)).toBe(`/projects/${encodeURIComponent("/Users/claw/Old")}`);
    });

    it("可以先建没有文件夹的项目，之后补一个（第一个就是主文件夹）", () => {
      const created = createWorkspaceProject("官网改版");
      expect(created).toMatchObject({ name: "官网改版", path: "", folders: [] });
      expect(created.id).toMatch(/^prj_/);
      expect(readWorkspaceProjects()).toHaveLength(1);

      const withFolder = addWorkspaceProjectFolder(created.id, "/srv/site/");
      expect(withFolder).toMatchObject({ path: "/srv/site", folders: ["/srv/site"] });
      expect(findWorkspaceProject(readWorkspaceProjects(), created.id)?.name).toBe("官网改版");
    });

    it("追加、设主、移除文件夹；移除主文件夹时剩下的第一个接替", () => {
      const { id } = createWorkspaceProject("多目录", ["/srv/a"]);
      addWorkspaceProjectFolder(id, "/srv/b");
      addWorkspaceProjectFolder(id, "/srv/c", { primary: true });
      expect(findWorkspaceProject(readWorkspaceProjects(), id)).toMatchObject({
        path: "/srv/c",
        folders: ["/srv/a", "/srv/b", "/srv/c"],
      });
      setWorkspaceProjectPrimary(id, "/srv/b");
      expect(findWorkspaceProject(readWorkspaceProjects(), id)?.path).toBe("/srv/b");
      setWorkspaceProjectPrimary(id, "/srv/not-in-project");
      expect(findWorkspaceProject(readWorkspaceProjects(), id)?.path).toBe("/srv/b");

      removeWorkspaceProjectFolder(id, "/srv/b");
      expect(findWorkspaceProject(readWorkspaceProjects(), id)).toMatchObject({ path: "/srv/a", folders: ["/srv/a", "/srv/c"] });
      removeWorkspaceProjectFolder(id, "/srv/a");
      removeWorkspaceProjectFolder(id, "/srv/c");
      expect(findWorkspaceProject(readWorkspaceProjects(), id)).toMatchObject({ path: "", folders: [] });
    });

    it("改名只改名字", () => {
      const project = rememberWorkspaceProject("/srv/app")!;
      renameWorkspaceProject(project.id, "  新名字 ");
      expect(findWorkspaceProject(readWorkspaceProjects(), project.id)).toMatchObject({ name: "新名字", path: "/srv/app" });
      expect(renameWorkspaceProject(project.id, "  ")).toBeNull();
    });

    it("文件夹挪了位置：换成新路径，主文件夹身份、顺序、新对话默认目录都跟着变", () => {
      const { id } = createWorkspaceProject("挪过", ["/old/a", "/old/b"]);
      setWorkspaceProjectPrimary(id, "/old/b");
      writeWorkspacePath("/old/b");
      replaceWorkspaceProjectFolder(id, "/old/b", "/new/b");
      expect(findWorkspaceProject(readWorkspaceProjects(), id)).toMatchObject({
        path: "/new/b",
        folders: ["/old/a", "/new/b"],
      });
      expect(readWorkspacePath()).toBe("/new/b");
      expect(projectForWorkspace(readWorkspaceProjects(), "/new/b")?.id).toBe(id);
      expect(projectForWorkspace(readWorkspaceProjects(), "/old/b")).toBeNull();
    });

    it("一个文件夹只归一个项目：拿走自动建的项目的唯一文件夹会去掉那个项目，起过名的留着", () => {
      const auto = rememberWorkspaceProject("/srv/shared")!;
      const named = createWorkspaceProject("我的项目", ["/srv/named"]);
      writePinnedWorkspaceProjectPaths([auto.id, named.id]);
      const target = createWorkspaceProject("目标");
      expect(workspaceFolderOwner("/srv/shared", target.id)?.id).toBe(auto.id);

      addWorkspaceProjectFolder(target.id, "/srv/shared");
      addWorkspaceProjectFolder(target.id, "/srv/named");
      const projects = readWorkspaceProjects();
      expect(projectForWorkspace(projects, "/srv/shared")?.id).toBe(target.id);
      expect(projects.some((project) => project.id === auto.id)).toBe(false);
      expect(findWorkspaceProject(projects, named.id)).toMatchObject({ name: "我的项目", folders: [] });
      expect(Array.from(readPinnedWorkspaceProjectPaths())).toEqual([named.id]);
    });

    it("对话迁到新文件夹：别名一起改，项目里能按新路径找到", () => {
      rememberWorkspaceProject("/old/proj");
      rememberSessionMapping("gw-7", "20261220_000000_abcdef");
      rememberSessionWorkspace("gw-7", "/old/proj");
      expect(sessionIdsInWorkspace("/old/proj").sort()).toEqual(["20261220_000000_abcdef", "gw-7"]);

      const project = projectForWorkspace(readWorkspaceProjects(), "/old/proj")!;
      replaceWorkspaceProjectFolder(project.id, "/old/proj", "/new/proj");
      moveSessionWorkspaces(["20261220_000000_abcdef"], "/new/proj");
      expect(readSessionWorkspaceMap()).toMatchObject({
        "gw-7": "/new/proj",
        "20261220_000000_abcdef": "/new/proj",
      });
      expect(sessionIdsInWorkspace("/old/proj")).toEqual([]);
      expect(readWorkspaceProjects()).toHaveLength(1);
    });

    it("路径写法统一：Windows 反斜杠、盘符大小写、重复分隔符、根目录", () => {
      expect(normalizeWorkspacePath("c:/Code//App/")).toBe("C:\\Code\\App");
      expect(normalizeWorkspacePath("C:\\Code\\App\\")).toBe("C:\\Code\\App");
      expect(normalizeWorkspacePath("d:")).toBe("D:\\");
      expect(normalizeWorkspacePath("D:\\")).toBe("D:\\");
      expect(normalizeWorkspacePath("\\\\nas\\share\\proj\\")).toBe("\\\\nas\\share\\proj");
      expect(normalizeWorkspacePath("/srv//app///")).toBe("/srv/app");
      expect(normalizeWorkspacePath("/")).toBe("/");
      expect(normalizeWorkspacePath("~/code/")).toBe("~/code");

      // 内核回来的写法和项目里的不同，也认成同一个文件夹，不会多出一个项目。
      const { id } = createWorkspaceProject("Win", ["C:\\Code\\App"]);
      expect(projectForWorkspace(readWorkspaceProjects(), "c:/Code/App/")?.id).toBe(id);
      rememberWorkspaceProject("c:/Code/App", undefined, { implicit: true });
      expect(readWorkspaceProjects()).toHaveLength(1);
    });

    it("上级目录判断：只认真正的上级，不认同名前缀", () => {
      expect(isWorkspaceAncestor("/srv", "/srv/app")).toBe(true);
      expect(isWorkspaceAncestor("/", "/srv/app")).toBe(true);
      expect(isWorkspaceAncestor("/srv/app", "/srv/app")).toBe(false);
      expect(isWorkspaceAncestor("/srv/ap", "/srv/app")).toBe(false);
      expect(isWorkspaceAncestor("C:\\", "c:/code")).toBe(true);
      expect(isWorkspaceAncestor("C:\\Code", "C:\\CodeX")).toBe(false);

      // 内核把丢了的目录“修”成上级目录时才认作漂移；换到无关目录（比如 git 主仓库）就信内核。
      expect(healedWorkspaceOrigin("/srv/app/sub", "/srv/app")).toBe("/srv/app/sub");
      expect(healedWorkspaceOrigin("/wt/feature", "/repos/main")).toBe("");
      expect(healedWorkspaceOrigin("/srv/app", "/srv/app")).toBe("");
      expect(healedWorkspaceOrigin("", "/srv")).toBe("");
    });

    it("从项目里移除的文件夹：打开旧对话不会自动建回项目，亲手选才会", () => {
      const { id } = createWorkspaceProject("多目录", ["/srv/keep", "/srv/drop"]);
      removeWorkspaceProjectFolder(id, "/srv/drop");
      expect(rememberWorkspaceProject("/srv/drop", undefined, { implicit: true })).toBeNull();
      rememberSessionWorkspace("s-old", "/srv/drop");
      expect(readSessionWorkspaceMap()).toMatchObject({ "s-old": "/srv/drop" });
      expect(projectForWorkspace(readWorkspaceProjects(), "/srv/drop")).toBeNull();

      const picked = rememberWorkspaceProject("/srv/drop");
      expect(picked?.folders).toEqual(["/srv/drop"]);
      // 重新挂上后，顺带记录也照常归到这个项目。
      expect(rememberWorkspaceProject("/srv/drop", undefined, { implicit: true })?.id).toBe(picked?.id);

      const gone = createWorkspaceProject("要删", ["/srv/gone"]);
      removeWorkspaceProject(gone.id);
      rememberSessionWorkspace("s-gone", "/srv/gone");
      expect(projectForWorkspace(readWorkspaceProjects(), "/srv/gone")).toBeNull();
      addWorkspaceProjectFolder(id, "/srv/gone");
      expect(projectForWorkspace(readWorkspaceProjects(), "/srv/gone")?.id).toBe(id);
    });

    it("删除项目按 id，所有文件夹下的对话一起解除归属", () => {
      const { id } = createWorkspaceProject("要删", ["/srv/x", "/srv/y"]);
      rememberSessionWorkspace("s-x", "/srv/x");
      rememberSessionWorkspace("s-y", "/srv/y");
      rememberSessionWorkspace("s-z", "/srv/z");
      writePinnedWorkspaceProjectPaths([id]);
      removeWorkspaceProject(id);
      expect(readSessionWorkspaceMap()).toEqual({ "s-z": "/srv/z" });
      expect(Array.from(readPinnedWorkspaceProjectPaths())).toEqual([]);
    });
  });
});
