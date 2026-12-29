// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import {
  assignSessionToFolder,
  createSessionFolder,
  getSessionFolderId,
  readSessionGroupingState,
} from "@/lib/session-folders";
import {
  applySessionOrganizePlan,
  readUncategorizedCollapsed,
  undoSessionOrganizePlan,
  writeUncategorizedCollapsed,
} from "@/lib/session-folders-organize";
import {
  buildLocalHeuristicOrganizePlan,
  computeEffectiveOrganizeSelection,
  formatOrganizeErrorMessage,
  requestSessionOrganizePlan,
} from "@/lib/session-organize";
import { __resetUiStoreForTests } from "@/lib/ui-store";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
}));

function makeSession(
  id: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    id,
    title,
    model: "gemini-4-neon",
    started_at: 1_700_000_000,
    ended_at: 1_700_000_100,
    last_active: 1_700_000_100,
    message_count: 4,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    profile: "default",
    ...overrides,
  };
}

describe("session-organize & session-folders-organize", () => {
  afterEach(() => {
    __resetUiStoreForTests();
    transportMocks.fetchJSON.mockReset();
  });

  it("持久化未归类分组的折叠状态", () => {
    expect(readUncategorizedCollapsed()).toBe(false);
    expect(writeUncategorizedCollapsed(true)).toBe(true);
    expect(readUncategorizedCollapsed()).toBe(true);
    expect(writeUncategorizedCollapsed(false)).toBe(false);
    expect(readUncategorizedCollapsed()).toBe(false);
  });

  it("应用整理与撤销严格遵循 Monoid 语义：仅恢复未更改的归类，保留新建文件夹与后续手动移动", () => {
    const existing = createSessionFolder({ name: "已有项目" })!;
    const manualFolder = createSessionFolder({ name: "手动移动目标" })!;

    const applied = applySessionOrganizePlan({
      newFolders: [{ name: "模型评测" }, { name: "已有项目" }],
      moves: [
        { sessionId: "s1", profile: "default", folderId: existing.id },
        { sessionId: "s2", profile: "default", newFolderName: "模型评测" },
        { sessionId: "s3", profile: "default", newFolderName: "模型评测" },
      ],
    });

    // Duplicate existing name did not create a second folder
    expect(applied.createdFolders).toHaveLength(1);
    expect(applied.createdFolders[0].name).toBe("模型评测");
    expect(applied.appliedCount).toBe(3);

    const newFolderId = applied.createdFolders[0].id;
    expect(getSessionFolderId("s1", "default")).toBe(existing.id);
    expect(getSessionFolderId("s2", "default")).toBe(newFolderId);
    expect(getSessionFolderId("s3", "default")).toBe(newFolderId);

    // User manually moves s2 elsewhere before hitting Undo
    assignSessionToFolder("s2", manualFolder.id, "default");

    const restored = undoSessionOrganizePlan(applied.undoEntries);
    expect(restored).toBe(2);
    // s1 & s3 restored to uncategorized; s2 preserved in manualFolder; new folder kept!
    expect(getSessionFolderId("s1", "default")).toBeNull();
    expect(getSessionFolderId("s3", "default")).toBeNull();
    expect(getSessionFolderId("s2", "default")).toBe(manualFolder.id);
    expect(readSessionGroupingState().folders.some((f) => f.id === newFolderId)).toBe(true);
  });

  it("requestSessionOrganizePlan 清洗幻觉 ID 并对老内核 404 自动降级到本地启发式", async () => {
    const fExisting = createSessionFolder({
      name: "桌面端架构",
      defaultCwd: "/work/Hermes-CN-Desktop",
    })!;
    const sessions = [
      makeSession("s1", "重构桌面端侧边栏", { cwd: "/work/Hermes-CN-Desktop" }),
      makeSession("s2", "Codex 6.3 降质核验", { cwd: "/work/evals" }),
      makeSession("s3", "Codex 6.3 延迟测试", { cwd: "/work/evals" }),
    ];

    transportMocks.fetchJSON.mockResolvedValueOnce({
      new_folders: [
        { name: "模型评测", description: "评测与核验" },
        { name: "空分组", description: "无会话引用" },
      ],
      moves: [
        { session_id: "s1", folder_id: fExisting.id, new_folder_name: null },
        { session_id: "s2", folder_id: null, new_folder_name: "模型评测" },
        { session_id: "s-hallucinated", folder_id: fExisting.id, new_folder_name: null },
      ],
      model: "gemini-flash",
    });

    const aiPlan = await requestSessionOrganizePlan({
      folders: [fExisting],
      sessions,
      ownerOf: () => "default",
    });

    expect(aiPlan.source).toBe("ai");
    expect(aiPlan.newFolders).toHaveLength(1);
    expect(aiPlan.newFolders[0].name).toBe("模型评测");
    expect(aiPlan.moves.map((m) => m.sessionId)).toEqual(["s1", "s2"]);

    // Old Core 404 -> local heuristic fallback
    transportMocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    const fallbackPlan = await requestSessionOrganizePlan({
      folders: [fExisting],
      sessions,
      ownerOf: () => "default",
    });

    expect(fallbackPlan.source).toBe("local_fallback");
    expect(fallbackPlan.fallbackNotice).toContain("当前内核版本暂不支持");
    expect(fallbackPlan.moves.find((m) => m.sessionId === "s1")?.folderId).toBe(fExisting.id);
    expect(fallbackPlan.newFolders.some((f) => f.name === "evals")).toBe(true);
  });

  it("computeEffectiveOrganizeSelection 支持改名折叠到已有文件夹、移除分组与取消勾选", () => {
    const existing = createSessionFolder({ name: "已有架构" })!;
    const plan = buildLocalHeuristicOrganizePlan(
      [existing],
      [
        makeSession("s1", "Codex 配置排查"),
        makeSession("s2", "Codex 性能测试"),
        makeSession("s3", "已有架构改造"),
      ],
      () => "default",
    );

    const newKey = plan.newFolders[0].key;
    // Rename new folder to match existing folder -> merges into existing without creating a new folder
    const merged = computeEffectiveOrganizeSelection(plan, [existing], {
      renamedFolders: { [newKey]: "已有架构" },
      excludedFolderKeys: new Set(),
      uncheckedSessionIds: new Set(["s2"]),
    });
    expect(merged.newFolderCount).toBe(0);
    expect(merged.moveCount).toBe(2);
    expect(merged.moves.every((m) => m.folderId === existing.id)).toBe(true);

    // Exclude the new group completely
    const excluded = computeEffectiveOrganizeSelection(plan, [existing], {
      renamedFolders: {},
      excludedFolderKeys: new Set([newKey]),
      uncheckedSessionIds: new Set(),
    });
    expect(excluded.newFolderCount).toBe(0);
    expect(excluded.moves.map((m) => m.sessionId)).toEqual(["s3"]);
  });

  it("formatOrganizeErrorMessage 输出清晰的中文错误提示", () => {
    expect(formatOrganizeErrorMessage(new Error("HTTP 503: no provider"))).toContain("没有可用于整理");
    expect(formatOrganizeErrorMessage(new Error("HTTP 502: bad json"))).toContain("整理方案生成失败");
  });

  it("P0-6 一键整理按档案拆分独立请求，严禁把两档会话混发同一接口，并按复合键独立勾选同名 session_id", async () => {
    const fExisting = createSessionFolder({ name: "已有项目" })!;
    const sessions = [
      makeSession("dup-1", "Alpha 机密项目复盘", { profile: "alpha" }),
      makeSession("a-2", "Alpha 架构讨论", { profile: "alpha" }),
      makeSession("dup-1", "Beta 独立测试", { profile: "beta" }),
    ];

    const seenPayloads: Array<{ profile?: string; sessionIds: string[] }> = [];
    transportMocks.fetchJSON.mockImplementation(async (_path: string, init?: { body?: string }) => {
      const parsed = JSON.parse(init?.body ?? "{}") as {
        profile?: string;
        sessions?: Array<{ id: string }>;
      };
      seenPayloads.push({
        profile: parsed.profile,
        sessionIds: (parsed.sessions ?? []).map((item) => item.id),
      });
      if (parsed.profile === "alpha") {
        return {
          new_folders: [{ name: "Alpha 专项", description: "" }],
          moves: [
            { session_id: "dup-1", folder_id: null, new_folder_name: "Alpha 专项" },
            { session_id: "a-2", folder_id: fExisting.id, new_folder_name: null },
          ],
          model: "gemini-flash",
        };
      }
      return {
        new_folders: [{ name: "Beta 专项", description: "" }],
        moves: [{ session_id: "dup-1", folder_id: null, new_folder_name: "Beta 专项" }],
        model: "gemini-flash",
      };
    });

    const plan = await requestSessionOrganizePlan({
      folders: [fExisting],
      sessions,
      ownerOf: (sess) => sess.profile ?? "default",
      profile: "alpha",
    });

    // Two strictly isolated API calls — alpha never sees beta's sessions and vice versa
    expect(seenPayloads).toEqual([
      { profile: "alpha", sessionIds: ["dup-1", "a-2"] },
      { profile: "beta", sessionIds: ["dup-1"] },
    ]);
    expect(plan.moves).toHaveLength(3);
    const alphaDup = plan.moves.find((m) => m.sessionId === "dup-1" && m.profile === "alpha")!;
    const betaDup = plan.moves.find((m) => m.sessionId === "dup-1" && m.profile === "beta")!;
    expect(alphaDup).toBeTruthy();
    expect(betaDup).toBeTruthy();
    expect(alphaDup.sessionKey).not.toBe(betaDup.sessionKey);

    // Unchecking alpha/dup-1 via composite key keeps beta/dup-1 checked!
    const effective = computeEffectiveOrganizeSelection(plan, [fExisting], {
      renamedFolders: {},
      excludedFolderKeys: new Set(),
      uncheckedSessionIds: new Set([alphaDup.sessionKey]),
    });
    expect(effective.moves.map((m) => `${m.profile}:${m.sessionId}`)).toEqual([
      "alpha:a-2",
      "beta:dup-1",
    ]);
  });
});
