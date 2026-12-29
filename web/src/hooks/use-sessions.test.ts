import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MessagesResponse, SearchResult, SessionsResponse, SessionSummary } from "@hermes/protocol";
import { deleteJSON, fetchJSON } from "@/lib/transport";
import { getDefaultStore } from "jotai";
import {
  archiveSessionsInBatches,
  deleteSessionsInBatches,
  fetchSessionsList,
  fetchSessionMessages,
  mergeProfileSessionLists,
  withoutSearchResults,
  withoutSessions,
} from "./use-sessions";
import { scopedSessionKey } from "@/lib/session-key";
import {
  assignSessionToFolder,
  createSessionFolder,
  getSessionFolderId,
  pruneDeletedScopedSessionsFromFolders,
} from "@/lib/session-folders";
import { activeProfileAtom } from "@/stores/ui";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetSessionProfilesForTests, rememberSessionProfile, sessionProfileOf } from "@/lib/session-profile";

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  deleteJSON: vi.fn(),
  postJSON: vi.fn(),
}));

const mockFetchJSON = fetchJSON as unknown as ReturnType<typeof vi.fn>;
const mockDeleteJSON = deleteJSON as unknown as ReturnType<typeof vi.fn>;

function session(id: string): SessionSummary {
  return {
    id,
    model: "model",
    title: id,
    started_at: 1,
    ended_at: 2,
    message_count: 1,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

function sessionsResponse(ids: string[]): SessionsResponse {
  return {
    sessions: ids.map(session),
    total: ids.length,
    limit: 50,
    offset: 0,
  };
}

function sessionsPage(ids: string[], total: number, limit: number, offset: number): SessionsResponse {
  return {
    sessions: ids.map(session),
    total,
    limit,
    offset,
  };
}

function searchResult(id: string): SearchResult {
  return {
    session_id: id,
    snippet: id,
  };
}

describe("session cache delete helpers", () => {
  it("removes several sessions and updates total", () => {
    const result = withoutSessions(sessionsResponse(["s1", "s2", "s3"]), ["s1", "s3"]);

    expect(result?.sessions.map((item) => item.id)).toEqual(["s2"]);
    expect(result?.total).toBe(1);
  });

  it("removes matching search results", () => {
    const result = withoutSearchResults(
      { results: ["s1", "s2", "s3"].map(searchResult) },
      ["s2", "missing"],
    );

    expect(result?.results.map((item) => item.session_id)).toEqual(["s1", "s3"]);
  });
});

describe("deleteSessionsInBatches", () => {
  it("deduplicates ids and reports successful deletes", async () => {
    const deleteOne = vi.fn().mockResolvedValue(undefined);

    const result = await deleteSessionsInBatches(["s1", "s2", "s1", " "], deleteOne, 2);

    expect(deleteOne).toHaveBeenCalledTimes(2);
    expect(result.requestedIds).toEqual(["s1", "s2"]);
    expect(result.succeededIds).toEqual(["s1", "s2"]);
    expect(result.failed).toEqual([]);
    expect(result.successCount).toBe(2);
    expect(result.failureCount).toBe(0);
  });

  it("连档案一起删：每个对话按自己的档案发请求", async () => {
    const deleteOne = vi.fn().mockResolvedValue(undefined);

    await deleteSessionsInBatches([{ id: "s1", profile: "default" }, { id: "s2", profile: "restored-a" }, "s3"], deleteOne, 1);

    expect(deleteOne.mock.calls).toEqual([["s1", "default"], ["s2", "restored-a"], ["s3", undefined]]);
  });

  it("keeps partial failures visible to callers", async () => {
    const deleteOne = vi.fn(async (id: string) => {
      if (id === "s2") throw new Error("boom");
    });

    const result = await deleteSessionsInBatches(["s1", "s2", "s3"], deleteOne, 3);

    expect(result.succeededIds).toEqual(["s1", "s3"]);
    expect(result.failed).toEqual([{ id: "s2", error: "boom" }]);
    expect(result.successCount).toBe(2);
    expect(result.failureCount).toBe(1);
  });
});

describe("deleteSessionsInBatches 默认按 v1.0 内核协议删除（F-01）", () => {
  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockDeleteJSON.mockReset();
  });

  it("每个对话先读 mutation-snapshot，再带凭据发 DELETE；被拒的写明原因", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.endsWith("/mutation-snapshot")) {
        return { session_id: "x", exists: true, runtime_revision: 3, runtime_generation: 1 };
      }
      throw new Error(`unexpected GET ${path}`);
    });
    mockDeleteJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/sessions/f01-busy?")) throw new Error('HTTP 409: {"detail":"session_busy"}');
      return { ok: true, deleted_ids: [path] };
    });

    const result = await deleteSessionsInBatches(["f01-ok", "f01-busy"]);

    expect(result.succeededIds).toEqual(["f01-ok"]);
    expect(result.failed).toEqual([
      { id: "f01-busy", error: "这个对话正在运行或还有排队的消息，等它结束后再删除（HTTP 409 session_busy）" },
    ]);
    expect(mockFetchJSON.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/sessions/f01-busy/mutation-snapshot",
      "/api/sessions/f01-ok/mutation-snapshot",
    ]);
    for (const [path] of mockDeleteJSON.mock.calls) {
      expect(path).toMatch(/^\/api\/sessions\/f01-(ok|busy)\?request_id=[0-9a-f-]{36}&expected_revision=3&expected_generation=1$/);
    }
  });

  it("默认逐个删除，不并发（并发会撞内核的独占维护锁）", async () => {
    mockFetchJSON.mockResolvedValue({ session_id: "x", exists: true, runtime_revision: 1, runtime_generation: 0 });
    let inFlight = 0;
    let maxInFlight = 0;
    mockDeleteJSON.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { ok: true };
    });

    const result = await deleteSessionsInBatches(["f01-s1", "f01-s2", "f01-s3", "f01-s4"]);

    expect(result.successCount).toBe(4);
    expect(maxInFlight).toBe(1);
  });

  it("从不发不带凭据的裸 DELETE", async () => {
    mockFetchJSON.mockResolvedValue({ session_id: "x", exists: true, runtime_revision: 0, runtime_generation: 0 });
    mockDeleteJSON.mockResolvedValue({ ok: true });

    await deleteSessionsInBatches(["f01-a", "f01-b", "f01-c"]);

    expect(mockDeleteJSON).toHaveBeenCalledTimes(3);
    for (const [path] of mockDeleteJSON.mock.calls) {
      expect(path).toContain("request_id=");
      expect(path).toContain("expected_revision=0");
      expect(path).toContain("expected_generation=0");
    }
  });
});

