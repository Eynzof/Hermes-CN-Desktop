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
    expect(calls.map((call) => call.method)).toEqual(["session.cwd.set", "session.workspace.move"]);
    expect(calls[1].params).toEqual({ session_key: "s-1", cwd: "/srv/new", profile: "work" });
  });

  it("没有活会话直接按存档 id 改；什么 id 都没有时说明原因", async () => {
    const { request, calls } = fakeRequest(() => ({ cwd: "/srv/new" }));
    await changeSessionWorkingDirectory(request, { cwd: "/srv/new", storedSessionId: "s-1" });
    expect(calls).toEqual([{ method: "session.workspace.move", params: { session_key: "s-1", cwd: "/srv/new" } }]);
    await expect(changeSessionWorkingDirectory(request, { cwd: "/srv/new" }))
      .rejects.toMatchObject({ reason: "failed" });
  });
});

describe("移到项目 / 迁移旧对话", () => {
  it("移动对话：回复中先拦下", async () => {
    const { request, calls } = fakeRequest(() => ({}));
    await expect(moveStoredSessionWorkspace(request, { sessionKey: "s-1", cwd: "/p", busy: true }))
      .rejects.toMatchObject({ reason: "busy", message: MOVE_BUSY_MESSAGE });
    expect(calls).toEqual([]);
    expect(describeSessionWorkspaceError({ data: { reason: "session_busy" } }, "move").message).toBe(MOVE_BUSY_MESSAGE);
  });

  it("逐个迁移：找不到的 id 记为跳过，其他失败分开列出", async () => {
    const { request } = fakeRequest((_method, params) => {
      if (params.session_key === "gw-alias") throw new GatewayRpcError(4007, "session not found");
      if (params.session_key === "s-bad") throw new GatewayRpcError(5007, "move failed: disk");
      return { cwd: "/new/real" };
    });
    const outcome = await relocateSessionWorkspaces(request, [
      { sessionKey: "s-1" },
      { sessionKey: "gw-alias" },
      { sessionKey: "s-1" },
      { sessionKey: "s-bad", profile: "work" },
    ], "/new");
    expect(outcome).toEqual({
      moved: ["s-1"],
      skipped: ["gw-alias"],
      failed: [{ sessionKey: "s-bad", message: "移动对话失败：move failed: disk" }],
      cwd: "/new/real",
    });
  });

  it("新文件夹不存在时整体失败", async () => {
    const { request, calls } = fakeRequest(() => {
      throw new GatewayRpcError(4017, "working directory does not exist: /nope");
    });
    await expect(relocateSessionWorkspaces(request, [{ sessionKey: "a" }, { sessionKey: "b" }], "/nope"))
      .rejects.toMatchObject({ reason: "missing" });
    expect(calls).toHaveLength(1);
  });
});
