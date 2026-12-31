// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { parseRoster, toAgents, botMetaOf, type RosterProfile } from "@/lib/bots/roster";
import { modelChoiceKey, type ModelChoice } from "@/components/profiles/profile-model-select";
import { __resetSessionProfilesForTests, setExplicitProfileRouting } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";

const DEFAULT_CHOICES: ModelChoice[] = [
  {
    provider: "openai",
    model: "gpt-4o",
    label: "OpenAI · gpt-4o",
    key: modelChoiceKey("openai", "gpt-4o"),
  },
  {
    provider: "deepseek",
    model: "deepseek-v4-flash",
    label: "DeepSeek · deepseek-v4-flash",
    key: modelChoiceKey("deepseek", "deepseek-v4-flash"),
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4",
    label: "Anthropic · claude-sonnet-4",
    key: modelChoiceKey("anthropic", "claude-sonnet-4"),
  },
];

const h = vi.hoisted(() => ({
  profiles: [] as RosterProfile[],
  update: { mutate: vi.fn(), isPending: false, variables: undefined as { name: string } | undefined, error: null as Error | null },
  provisionChief: { mutate: vi.fn(), isPending: false, error: null as Error | null },
  setModelMutate: vi.fn(),
  detachFollowDefaultModel: vi.fn().mockResolvedValue(true),
  fetchSessionsList: vi.fn(),
  modelChoices: [] as ModelChoice[],
  modelsLoading: false,
  modelsError: false,
}));

vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => {
    const profiles = h.profiles;
    const agents = toAgents(profiles);
    return {
      profiles,
      agents,
      visible: agents.filter((a) => !a.hidden),
      hidden: agents.filter((a) => a.hidden),
      others: profiles.filter((p) => !botMetaOf(p)),
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    };
  },
  useOpenAgentChat: () => ({ mutate: vi.fn(), error: null }),
  useUpdateAgent: () => h.update,
  useProvisionChiefOfStaff: () => h.provisionChief,
  useEditAgent: () => ({ mutate: vi.fn(), isPending: false }),
  useAgentAvatar: () => ({ data: undefined }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useSetProfileModel: () => ({
    mutate: h.setModelMutate,
    isPending: false,
    isError: false,
    error: null,
  }),
}));

vi.mock("@/hooks/use-sessions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-sessions")>();
  return {
    ...actual,
    fetchSessionsList: (...args: unknown[]) => h.fetchSessionsList(...args),
  };
});

vi.mock("@/lib/bots/default-chief-of-staff", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/bots/default-chief-of-staff")>();
  return {
    ...original,
    detachFollowDefaultModel: (...args: unknown[]) => h.detachFollowDefaultModel(...args),
  };
});

vi.mock("@/components/profiles/profile-model-select", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/components/profiles/profile-model-select")>();
  return {
    ...original,
    useModelChoices: () => ({
      choices: h.modelChoices,
      loading: h.modelsLoading,
      error: h.modelsError,
    }),
  };
});

vi.mock("@/components/profiles/profile-editors", () => ({
  ProfileSoulDialog: ({ profile, onClose }: { profile: { name: string }; onClose: () => void }) => (
    <div role="dialog" aria-label="编辑人格（SOUL.md）">
      <span>{profile.name}</span>
      <button type="button" onClick={onClose}>
        关闭人格弹窗
      </button>
    </div>
  ),
}));

vi.mock("@/components/bots/agent-create-dialog", () => ({ AgentCreateDialog: () => null }));

import { AgentsRoute } from "./agents";

function Search() {
  const loc = useLocation();
  return (
    <>
      <output data-testid="search">{loc.search}</output>
      <output data-testid="location">{`${loc.pathname}${loc.search}`}</output>
    </>
  );
}

function seedRoster(rawProfiles: unknown[]) {
  h.profiles = parseRoster({ profiles: rawProfiles });
}

const renderAt = (url: string) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route
              path="/agents"
              element={
                <>
                  <AgentsRoute />
                  <Search />
                </>
              }
            />
            <Route path="*" element={<Search />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
};

