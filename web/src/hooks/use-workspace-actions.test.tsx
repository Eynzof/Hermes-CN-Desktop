// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import type { SessionSummary } from "@hermes/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ request: vi.fn(), fetchJSON: vi.fn() }));
vi.mock("@/lib/gateway-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gateway-client")>()),
  getGatewayClient: () => ({ request: h.request }),
}));
vi.mock("@/lib/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transport")>()),
  fetchJSON: h.fetchJSON,
}));

import { GatewayRpcError } from "@/lib/gateway-client";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  createWorkspaceProject,
  findWorkspaceProject,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  rememberSessionWorkspace,
} from "@/lib/workspaces";
import { describeRelocateResult, useWorkspaceActions } from "./use-workspace-actions";

const S1 = "20261220_100000_aaaaaa";
const S2 = "20261220_100001_bbbbbb";
const S3 = "20261220_100002_cccccc";

type Handler = (params: Record<string, unknown>) => unknown;
let active: Array<{ id: string; session_key: string; status: string }> = [];
let moveHandler: Handler = (params) => ({ cwd: params.cwd });

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}
let queryClient = client();
const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

function row(id: string, cwd: string | null): SessionSummary {
  return { id, cwd, title: null, started_at: 1, ended_at: null, message_count: 1, input_tokens: 0, output_tokens: 0 } as SessionSummary;
}

function moveCalls(): Array<Record<string, unknown>> {
  return h.request.mock.calls
    .filter(([method]) => method === "session.workspace.move")
    .map(([, params]) => params as Record<string, unknown>);
}

// 在 act 外面先渲染好，用例里直接调它返回的函数。
let api: ReturnType<typeof useWorkspaceActions>;

beforeEach(() => {
  vi.clearAllMocks();
  __resetUiStoreForTests();
  queryClient = client();
  active = [];
  moveHandler = (params) => ({ cwd: params.cwd });
  h.fetchJSON.mockResolvedValue({ entries: [], error: null });
  h.request.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === "session.active_list") return { sessions: active };
    if (method === "session.workspace.move") return moveHandler(params);
    if (method === "config.get") return { cwd: "/home/u/code/app", branch: null };
    throw new Error(`unexpected ${method}`);
  });
  api = renderHook(() => useWorkspaceActions(), { wrapper }).result.current;
});

afterEach(() => cleanup());

