// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSessionProfilesForTests, sessionProfileOf } from "@/lib/session-profile";

const h = vi.hoisted(() => ({
  request: vi.fn(),
  navigate: vi.fn(),
  createSession: vi.fn(),
  setSessionTitle: vi.fn(),
  postJSON: vi.fn(),
}));
vi.mock("@/lib/gateway-client", () => ({ getGatewayClient: () => ({ request: h.request }) }));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ createSession: h.createSession, setSessionTitle: h.setSessionTitle }),
}));
vi.mock("@/lib/transport", () => ({ postJSON: h.postJSON }));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}));

import { agentAvatarKey, updateAgentMeta, useCreateAgent, useEditAgent, useOpenAgentChat, useUpdateAgent } from "./use-agents";

let roster: Record<string, unknown>[] = [];
const configureCalls: Record<string, unknown>[] = [];
const assetCalls: Record<string, unknown>[] = [];
let conflictsLeft = 0;
let assetFails = false;

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}
let queryClient = client();
const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionProfilesForTests();
  queryClient = client();
  configureCalls.length = 0;
  assetCalls.length = 0;
  conflictsLeft = 0;
  assetFails = false;
  roster = [
    { name: "default", is_default: true },
    { name: "alice", ui_meta: { "hermes-bots": { title: "研究员" } }, ui_meta_revisions: { "hermes-bots": 1 } },
  ];
  h.request.mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "profiles.list") return { profiles: roster };
    if (method === "profiles.set_asset") {
      assetCalls.push(params);
      if (assetFails) throw new Error("asset too large");
      return { ok: true, asset: "avatar" };
    }
    if (method === "profiles.configure" && typeof params.description === "string") {
      configureCalls.push(params);
      return { ok: true, applied: { description: true } };
    }
    if (method === "profiles.configure") {
      configureCalls.push(params);
      if (conflictsLeft > 0) {
        conflictsLeft -= 1;
        // 别处刚改过：名册里的内容和写入次数都变了。
        roster = roster.map((row) =>
          row.name === params.name
            ? { ...row, ui_meta: { "hermes-bots": { title: "别处改的", color: "red" } }, ui_meta_revisions: { "hermes-bots": 5 } }
            : row);
        return { ok: false, applied: { ui_meta: false, ui_meta_conflicts: ["hermes-bots"] } };
      }
      return { ok: true, applied: { ui_meta: true } };
    }
    throw new Error(`unexpected ${method}`);
  });
  h.createSession.mockResolvedValue("rt-1");
  h.setSessionTitle.mockResolvedValue("Bot Chat");
});
afterEach(cleanup);

describe("打开智能体的常驻对话", () => {
  it("已经有了就打开（压缩过的打开最新一段），不新建", async () => {
    roster[1] = { ...roster[1], canonical_session: { id: "s1", resolved_id: "s2" } };
    const { result } = renderHook(() => useOpenAgentChat(), { wrapper });
    act(() => result.current.mutate("alice"));
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith("/tasks/s2?profile=alice"));
    expect(h.createSession).not.toHaveBeenCalled();
    expect(sessionProfileOf("s1")).toBe("alice");
  });

  it("还没有就建一个：标题 Bot Chat、隐藏、跟着档案的模型，马上把标题写进去", async () => {
    const { result } = renderHook(() => useOpenAgentChat(), { wrapper });
    act(() => result.current.mutate("alice"));
    await waitFor(() => expect(h.navigate).toHaveBeenCalledWith("/tasks/rt-1?profile=alice"));
    expect(h.createSession).toHaveBeenCalledWith({
      profile: "alice",
      title: "Bot Chat",
      hidden: true,
      followProfileConfig: true,
    });
    expect(h.setSessionTitle).toHaveBeenCalledWith("rt-1", "Bot Chat");
  });

  it("连点两下只建一个", async () => {
    let finish: (id: string) => void = () => undefined;
    h.createSession.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => [useOpenAgentChat(), useOpenAgentChat()] as const, { wrapper });
    act(() => {
      result.current[0].mutate("alice");
      result.current[1].mutate("alice");
    });
    await waitFor(() => expect(h.createSession).toHaveBeenCalledTimes(1));
    await act(async () => finish("rt-2"));
    await waitFor(() => expect(h.navigate).toHaveBeenCalledTimes(2));
    expect(h.createSession).toHaveBeenCalledTimes(1);
  });

  it("档案没了就报错，不建会话", async () => {
    const { result } = renderHook(() => useOpenAgentChat(), { wrapper });
    act(() => result.current.mutate("ghost"));
    await waitFor(() => expect(result.current.error?.message).toMatch(/找不到这个智能体/));
    expect(h.createSession).not.toHaveBeenCalled();
  });
});