function rowByHandle(handle: string): HTMLElement {
  const tag = screen.getByText(`@${handle}`);
  const li = tag.closest("li");
  if (!li) throw new Error(`row for @${handle} not found`);
  return li;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionProfilesForTests();
  setExplicitProfileRouting(true);
  getDefaultStore().set(activeProfileAtom, "default");
  h.fetchSessionsList.mockResolvedValue({
    sessions: [],
    total: 0,
    limit: 50,
    offset: 0,
  });
  h.modelChoices = [...DEFAULT_CHOICES];
  h.modelsLoading = false;
  h.modelsError = false;
  h.update.error = null;
  h.update.isPending = false;
  h.update.variables = undefined;
  h.provisionChief.error = null;
  h.provisionChief.isPending = false;
  seedRoster([
    {
      name: "default",
      is_default: true,
      provider: "openai",
      model: "gpt-4o",
      description: "主工作档案",
    },
    {
      name: "alice",
      description: "查资料",
      provider: "openai",
      model: "gpt-4o",
      ui_meta: { "hermes-bots": { title: "研究员", created: 2 } },
    },
  ]);
});

afterEach(cleanup);

describe("智能体页的编辑入口", () => {
  it("点「编辑」打开编辑对话框，地址带上 ?edit=名字（侧栏菜单也用这个）", () => {
    renderAt("/agents");
    expect(screen.queryByText("编辑智能体")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByTestId("search").textContent).toBe("?edit=alice");
    expect(screen.getByText("编辑智能体")).toBeTruthy();
    expect(screen.getByDisplayValue("研究员")).toBeTruthy();
  });

  it("关掉对话框去掉参数；名字不是智能体就不打开", () => {
    renderAt("/agents?edit=alice");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByTestId("search").textContent).toBe("");
    cleanup();
    renderAt("/agents?edit=default");
    expect(screen.queryByText("编辑智能体")).toBeNull();
  });

  it("未启用幕僚长时展示「一键启用默认幕僚长」入口并触发创建", () => {
    renderAt("/agents");
    const btn = screen.getByTestId("agents-enable-chief-of-staff-btn");
    fireEvent.click(btn);
    expect(h.provisionChief.mutate).toHaveBeenCalledTimes(1);
  });
});