describe("fetchSessionsList", () => {
  beforeEach(() => {
    mockFetchJSON.mockReset();
  });

  it("keeps requests within the Core page-size cap", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path === "/api/sessions?limit=100&offset=0&order=recent&include_archived=true") {
        return sessionsPage(Array.from({ length: 100 }, (_, i) => `s${i}`), 150, 100, 0);
      }
      if (path === "/api/sessions?limit=50&offset=100&order=recent&include_archived=true") {
        return sessionsPage(Array.from({ length: 50 }, (_, i) => `s${i + 100}`), 150, 50, 100);
      }
      throw new Error(`unexpected ${path}`);
    });

    const result = await fetchSessionsList(200, 0, { includeArchived: true });

    expect(result.sessions).toHaveLength(150);
    expect(result.sessions[0]?.id).toBe("s0");
    expect(result.sessions[149]?.id).toBe("s149");
    expect(result.total).toBe(150);
    expect(result.limit).toBe(200);
    expect(result.offset).toBe(0);
    expect(mockFetchJSON.mock.calls.map((call) => call[0])).toEqual([
      "/api/sessions?limit=100&offset=0&order=recent&include_archived=true",
      "/api/sessions?limit=50&offset=100&order=recent&include_archived=true",
    ]);
  });

  const ids = Array.from({ length: 123 }, (_, i) => `s${i}`);

  it.each(["created", "recent"])("does not skip rows when %s pages append pins", async (order) => {
    const ordered = order === "created" ? [...ids].reverse() : [ids[0], ...ids.slice(1).reverse()];
    const pins = [ordered[114], ordered[3], ordered[108]];
    mockFetchJSON.mockImplementation(async (path: string) => {
      const params = new URL(path, "http://localhost").searchParams;
      const offset = Number(params.get("offset"));
      const limit = Number(params.get("limit"));
      const page = ordered.slice(offset, offset + limit);
      return sessionsPage([...page, ...pins.filter((id) => !page.includes(id))], 123, limit, offset);
    });

    const result = await fetchSessionsList(200);
    const first = [...ordered.slice(0, 100), pins[0], pins[2]];
    expect(result.sessions.map((s) => s.id)).toEqual([...new Set([...first, ...ordered.slice(100)])]);
    expect(result.sessions).toHaveLength(123);
    expect(mockFetchJSON.mock.calls.map(([path]) => new URL(path, "http://localhost").searchParams.get("offset")))
      .toEqual(["0", "100"]);
  });

  it.each([0, 25])("continues after a locally filtered page with %i visible sessions", async (visible) => {
    mockFetchJSON
      .mockResolvedValueOnce({ ...sessionsPage(ids.slice(0, visible), 23 + visible, 100, 0), raw_count: 100, raw_total: 123 })
      .mockResolvedValueOnce(sessionsPage(ids.slice(100), 123, 23, 100));

    const result = await fetchSessionsList(200);
    expect(result.sessions.map((s) => s.id)).toEqual([...ids.slice(0, visible), ...ids.slice(100)]);
    expect(mockFetchJSON.mock.calls[1][0]).toBe("/api/sessions?limit=23&offset=100&order=recent");
  });

  it("follows an explicit forward offset even on a short page", async () => {
    mockFetchJSON
      .mockResolvedValueOnce({ ...sessionsPage(["a"], 24, 100, 0), next_offset: 17 })
      .mockResolvedValueOnce({ ...sessionsPage(["a", "b"], 24, 100, 17), has_more: false });

    const result = await fetchSessionsList(200);
    expect(result.sessions.map((s) => s.id)).toEqual(["a", "b"]);
    expect(mockFetchJSON.mock.calls[1][0]).toBe("/api/sessions?limit=100&offset=17&order=recent");
  });

  it.each([{ rows: [] }, { rows: ["s0"] }])("stops on an empty or repeated page", async ({ rows }) => {
    mockFetchJSON
      .mockResolvedValueOnce(sessionsPage(ids.slice(0, 100), 300, 100, 0))
      .mockResolvedValue({ ...sessionsPage(rows, 300, 100, 100), has_more: true });

    const result = await fetchSessionsList(300);
    expect(result.sessions).toHaveLength(100);
    expect(mockFetchJSON).toHaveBeenCalledTimes(2);
  });

  it("stops when the cursor fails to advance", async () => {
    mockFetchJSON.mockResolvedValue({ ...sessionsPage(["a"], 300, 100, 0), next_offset: 0 });
    expect((await fetchSessionsList(300)).sessions).toHaveLength(1);
    expect(mockFetchJSON).toHaveBeenCalledTimes(1);
  });

  it("preserves requested offset when aggregating multiple pages", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path === "/api/sessions?limit=100&offset=20&order=recent") {
        return sessionsPage(Array.from({ length: 100 }, (_, i) => `s${i + 20}`), 300, 100, 20);
      }
      if (path === "/api/sessions?limit=50&offset=120&order=recent") {
        return sessionsPage(Array.from({ length: 50 }, (_, i) => `s${i + 120}`), 300, 50, 120);
      }
      throw new Error(`unexpected ${path}`);
    });

    const result = await fetchSessionsList(150, 20);

    expect(result.sessions).toHaveLength(150);
    expect(result.sessions[0]?.id).toBe("s20");
    expect(result.sessions[149]?.id).toBe("s169");
    expect(result.total).toBe(300);
    expect(result.limit).toBe(150);
    expect(result.offset).toBe(20);
  });

  it("uses a single request when the requested limit fits the backend cap", async () => {
    mockFetchJSON.mockResolvedValue(sessionsPage(["s1", "s2"], 2, 50, 0));

    const result = await fetchSessionsList(50, 0);

    expect(result.sessions.map((item) => item.id)).toEqual(["s1", "s2"]);
    expect(mockFetchJSON.mock.calls.map((call) => call[0])).toEqual([
      "/api/sessions?limit=50&offset=0&order=recent",
    ]);
  });
});