describe("useWorkspaceActions：项目文件夹换位置", () => {
  it("uses the captured project profile for rows without an owner and respects explicit row owners", async () => {
    const project = createWorkspaceProject("P", ["/old"]);
    rememberSessionWorkspace(S1, "/old");
    await act(() => api.relocateProjectFolder(project, "/old", "/new", [
      row(S1, "/old"), row(S2, "/old"), { ...row(S3, "/old"), profile: "other" },
    ], "work"));
    expect(moveCalls().map(({ session_key, profile }) => [session_key, profile])).toEqual([
      [S1, "work"], [S2, "work"], [S3, "other"],
    ]);
  });

  it("全部迁过去：旧文件夹换成新的，对话本地记录跟着改；别处的、找不到的别名不算失败", async () => {
    const project = createWorkspaceProject("P", ["/old/proj"]);
    rememberSessionWorkspace(S1, "/old/proj");
    rememberSessionWorkspace(S2, "/old/proj");
    rememberSessionWorkspace(S3, "/old/proj");
    rememberSessionWorkspace("gw-stale", "/old/proj");
    moveHandler = (params) => {
      if (params.session_key === "gw-stale") throw new GatewayRpcError(4007, "session not found");
      return { cwd: "/new/proj" };
    };

    const result = await act(() => api.relocateProjectFolder(project, "/old/proj/", "/new/proj", [
      row(S1, "/old/proj"),
      row(S2, "/old"), // 内核“修”成了上级目录：照样迁
      row(S3, "/somewhere/else"), // 别的客户端改过：不动
    ]));

    expect(moveCalls().map((call) => call.session_key).sort()).toEqual([S1, S2, "gw-stale"].sort());
    expect(result).toMatchObject({ keptOldFolder: false, busy: [], failed: [], notFound: ["gw-stale"], cwd: "/new/proj" });
    expect(findWorkspaceProject(readWorkspaceProjects(), project.id)).toMatchObject({ path: "/new/proj", folders: ["/new/proj"] });
    expect(readSessionWorkspaceMap()).toMatchObject({ [S1]: "/new/proj", [S2]: "/new/proj", [S3]: "/old/proj" });
    expect(describeRelocateResult(result)).toEqual({ tone: "ok", text: "已换成 /new/proj，2 个对话已跟着迁移。" });
  });

  it("有对话正在回复：不动它，旧文件夹留着、新文件夹追加为主，已迁的对话照样记到新路径", async () => {
    const project = createWorkspaceProject("P", ["/old/proj"]);
    rememberSessionWorkspace(S1, "/old/proj");
    rememberSessionWorkspace(S2, "/old/proj");
    active = [{ id: "gw-2", session_key: S2, status: "working" }];

    const result = await act(() => api.relocateProjectFolder(project, "/old/proj", "/new/proj"));

    expect(moveCalls().map((call) => call.session_key)).toEqual([S1]);
    expect(result).toMatchObject({ keptOldFolder: true, moved: [S1], busy: [S2] });
    expect(findWorkspaceProject(readWorkspaceProjects(), project.id)).toMatchObject({
      path: "/new/proj",
      folders: ["/old/proj", "/new/proj"],
    });
    expect(readSessionWorkspaceMap()).toMatchObject({ [S1]: "/new/proj", [S2]: "/old/proj" });
    const text = describeRelocateResult(result);
    expect(text.tone).toBe("error");
    expect(text.text).toContain("1 个对话正在回复，没有动");
    expect(text.text).toContain("旧文件夹先保留");
  });

  it("部分失败（4064 档案不存在、后面才出现的 4017）：记进失败，不当成文件夹不存在，已迁的照样记", async () => {
    const project = createWorkspaceProject("P", ["/srv/a", "/old/proj"]);
    rememberSessionWorkspace(S1, "/old/proj");
    rememberSessionWorkspace(S2, "/old/proj");
    rememberSessionWorkspace(S3, "/old/proj");
    moveHandler = (params) => {
      if (params.session_key === S2) throw new GatewayRpcError(4064, "Profile 'old' does not exist.");
      if (params.session_key === S3) throw new GatewayRpcError(4017, "working directory does not exist");
      return { cwd: "/new/proj" };
    };

    const result = await act(() => api.relocateProjectFolder(project, "/old/proj", "/new/proj"));

    expect(result.keptOldFolder).toBe(true);
    expect(result.moved).toEqual([S1]);
    expect(result.failed.map((item) => item.sessionKey)).toEqual([S2, S3]);
    expect(result.failed[0].message).toContain("档案已经不存在");
    // 旧文件夹不是主文件夹：新文件夹只追加，主文件夹不变。
    expect(findWorkspaceProject(readWorkspaceProjects(), project.id)).toMatchObject({
      path: "/srv/a",
      folders: ["/srv/a", "/old/proj", "/new/proj"],
    });
    expect(readSessionWorkspaceMap()).toMatchObject({ [S1]: "/new/proj", [S2]: "/old/proj", [S3]: "/old/proj" });
    expect(describeRelocateResult(result).text).toContain("2 个对话没能迁移");
  });

  it("第一次迁移就说新文件夹不存在：整体报错，本地什么都没改", async () => {
    const project = createWorkspaceProject("P", ["/old/proj"]);
    rememberSessionWorkspace(S1, "/old/proj");
    rememberSessionWorkspace(S2, "/old/proj");
    moveHandler = () => { throw new GatewayRpcError(4017, "working directory does not exist"); };

    await expect(act(() => api.relocateProjectFolder(project, "/old/proj", "/new/proj")))
      .rejects.toMatchObject({ reason: "missing" });
    expect(moveCalls()).toHaveLength(1);
    expect(findWorkspaceProject(readWorkspaceProjects(), project.id)).toMatchObject({ folders: ["/old/proj"] });
    expect(readSessionWorkspaceMap()).toMatchObject({ [S1]: "/old/proj", [S2]: "/old/proj" });
  });

  it("新文件夹在磁盘上不存在：先拦下，一个内核请求都不发；查文件夹时带上档案", async () => {
    const project = createWorkspaceProject("P", ["/old/proj"]);
    rememberSessionWorkspace(S1, "/old/proj");
    h.fetchJSON.mockResolvedValue({ entries: [], error: "ENOENT" });

    await expect(act(() => api.relocateProjectFolder(project, "/old/proj", "/typo/proj", [], "remote-box")))
      .rejects.toMatchObject({ reason: "missing", message: "文件夹不存在：/typo/proj。请重新选择文件夹。" });
    expect(h.request).not.toHaveBeenCalled();
    expect(h.fetchJSON.mock.calls[0][0]).toBe("/api/fs/list?path=%2Ftypo%2Fproj&profile=remote-box");
  });
});

describe("useWorkspaceActions：对话改目录 / 移到项目", () => {
  it("移到项目：内核返回的写法不同（~ 展开）时项目改用内核写法，不会再多出一个项目", async () => {
    const project = createWorkspaceProject("App", ["~/code/app"]);
    moveHandler = () => ({ cwd: "/home/u/code/app" });

    const result = await act(() => api.moveSessionToProject({ sessionId: S1 }, project));

    expect(result.cwd).toBe("/home/u/code/app");
    expect(readWorkspaceProjects()).toHaveLength(1);
    expect(findWorkspaceProject(readWorkspaceProjects(), project.id)?.folders).toEqual(["/home/u/code/app"]);
    // 之后打开这个对话会按内核路径顺带记录，也落在同一个项目里。
    rememberSessionWorkspace(S1, "/home/u/code/app");
    expect(readWorkspaceProjects()).toHaveLength(1);
    expect(readSessionWorkspaceMap()[S1]).toBe("/home/u/code/app");
  });

  it("移到项目：对话正在回复时拦下，本地不改", async () => {
    const project = createWorkspaceProject("App", ["/srv/app"]);
    rememberSessionWorkspace(S1, "/srv/old");
    active = [{ id: "gw-1", session_key: S1, status: "waiting" }];

    await expect(act(() => api.moveSessionToProject({ sessionId: S1 }, project)))
      .rejects.toMatchObject({ reason: "busy" });
    expect(moveCalls()).toEqual([]);
    expect(readSessionWorkspaceMap()[S1]).toBe("/srv/old");
  });

  it("~ 开头的路径换成内核展开后的绝对路径；内核退回别的目录时不认", async () => {
    await expect(api.verifyFolder("~/code/app")).resolves.toBe("/home/u/code/app");
    h.request.mockResolvedValueOnce({ cwd: "/launch/dir" });
    await expect(api.verifyFolder("~/code/app")).resolves.toBe("~/code/app");
  });
});