describe("智能体管理页重构（H267）", () => {
  it("移除「对话」与可见行的「从侧栏隐藏」，仅已隐藏行保留「在侧栏显示」，且简介行不再重复拼接模型名", () => {
    seedRoster([
      {
        name: "default",
        is_default: true,
        provider: "openai",
        model: "gpt-4o",
        description: "主工作档案",
      },
      {
        name: "alice",
        description: "查资料",
        provider: "openai",
        model: "gpt-4o",
        ui_meta: { "hermes-bots": { title: "研究员", created: 2 } },
      },
      {
        name: "carol",
        description: "做审校",
        provider: "deepseek",
        model: "deepseek-v4-flash",
        ui_meta: { "hermes-bots": { title: "审校员", hidden: true, created: 1 } },
      },
    ]);

    renderAt("/agents");

    expect(screen.queryByRole("button", { name: "对话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "从侧栏隐藏" })).toBeNull();

    const aliceRow = rowByHandle("alice");
    expect(within(aliceRow).queryByRole("button", { name: "在侧栏显示" })).toBeNull();
    expect(within(aliceRow).getByRole("button", { name: "人设" })).toBeTruthy();
    expect(within(aliceRow).getByRole("button", { name: "编辑" })).toBeTruthy();
    expect(within(aliceRow).getByRole("button", { name: "移出名册" })).toBeTruthy();
    expect(within(aliceRow).getByText("查资料")).toBeTruthy();
    expect(within(aliceRow).queryByText(/查资料\s*·\s*gpt-4o/)).toBeNull();

    const carolRow = rowByHandle("carol");
    const showBtn = within(carolRow).getByRole("button", { name: "在侧栏显示" });
    fireEvent.click(showBtn);
    expect(h.update.mutate).toHaveBeenCalledWith({
      name: "carol",
      patch: { hidden: false },
    });

    // 其他档案区域保持清爽，并展示其当前模型标签
    const defaultRow = rowByHandle("hermes");
    expect(within(defaultRow).getByText("openai · gpt-4o")).toBeTruthy();
    expect(within(defaultRow).getByRole("button", { name: "设为智能体" })).toBeTruthy();
  });

  it("点「人设」就地弹出 ProfileSoulDialog，关闭后卸载弹窗", () => {
    renderAt("/agents");
    const aliceRow = rowByHandle("alice");

    expect(screen.queryByRole("dialog", { name: "编辑人格（SOUL.md）" })).toBeNull();
    fireEvent.click(within(aliceRow).getByRole("button", { name: "人设" }));

    const dialog = screen.getByRole("dialog", { name: "编辑人格（SOUL.md）" });
    expect(dialog.textContent).toContain("alice");

    fireEvent.click(within(dialog).getByRole("button", { name: "关闭人格弹窗" }));
    expect(screen.queryByRole("dialog", { name: "编辑人格（SOUL.md）" })).toBeNull();
  });

  it("行内快速切换模型：乐观更新且保存中仅禁用当前行并展示加载态，不锁死其他行", () => {
    seedRoster([
      {
        name: "alice",
        description: "查资料",
        provider: "openai",
        model: "gpt-4o",
        ui_meta: { "hermes-bots": { title: "研究员", created: 2 } },
      },
      {
        name: "bob",
        description: "写代码",
        provider: "deepseek",
        model: "deepseek-v4-flash",
        ui_meta: { "hermes-bots": { title: "工程师", created: 1 } },
      },
    ]);

    renderAt("/agents");

    const aliceRow = rowByHandle("alice");
    const bobRow = rowByHandle("bob");
    const aliceSelect = within(aliceRow).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;
    const bobSelect = within(bobRow).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;

    expect(aliceSelect.value).toBe(modelChoiceKey("openai", "gpt-4o"));
    expect(bobSelect.value).toBe(modelChoiceKey("deepseek", "deepseek-v4-flash"));

    const nextKey = modelChoiceKey("anthropic", "claude-sonnet-4");
    fireEvent.change(aliceSelect, { target: { value: nextKey } });

    expect(h.setModelMutate).toHaveBeenCalledWith(
      { name: "alice", provider: "anthropic", model: "claude-sonnet-4" },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );

    // 保存中：当前行乐观展示新值、被禁用且显示轻量加载态；其他行不受影响
    expect(aliceSelect.value).toBe(nextKey);
    expect(aliceSelect.disabled).toBe(true);
    expect(within(aliceRow).getByRole("status", { name: "正在保存模型" })).toBeTruthy();
    expect(bobSelect.disabled).toBe(false);
    expect(within(bobRow).queryByRole("status", { name: "正在保存模型" })).toBeNull();

    // 成功后解除加载态并保持新值
    const options = h.setModelMutate.mock.calls[0]![1] as { onSuccess?: () => void };
    act(() => {
      options.onSuccess?.();
    });

    expect(aliceSelect.disabled).toBe(false);
    expect(within(aliceRow).queryByRole("status", { name: "正在保存模型" })).toBeNull();
    expect(aliceSelect.value).toBe(nextKey);
  });

  it("行内切换模型失败时回滚当前行选择器并显示错误横幅", () => {
    renderAt("/agents");
    const aliceRow = rowByHandle("alice");
    const aliceSelect = within(aliceRow).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;

    const initialKey = modelChoiceKey("openai", "gpt-4o");
    const nextKey = modelChoiceKey("anthropic", "claude-sonnet-4");
    fireEvent.change(aliceSelect, { target: { value: nextKey } });

    const options = h.setModelMutate.mock.calls[0]![1] as { onError?: (err: Error) => void };
    act(() => {
      options.onError?.(new Error("配额不足"));
    });

    expect(aliceSelect.disabled).toBe(false);
    expect(aliceSelect.value).toBe(initialKey);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("研究员");
    expect(alert.textContent).toContain("配额不足");
  });

  it("为默认幕僚长切换独立模型成功后调用 detachFollowDefaultModel", () => {
    seedRoster([
      {
        name: "chief-of-staff",
        description: "长期个人幕僚",
        provider: "openai",
        model: "gpt-4o",
        ui_meta: {
          "hermes-bots": {
            title: "幕僚长",
            builtinTemplate: "chief-of-staff",
            followDefaultModel: true,
            created: 3,
          },
        },
      },
    ]);

    const { queryClient } = renderAt("/agents");
    const chiefRow = rowByHandle("chief-of-staff");
    const select = within(chiefRow).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;

    const nextKey = modelChoiceKey("deepseek", "deepseek-v4-flash");
    fireEvent.change(select, { target: { value: nextKey } });

    expect(h.setModelMutate).toHaveBeenCalledWith(
      { name: "chief-of-staff", provider: "deepseek", model: "deepseek-v4-flash" },
      expect.any(Object),
    );
    const options = h.setModelMutate.mock.calls[0]![1] as { onSuccess?: () => void };
    act(() => {
      options.onSuccess?.();
    });

    expect(h.detachFollowDefaultModel).toHaveBeenCalledWith(
      "chief-of-staff",
      expect.objectContaining({ queryClient }),
    );
  });

  it("当前模型不在候选列表中或无可用服务商时仍清晰展示当前值/提示", () => {
    h.modelChoices = [DEFAULT_CHOICES[0]!];
    seedRoster([
      {
        name: "alice",
        description: "自定义中转模型",
        provider: "custom-relay",
        model: "my-local-model",
        ui_meta: { "hermes-bots": { title: "中转研究员", created: 3 } },
      },
      {
        name: "bob",
        description: "旧配置只有模型名",
        model: "legacy-only-model",
        ui_meta: { "hermes-bots": { title: "旧版助手", created: 2 } },
      },
      {
        name: "carol",
        description: "还没配模型",
        ui_meta: { "hermes-bots": { title: "空白助手", created: 1 } },
      },
    ]);

    renderAt("/agents");

    const aliceSelect = within(rowByHandle("alice")).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;
    expect(aliceSelect.value).toBe(modelChoiceKey("custom-relay", "my-local-model"));
    expect(aliceSelect.selectedOptions[0]?.textContent).toBe("custom-relay · my-local-model");

    const bobSelect = within(rowByHandle("bob")).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;
    expect(bobSelect.value).toBe("");
    expect(bobSelect.selectedOptions[0]?.textContent).toBe("legacy-only-model");

    const carolSelect = within(rowByHandle("carol")).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;
    expect(carolSelect.value).toBe("");
    expect(carolSelect.selectedOptions[0]?.textContent).toBe("未指定模型");

    cleanup();
    h.modelChoices = [];
    renderAt("/agents");
    const noChoiceCarol = within(rowByHandle("carol")).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;
    expect(noChoiceCarol.disabled).toBe(true);
    expect(noChoiceCarol.selectedOptions[0]?.textContent).toBe("未配置可用模型");
    const noChoiceAlice = within(rowByHandle("alice")).getByRole("combobox", { name: "模型" }) as HTMLSelectElement;
    expect(noChoiceAlice.disabled).toBe(true);
    expect(noChoiceAlice.selectedOptions[0]?.textContent).toBe("custom-relay · my-local-model");
  });
});

function makeAgentSession(overrides: Partial<SessionSummary> & { id: string }): SessionSummary {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    source: "gateway",
    user_id: null,
    model: "gpt-4o",
    title: `会话 ${overrides.id}`,
    preview: `摘要 ${overrides.id}`,
    started_at: nowSec - 900,
    ended_at: nowSec - 300,
    last_active: nowSec - 300,
    end_reason: "stop",
    message_count: 2,
    input_tokens: 100,
    output_tokens: 150,
    estimated_cost_usd: null,
    is_active: false,
    archived: false,
    ...overrides,
  };
}

describe("智能体卡片下挂会话列表下拉（H323）", () => {
  it("默认全部卡片收起且零多余查询，展开某张卡片仅按该档案加载且多卡独立互不干扰", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    seedRoster([
      {
        name: "default",
        is_default: true,
        provider: "openai",
        model: "gpt-4o",
        description: "主工作档案",
      },
      {
        name: "chief-of-staff",
        description: "长期个人幕僚",
        provider: "openai",
        model: "gpt-4o",
        ui_meta: {
          "hermes-bots": {
            title: "幕僚长",
            builtinTemplate: "chief-of-staff",
            created: 3,
          },
        },
        canonical_session: {
          id: "cos-canon",
          resolved_id: "cos-canon-tip",
          preview: "周会纪要已归档",
          last_active: nowSec - 90,
        },
      },
      {
        name: "researcher",
        description: "深度调研与资料检索",
        provider: "deepseek",
        model: "deepseek-v4-flash",
        ui_meta: {
          "hermes-bots": {
            title: "资料研究员",
            created: 2,
          },
        },
        canonical_session: {
          id: "res-canon",
          resolved_id: "res-canon",
          preview: "竞品对比框架已更新",
          last_active: nowSec - 180,
        },
      },
    ]);

    h.fetchSessionsList.mockImplementation(
      async (_limit: number, _offset: number, opts?: { profile?: string }) => {
        if (opts?.profile === "chief-of-staff") {
          return {
            sessions: [
              makeAgentSession({
                id: "cos-s1",
                profile: "chief-of-staff",
                title: "季度节奏复盘",
              }),
            ],
            total: 1,
            limit: 50,
            offset: 0,
          };
        }
        if (opts?.profile === "researcher") {
          return {
            sessions: [
              makeAgentSession({
                id: "res-s1",
                profile: "researcher",
                title: "开源方案选型对比",
              }),
            ],
            total: 1,
            limit: 50,
            offset: 0,
          };
        }
        return { sessions: [], total: 0, limit: 50, offset: 0 };
      },
    );

    renderAt("/agents");

    // 页面首次渲染：所有卡片均收起，零会话列表请求
    expect(h.fetchSessionsList).not.toHaveBeenCalled();

    const cosToggle = screen.getByTestId("agent-sessions-toggle-chief-of-staff");
    const resToggle = screen.getByTestId("agent-sessions-toggle-researcher");
    const defaultToggle = screen.getByTestId("agent-sessions-toggle-default");
    expect(cosToggle.getAttribute("aria-expanded")).toBe("false");
    expect(resToggle.getAttribute("aria-expanded")).toBe("false");
    expect(defaultToggle.getAttribute("aria-expanded")).toBe("false");

    // 展开幕僚长卡片：仅查询 chief-of-staff
    fireEvent.click(cosToggle);
    await waitFor(() => {
      expect(screen.getByText("季度节奏复盘")).toBeTruthy();
    });
    expect(h.fetchSessionsList).toHaveBeenCalledTimes(1);
    expect(h.fetchSessionsList).toHaveBeenLastCalledWith(
      50,
      0,
      expect.objectContaining({ profile: "chief-of-staff" }),
    );
    expect(screen.getByTestId("agent-canonical-session-chief-of-staff")).toBeTruthy();
    expect(resToggle.getAttribute("aria-expanded")).toBe("false");

    // 再展开资料研究员卡片：两张卡片同时展开互不干扰
    fireEvent.click(resToggle);
    await waitFor(() => {
      expect(screen.getByText("开源方案选型对比")).toBeTruthy();
    });
    expect(h.fetchSessionsList).toHaveBeenCalledTimes(2);
    expect(screen.getByText("季度节奏复盘")).toBeTruthy();

    // 收起幕僚长卡片，资料研究员保持展开
    fireEvent.click(cosToggle);
    expect(screen.queryByText("季度节奏复盘")).toBeNull();
    expect(screen.getByText("开源方案选型对比")).toBeTruthy();

    // 点击资料研究员的普通会话：携带 ?profile=researcher 跳转且不改全局档案
    fireEvent.click(screen.getByTestId("agent-regular-session-researcher-res-s1"));
    expect(screen.getByTestId("location").textContent).toBe("/tasks/res-s1?profile=researcher");
    expect(getDefaultStore().get(activeProfileAtom)).toBe("default");
  });
});