describe("fetchSessionMessages 历史回退", () => {
  const primary = (id: string) => `/api/sessions/${id}/messages`;
  const sessionLog = (id: string) => `/__hermes_session_log/${encodeURIComponent(id)}`;

  function withMessages(id: string, count: number): MessagesResponse {
    return {
      session_id: id,
      messages: Array.from({ length: count }, () => ({})),
    } as unknown as MessagesResponse;
  }

  beforeEach(() => {
    mockFetchJSON.mockReset();
  });

  it("主端点 404 时回退到会话日志读取，历史不丢", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path === primary("s1")) throw new Error("HTTP 404: not found");
      if (path === sessionLog("s1")) return withMessages("s1", 2);
      throw new Error(`unexpected ${path}`);
    });

    const result = await fetchSessionMessages("s1");

    expect(result.messages).toHaveLength(2);
  });

  it("主端点 404 且会话日志也为空时抛出原始错误", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path === primary("s2")) throw new Error("HTTP 404: not found");
      if (path === sessionLog("s2")) return withMessages("s2", 0);
      throw new Error(`unexpected ${path}`);
    });

    await expect(fetchSessionMessages("s2")).rejects.toThrow("HTTP 404");
  });

  it("abort 错误直接抛出，不触发回退", async () => {
    const abort = new DOMException("aborted", "AbortError");
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path === primary("s3")) throw abort;
      throw new Error(`unexpected fallback ${path}`);
    });

    await expect(fetchSessionMessages("s3")).rejects.toBe(abort);
    expect(mockFetchJSON).toHaveBeenCalledTimes(1);
  });

  it("主端点成功但为空时仍回退（保持既有行为）", async () => {
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path === primary("s4")) return withMessages("s4", 0);
      if (path === sessionLog("s4")) return withMessages("s4", 3);
      throw new Error(`unexpected ${path}`);
    });

    const result = await fetchSessionMessages("s4");

    expect(result.messages).toHaveLength(3);
  });
});

