import { describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  CWD_BUSY_MESSAGE,
  MOVE_BUSY_MESSAGE,
  changeSessionWorkingDirectory,
  describeSessionWorkspaceError,
  moveStoredSessionWorkspace,
  relocateSessionWorkspaces,
  type GatewayRequest,
} from "./session-workspace";

function fakeRequest(handler: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const request = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params: params ?? {} });
    return handler(method, params ?? {});
  }) as unknown as GatewayRequest;
  return { request, calls };
}

describe("对话改工作目录（session.cwd.set / session.workspace.move）", () => {
  it("回复进行中直接拒绝，不发请求", async () => {
    const { request, calls } = fakeRequest(() => ({}));
    await expect(changeSessionWorkingDirectory(request, {
      cwd: "/srv/new", runtimeSessionId: "gw-1", storedSessionId: "s-1", busy: true,
    })).rejects.toMatchObject({ reason: "busy", message: CWD_BUSY_MESSAGE });
    expect(calls).toEqual([]);
  });

  it("活会话走 session.cwd.set，用内核规范化后的路径", async () => {
    const { request, calls } = fakeRequest(() => ({ cwd: "/srv/new-real", branch: "main" }));
    await expect(changeSessionWorkingDirectory(request, {
      cwd: " /srv/new ", runtimeSessionId: "gw-1", storedSessionId: "s-1",
    })).resolves.toEqual({ cwd: "/srv/new-real", branch: "main" });
    expect(calls).toEqual([{ method: "session.cwd.set", params: { session_id: "gw-1", cwd: "/srv/new" } }]);
  });

  it("内核说回复中（4009）给出可读的中文", async () => {
    const { request } = fakeRequest(() => { throw new GatewayRpcError(4009, "session busy"); });
    await expect(changeSessionWorkingDirectory(request, { cwd: "/srv/new", runtimeSessionId: "gw-1" }))
      .rejects.toMatchObject({ reason: "busy", message: CWD_BUSY_MESSAGE });
  });

  it("目录不存在（4017）提示重新选择", async () => {
    const { request } = fakeRequest(() => {
      throw new GatewayRpcError(4017, "working directory does not exist: /srv/gone");
    });
    await expect(changeSessionWorkingDirectory(request, { cwd: "/srv/gone", runtimeSessionId: "gw-1" }))
      .rejects.toMatchObject({ reason: "missing", message: "文件夹不存在：/srv/gone。请重新选择文件夹。" });
  });

  it("活会话已被回收（4001）时按存档 id 改", async () => {
    const { request, calls } = fakeRequest((method) => {
      if (method === "session.cwd.set") throw new GatewayRpcError(4001, "session not found");
      return { cwd: "/srv/new", branch: null };
    });
    await expect(changeSessionWorkingDirectory(request, {
      cwd: "/srv/new", runtimeSessionId: "gw-old", storedSessionId: "s-1", profile: "work",
    })).resolves.toEqual({ cwd: "/srv/new", branch: null });
    // 退回按存档 id 改之前先查一遍内核里是否在回复。
    expect(calls.map((call) => call.method)).toEqual(["session.cwd.set", "session.active_list", "session.workspace.move"]);
    expect(calls[2].params).toEqual({ session_key: "s-1", cwd: "/srv/new", profile: "work" });
  });

  it("没有活会话直接按存档 id 改；什么 id 都没有时说明原因", async () => {
    const { request, calls } = fakeRequest((method) => (method === "session.active_list" ? { sessions: [] } : { cwd: "/srv/new" }));
    await changeSessionWorkingDirectory(request, { cwd: "/srv/new", storedSessionId: "s-1" });
    expect(calls).toEqual([
      { method: "session.active_list", params: {} },
      { method: "session.workspace.move", params: { session_key: "s-1", cwd: "/srv/new" } },
    ]);
    await expect(changeSessionWorkingDirectory(request, { cwd: "/srv/new" }))
      .rejects.toMatchObject({ reason: "failed" });
  });
});

