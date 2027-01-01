import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  profiles: [{ name: "default" }] as Array<{ name: string }>,
  useConfig: vi.fn((_enabled?: boolean, _profile?: string | null): { data: Record<string, unknown> } => ({
    data: { agent: { reasoning_effort: "low" } },
  })),
  useModelInfo: vi.fn((_profile?: string | null) => ({ data: { model: "test-model", provider: "test-provider" } })),
  useSkills: vi.fn((_profile?: string | null) => ({
    data: [],
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
  })),
  useSessions: vi.fn((_limit?: number, _offset?: number, _opts?: { profile?: string | null }) => ({ data: { sessions: [] } })),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connect: vi.fn(),
    getModelOptions: vi.fn(),
    completePath: vi.fn(),
    createSession: vi.fn(),
    closeSession: vi.fn(),
    adoptCreatedSession: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-create-and-send-session", () => ({
  useCreateAndSendSession: () => vi.fn(),
}));

vi.mock("@/hooks/use-config", () => ({
  fetchModelInfo: vi.fn(),
  modelInfoQueryKey: (profile: string) => ["model-info", profile] as const,
  useConfig: mocks.useConfig,
  useModelInfo: mocks.useModelInfo,
  useSaveConfig: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/hooks/use-model-options", () => ({
  useModelOptions: () => ({ data: null }),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: mocks.useSkills,
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: mocks.useSessions,
}));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  // 不展开 runtime：它有读 window 的 getter，测试环境没有 window。
  const runtime = Object.create(actual.runtime, { isManaged: { value: () => true } });
  return { ...actual, runtime };
});

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: mocks.profiles }),
}));

import { PanelComposer } from "./panel-composer";
import { newChatProfileAtom } from "@/lib/session-profile";
import { rememberNewChatReasoningEffort } from "@/lib/reasoning-effort";
import { __resetUiStoreForTests } from "@/lib/ui-store";

function render(): string {
  return ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter>
      <PanelComposer />
    </MemoryRouter>,
  );
}

afterEach(() => {
  mocks.profiles = [{ name: "default" }];
  getDefaultStore().set(newChatProfileAtom, null);
  vi.clearAllMocks();
});

describe("PanelComposer", () => {
  it("在新任务工具栏将推理强度整合进统一模型按钮并移除独立思考按钮", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <MemoryRouter>
        <PanelComposer />
      </MemoryRouter>,
    );

    expect(html).toContain('data-role="model-picker"');
    expect(html).toContain("思考强度：低");
    expect(html).toContain(">·</span>");
    expect(html).toContain(">低</span>");
    expect(html).not.toContain(">思考<");
    expect(html).not.toContain("使用命令或技能");
  });

  it("只有一个档案时不显示档案选择", () => {
    expect(render()).not.toContain("新对话发给档案");
  });

  it("有多个档案时，新对话默认发给当前档案，读当前档案的配置", () => {
    mocks.profiles = [{ name: "default" }, { name: "work" }];
    const html = render();
    expect(html).toContain("新对话发给档案 default");
    expect(mocks.useModelInfo).toHaveBeenLastCalledWith(undefined);
    expect(mocks.useConfig).toHaveBeenLastCalledWith(true, undefined);
    expect(mocks.useSessions).toHaveBeenLastCalledWith(50, 0, { profile: "default" });
  });

  it("选了别的档案后，模型、配置、技能和 @对话 都按那个档案读，不切换当前档案", () => {
    mocks.profiles = [{ name: "default" }, { name: "work" }];
    getDefaultStore().set(newChatProfileAtom, "work");
    const html = render();
    expect(html).toContain("新对话发给档案 work");
    expect(mocks.useModelInfo).toHaveBeenLastCalledWith("work");
    expect(mocks.useConfig).toHaveBeenLastCalledWith(true, "work");
    expect(mocks.useSkills).toHaveBeenLastCalledWith("work");
    expect(mocks.useSessions).toHaveBeenLastCalledWith(50, 0, { profile: "work" });
  });

  it("记住的思考强度是当前档案的：新对话发给别的档案时按那个档案自己的配置", () => {
    rememberNewChatReasoningEffort("high");
    expect(render()).toContain("思考强度：高");

    mocks.profiles = [{ name: "default" }, { name: "work" }];
    getDefaultStore().set(newChatProfileAtom, "work");
    expect(render()).toContain("思考强度：低");
    __resetUiStoreForTests();
  });

  it("选中的档案已经不在了，就回到当前档案", () => {
    mocks.profiles = [{ name: "default" }, { name: "work" }];
    getDefaultStore().set(newChatProfileAtom, "gone");
    expect(render()).toContain("新对话发给档案 default");
    expect(mocks.useModelInfo).toHaveBeenLastCalledWith(undefined);
  });

  it("全局 low 且按模型覆写 high 时显示高，false/disabled 显示关闭而非默认", () => {
    mocks.useConfig.mockReturnValue({
      data: {
        agent: {
          reasoning_effort: "low",
          reasoning_overrides: { "test-model": "high" },
        },
      },
    });
    expect(render()).toContain("思考强度：高");

    mocks.useConfig.mockReturnValue({
      data: { agent: { reasoning_effort: false as unknown as string } },
    });
    const disabledHtml = render();
    expect(disabledHtml).toContain("思考强度：关闭思考");
    expect(disabledHtml).toContain(">关闭</span>");
  });
});