describe("新内核全新安装时的会话列表", () => {
  beforeEach(() => mockFetchJSON.mockReset());

  it("503 Session store is not initialized 按空列表处理", async () => {
    mockFetchJSON.mockRejectedValueOnce(new Error(
      'HTTP 503: {"detail":"Session store is not initialized. Start this profile\'s gateway to initialize it."}',
    ));
    await expect(fetchSessionsList(50, 0)).resolves.toMatchObject({ sessions: [], total: 0 });
  });

  it("其它 503（存储忙、库损坏）照旧报错", async () => {
    mockFetchJSON.mockRejectedValueOnce(new Error('HTTP 503: {"detail":"Session store is busy (disk I/O or lock). Retry; the list was not cleared."}'));
    await expect(fetchSessionsList(50, 0)).rejects.toThrow("busy");
  });
});

describe("多档案的对话", () => {
  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockDeleteJSON.mockReset();
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("列别的档案的对话时带上 profile，并记下每一行属于哪个档案", async () => {
    mockFetchJSON.mockResolvedValue({
      ...sessionsPage(["w1", "w2"], 2, 50, 0),
      sessions: [session("w1"), { ...session("w2"), profile: "work" }],
    });

    const result = await fetchSessionsList(50, 0, { profile: "work" });

    expect(mockFetchJSON.mock.calls[0][0]).toBe("/api/sessions?limit=50&offset=0&order=recent&profile=work");
    expect(result.sessions.map((row) => row.profile)).toEqual(["work", "work"]);
    expect(sessionProfileOf("w1")).toBe("work");
    expect(sessionProfileOf("w2")).toBe("work");
  });

  it("当前档案的列表请求和以前一样，不带 profile", async () => {
    mockFetchJSON.mockResolvedValue(sessionsPage(["d1"], 1, 50, 0));

    const result = await fetchSessionsList(50, 0, { profile: "default" });

    expect(mockFetchJSON.mock.calls[0][0]).toBe("/api/sessions?limit=50&offset=0&order=recent");
    expect(result.sessions[0]?.profile).toBe("default");
  });

  it("别的档案的对话按它的档案读消息，不去读当前档案的本地日志", async () => {
    rememberSessionProfile("w1", "work");
    mockFetchJSON.mockRejectedValue(new Error("HTTP 404: not found"));

    await expect(fetchSessionMessages("w1")).rejects.toThrow("404");
    expect(mockFetchJSON.mock.calls.map((call) => call[0])).toEqual(["/api/sessions/w1/messages?profile=work"]);
  });

  it("删除别的档案的对话：快照和 DELETE 都带上 profile", async () => {
    rememberSessionProfile("w1", "work");
    mockFetchJSON.mockResolvedValue({
      session_id: "w1", exists: true, runtime_revision: 0, runtime_generation: 0, project_id: null,
    });
    mockDeleteJSON.mockResolvedValue({ ok: true, deleted_ids: ["w1"] });

    const result = await deleteSessionsInBatches(["w1"]);

    expect(result.succeededIds).toEqual(["w1"]);
    expect(mockFetchJSON.mock.calls[0][0]).toBe("/api/sessions/w1/mutation-snapshot?profile=work");
    const url = new URL(mockDeleteJSON.mock.calls[0][0], "http://x");
    expect(url.pathname).toBe("/api/sessions/w1");
    expect(url.searchParams.get("profile")).toBe("work");
  });

  it("几个档案的最近对话合成一个列表，按最近活动排序", () => {
    const own: SessionsResponse = {
      sessions: [{ ...session("d-new"), last_active: 30 }, { ...session("d-old"), last_active: 10 }],
      total: 5,
      limit: 50,
      offset: 0,
    };
    const work: SessionsResponse = {
      sessions: [{ ...session("w-mid"), last_active: 20, profile: "work" }, { ...session("d-old"), last_active: 10 }],
      total: 2,
      limit: 50,
      offset: 0,
    };

    const merged = mergeProfileSessionLists([own, work, undefined], 50);

    expect(merged?.sessions.map((row) => row.id)).toEqual(["d-new", "w-mid", "d-old"]);
    expect(merged?.total).toBe(7);
    // 别的档案还没读到：先只显示当前档案的，原样返回。
    expect(mergeProfileSessionLists([own, undefined], 50)).toBe(own);
    expect(mergeProfileSessionLists([undefined, work], 50)).toBeUndefined();
  });
});