describe("移到项目 / 迁移旧对话", () => {
  const activeList = (sessions: Array<{ id: string; session_key: string; status: string }>) => ({ sessions });

  it("移动对话：回复中先拦下（本客户端知道的，和内核 session.active_list 说在回复的）", async () => {
    const { request, calls } = fakeRequest(() => activeList([]));
    await expect(moveStoredSessionWorkspace(request, { sessionKey: "s-1", cwd: "/p", busy: true }))
      .rejects.toMatchObject({ reason: "busy", message: MOVE_BUSY_MESSAGE });
    expect(calls).toEqual([]);

    const other = fakeRequest((method) => (method === "session.active_list"
      ? activeList([{ id: "gw-9", session_key: "s-1", status: "waiting" }])
      : { cwd: "/p" }));
    await expect(moveStoredSessionWorkspace(other.request, { sessionKey: "s-1", cwd: "/p" }))
      .rejects.toMatchObject({ reason: "busy" });
    expect(other.calls.map((call) => call.method)).toEqual(["session.active_list"]);
    expect(describeSessionWorkspaceError({ data: { reason: "session_busy" } }, "move").message).toBe(MOVE_BUSY_MESSAGE);
  });

  it("老内核没有 session.active_list 时不挡", async () => {
    const { request, calls } = fakeRequest((method) => {
      if (method === "session.active_list") throw new GatewayRpcError(-32601, "unknown method");
      return { cwd: "/p" };
    });
    await expect(moveStoredSessionWorkspace(request, { sessionKey: "s-1", cwd: "/p" })).resolves.toEqual({ cwd: "/p", branch: null });
    expect(calls.map((call) => call.method)).toEqual(["session.active_list", "session.workspace.move"]);
  });

  it("按错误码判断：4064 档案不存在不是“文件夹不存在”", () => {
    const profileGone = describeSessionWorkspaceError(new GatewayRpcError(4064, "Profile 'old' does not exist."), "move", "/p");
    expect(profileGone.reason).toBe("failed");
    expect(profileGone.message).toContain("档案已经不存在");
    // 文字里有 busy / does not exist 也不算，只看错误码。
    expect(describeSessionWorkspaceError(new GatewayRpcError(5000, "session busy"), "cwd").reason).toBe("failed");
    expect(describeSessionWorkspaceError(new GatewayRpcError(5007, "x does not exist"), "move").reason).toBe("failed");
  });

  it("逐个迁移：正在回复的不动，网关别名找不到就忽略，其余错误分开列出", async () => {
    const { request, calls } = fakeRequest((method, params) => {
      if (method === "session.active_list") {
        return activeList([
          { id: "gw-busy", session_key: "s-busy", status: "working" },
          { id: "gw-idle", session_key: "s-1", status: "idle" },
        ]);
      }
      if (params.session_key === "gw-alias") throw new GatewayRpcError(4007, "session not found");
      if (params.session_key === "s-gone") throw new GatewayRpcError(4007, "session not found");
      if (params.session_key === "s-profile") throw new GatewayRpcError(4064, "Profile 'old' does not exist.");
      if (params.session_key === "s-late") throw new GatewayRpcError(4017, "working directory does not exist: /new");
      return { cwd: "/new/real" };
    });
    const outcome = await relocateSessionWorkspaces(request, [
      { sessionKey: "s-1" },
      { sessionKey: "s-busy" },
      { sessionKey: "gw-alias", alias: true },
      { sessionKey: "s-1" },
      { sessionKey: "s-gone" },
      { sessionKey: "s-profile", profile: "old" },
      { sessionKey: "s-late" },
    ], "/new");
    expect(outcome.moved).toEqual(["s-1"]);
    expect(outcome.busy).toEqual(["s-busy"]);
    expect(outcome.notFound).toEqual(["gw-alias"]);
    expect(outcome.failed.map((item) => item.sessionKey)).toEqual(["s-gone", "s-profile", "s-late"]);
    expect(outcome.failed[1].message).toContain("档案已经不存在");
    expect(outcome.cwd).toBe("/new/real");
    expect(calls.filter((call) => call.method === "session.workspace.move").map((call) => call.params.session_key))
      .not.toContain("s-busy");
  });

  it("第一次调用就说新文件夹不存在：整体中止，什么都没改", async () => {
    const { request, calls } = fakeRequest((method) => {
      if (method === "session.active_list") return activeList([]);
      throw new GatewayRpcError(4017, "working directory does not exist: /nope");
    });
    await expect(relocateSessionWorkspaces(request, [{ sessionKey: "a" }, { sessionKey: "b" }], "/nope"))
      .rejects.toMatchObject({ reason: "missing" });
    expect(calls.filter((call) => call.method === "session.workspace.move")).toHaveLength(1);
  });
});