describe("改智能体标记", () => {
  it("合并已有字段再写，只改要改的", async () => {
    await updateAgentMeta(queryClient, "alice", { hidden: true });
    expect(configureCalls[0]).toMatchObject({
      name: "alice",
      ui_meta: { "hermes-bots": { title: "研究员", hidden: true } },
      ui_meta_expected_revisions: { "hermes-bots": 1 },
    });
  });

  it("把普通档案设为智能体时补上建立时间", async () => {
    await updateAgentMeta(queryClient, "default", { hidden: false });
    const meta = (configureCalls[0]!.ui_meta as Record<string, Record<string, unknown>>)["hermes-bots"]!;
    expect(meta.hidden).toBe(false);
    expect(typeof meta.created).toBe("number");
  });

  it("别处同时改了：按最新的内容再合并一次", async () => {
    conflictsLeft = 1;
    await updateAgentMeta(queryClient, "alice", { hidden: true });
    expect(configureCalls).toHaveLength(2);
    expect(configureCalls[1]).toMatchObject({
      ui_meta: { "hermes-bots": { title: "别处改的", color: "red", hidden: true } },
      ui_meta_expected_revisions: { "hermes-bots": 5 },
    });
  });

  it("连着冲突两次就放弃，报给用户", async () => {
    conflictsLeft = 2;
    await expect(updateAgentMeta(queryClient, "alice", { hidden: true })).rejects.toThrow(/刚被别处改过/);
  });
});

describe("新建智能体", () => {
  it("先建档案再写标记，头衔进 ui_meta，模型和复制来源交给建档案的接口", async () => {
    h.postJSON.mockImplementation(async () => {
      roster = [...roster, { name: "bob", ui_meta: { "hermes-bots": { title: "研究员", created: 1 } }, ui_meta_revisions: { "hermes-bots": 1 } }];
      return { ok: true, name: "bob" };
    });
    const { result } = renderHook(() => useCreateAgent(), { wrapper });
    act(() => result.current.mutate({
      name: "bob",
      title: "审稿人",
      description: " 挑毛病 ",
      cloneFrom: "alice",
      provider: "deepseek",
      model: "deepseek-chat",
    }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(h.postJSON.mock.calls[0]![0]).toBe("/api/profiles");
    expect(h.postJSON.mock.calls[0]![1]).toEqual({
      name: "bob",
      description: "挑毛病",
      clone_from: "alice",
      provider: "deepseek",
      model: "deepseek-chat",
    });
    // 从 alice 复制来的标记按新名字重写：头衔换成新的，写入次数按读到的。
    expect(configureCalls[0]).toMatchObject({
      name: "bob",
      ui_meta: { "hermes-bots": { title: "审稿人", hidden: false } },
      ui_meta_expected_revisions: { "hermes-bots": 1 },
    });
  });
});

describe("改了智能体后重新问网关状态", () => {
  it("设为智能体（可能是第一个）后，群聊页马上重新问网关状态", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(() => useUpdateAgent(), { wrapper });
    act(() => result.current.mutate({ name: "default", patch: { hidden: false } }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["managed-gateway-phase"] });
    invalidate.mockRestore();
  });
});

describe("编辑智能体", () => {
  it("只写改过的：先标记、再简介、再头像，头像马上进缓存", async () => {
    const { result } = renderHook(() => useEditAgent(), { wrapper });
    act(() => result.current.mutate({
      name: "alice",
      meta: { title: undefined, color: "#10b981" },
      description: "查资料",
      avatar: "data:image/png;base64,AAAA",
    }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(configureCalls).toHaveLength(2);
    const meta = (configureCalls[0]!.ui_meta as Record<string, Record<string, unknown>>)["hermes-bots"]!;
    // 头衔清空：写出去的 JSON 里没有这个字段。
    expect(JSON.parse(JSON.stringify(meta))).toEqual({ color: "#10b981" });
    expect(configureCalls[1]).toEqual({ name: "alice", description: "查资料" });
    expect(assetCalls).toEqual([{ name: "alice", asset: "avatar", data: "data:image/png;base64,AAAA" }]);
    expect(queryClient.getQueryData(agentAvatarKey("alice"))).toBe("data:image/png;base64,AAAA");
  });

  it("只换头像时不碰标记和简介；去掉头像时清掉缓存里的旧图", async () => {
    queryClient.setQueryData(agentAvatarKey("alice"), "data:image/png;base64,OLD");
    const { result } = renderHook(() => useEditAgent(), { wrapper });
    act(() => result.current.mutate({ name: "alice", avatar: null }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(configureCalls).toHaveLength(0);
    expect(assetCalls).toEqual([{ name: "alice", asset: "avatar", clear: true }]);
    expect(queryClient.getQueryData(agentAvatarKey("alice"))).toBeUndefined();
  });

  it("哪一样没保存就说哪一样", async () => {
    assetFails = true;
    const { result } = renderHook(() => useEditAgent(), { wrapper });
    act(() => result.current.mutate({ name: "alice", description: "x", avatar: "data:image/png;base64,AAAA" }));
    await waitFor(() => expect(result.current.error?.message).toBe("头像没保存：asset too large"));
    expect(configureCalls).toHaveLength(1);
  });
});