describe("P0-6 同名 session_id 跨档案批量删除、批量归档/取消归档与分组清理隔离 (#588)", () => {
  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockDeleteJSON.mockReset();
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("deleteSessionsInBatches 保留不同档案下的同名 session_id，按档案分组路由且失败互不覆盖", async () => {
    const calls: Array<[string, string | undefined]> = [];
    const deleteOne = vi.fn(async (id: string, profile?: string) => {
      calls.push([id, profile]);
      if (profile === "beta" && id === "dup-1") {
        throw new Error('HTTP 409: {"detail":"session_busy"}');
      }
    });

    const result = await deleteSessionsInBatches(
      [
        { id: "dup-1", profile: "alpha" },
        { id: "dup-1", profile: "beta" },
        { id: "dup-1", profile: "alpha" }, // exact duplicate collapsed
        { id: "a-only", profile: "alpha" },
      ],
      deleteOne,
      1,
    );

    // Strictly grouped by profile: alpha's targets first, then beta's
    expect(calls).toEqual([
      ["dup-1", "alpha"],
      ["a-only", "alpha"],
      ["dup-1", "beta"],
    ]);
    expect(result.successCount).toBe(2);
    expect(result.failureCount).toBe(1);
    expect(result.succeededTargets).toMatchObject([
      { id: "dup-1", profile: "alpha", key: scopedSessionKey({ id: "dup-1", profile: "alpha" }) },
      { id: "a-only", profile: "alpha", key: scopedSessionKey({ id: "a-only", profile: "alpha" }) },
    ]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toMatchObject({
      id: "dup-1",
      profile: "beta",
      key: scopedSessionKey({ id: "dup-1", profile: "beta" }),
    });
  });

  it("archiveSessionsInBatches 按档案分组批量归档/取消归档同名 session_id，上报进度与部分失败", async () => {
    const archiveCalls: Array<{ id: string; profile: string; archived: boolean }> = [];
    const progressEvents: Array<[number, number]> = [];
    const archiveOne = vi.fn(async (id: string, profile: string, archived: boolean) => {
      archiveCalls.push({ id, profile, archived });
      if (profile === "beta" && id === "dup-1") {
        throw new Error("HTTP 500: archive write failed");
      }
    });

    const archivedResult = await archiveSessionsInBatches(
      [
        { id: "dup-1", profile: "alpha" },
        { id: "dup-1", profile: "beta" },
        { id: "a-2", profile: "alpha" },
      ],
      true,
      archiveOne,
      (done, total) => progressEvents.push([done, total]),
    );

    expect(archiveCalls).toEqual([
      { id: "dup-1", profile: "alpha", archived: true },
      { id: "a-2", profile: "alpha", archived: true },
      { id: "dup-1", profile: "beta", archived: true },
    ]);
    expect(progressEvents).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(archivedResult.successCount).toBe(2);
    expect(archivedResult.failureCount).toBe(1);
    expect(archivedResult.succeededTargets.map((t) => `${t.profile}:${t.id}`)).toEqual([
      "alpha:dup-1",
      "alpha:a-2",
    ]);
    expect(archivedResult.failed[0]).toMatchObject({ id: "dup-1", profile: "beta" });

    // Unarchive mode calls archived=false per profile
    archiveCalls.length = 0;
    const unarchivedResult = await archiveSessionsInBatches(
      [{ id: "dup-1", profile: "alpha" }],
      false,
      archiveOne,
    );
    expect(archiveCalls).toEqual([{ id: "dup-1", profile: "alpha", archived: false }]);
    expect(unarchivedResult.successCount).toBe(1);
  });

  it("pruneDeletedScopedSessionsFromFolders 仅清理被删档案的分组归属，保留其他档案同名会话", () => {
    const folderA = createSessionFolder({ name: "档案A目录" })!;
    const folderB = createSessionFolder({ name: "档案B目录" })!;
    assignSessionToFolder("dup-1", folderA.id, "alpha");
    assignSessionToFolder("dup-1", folderB.id, "beta");

    pruneDeletedScopedSessionsFromFolders([{ id: "dup-1", profile: "alpha" }]);

    expect(getSessionFolderId("dup-1", "alpha", { includeBareFallback: false })).toBeNull();
    expect(getSessionFolderId("dup-1", "beta", { includeBareFallback: false })).toBe(folderB.id);
  });
});
