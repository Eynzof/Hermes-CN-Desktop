// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBridgeActions } from "@/hooks/use-memory-bridge";
import { ChiefOfStaffWelcome } from "@/components/bots/chief-of-staff-welcome";
import { parseRoster, toAgents } from "@/lib/bots/roster";
import { composerPrefillAtom } from "@/stores/panel";
import { newChatProfileAtom } from "@/lib/session-profile";
import { MemoryBridgeHint, MemoryBridgeSync } from "./memory-bridge-hint";
import { MemoryBridgePage } from "./memory-bridge";

const mock = vi.hoisted(() => ({
  managed: true,
  active: "default",
  workspace: "/repo",
  discover: vi.fn(),
  refresh: vi.fn(),
  files: vi.fn(),
  preview: vi.fn(),
  connect: vi.fn(),
  remove: vi.fn(),
  disconnect: vi.fn(),
  inspect: vi.fn(),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => mock.active,
  useProfiles: () => ({ data: [{ name: "default" }, { name: "chief-of-staff" }] }),
}));
vi.mock("@/lib/runtime", () => ({ runtime: { platform: "tauri", isManaged: () => mock.managed } }));
vi.mock("@/lib/workspaces", () => ({ readWorkspacePath: () => mock.workspace }));
vi.mock("@/lib/ui-store", async (load) => ({
  ...(await load<typeof import("@/lib/ui-store")>()),
  readUiValue: (_key: string, fallback: unknown) => fallback,
  writeUiValue: vi.fn(),
}));

vi.mock("@/components/bots/agent-avatar", () => ({ AgentAvatar: () => null }));

const empty = { files: [], orphanedClone: false, syncedAt: null };
const file = { fileId: "opaque", agent: "claude", name: "CLAUDE.md", size: 23, mtime: 1000 };
const connected = { ...empty, files: [file], syncedAt: 1000 };
function mount(hint = false) {
  const store = createStore();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[hint ? "/welcome" : "/memory/bridge"]}>
          <Routes>
            <Route path="/welcome" element={<MemoryBridgeHint />} />
            <Route path="/memory/bridge" element={<MemoryBridgePage />} />
            <Route path="/" element={<p>聊天</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
  return store;
}

describe("跨工具记忆", () => {
  beforeEach(() => {
    mock.managed = true;
    mock.active = "default";
    mock.workspace = "/repo";
    Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { externalMemory: mock } });
    mock.discover.mockResolvedValue({ enabled: true, agents: ["claude", "hermes", "dsh", "doubao"] });
    mock.files.mockResolvedValue([file]);
    mock.refresh.mockResolvedValue(empty);
    mock.preview.mockResolvedValue({ previewId: "once", files: [{ ...file, content: "已脱敏的偏好" }] });
    mock.connect.mockResolvedValue(connected);
    mock.disconnect.mockResolvedValue(empty);
    mock.inspect.mockResolvedValue(" M sample.md");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, "hermesDesktop");
  });
  it("分阶段选择、脱敏预览、明确同意后才连接，交接仅预填目标档案", async () => {
    const store = mount();
    const agent = await screen.findByRole("button", { name: /Claude Code/ });
    expect(mock.files).not.toHaveBeenCalled();
    expect(mock.inspect).not.toHaveBeenCalled();
    expect(screen.getByText(/暂无可直接读取的纯文本记忆文件/)).toBeTruthy();
    expect(screen.getByText(/记忆不在可读取的本地文件中/)).toBeTruthy();
    fireEvent.click(agent);
    const input = (await screen.findByRole("checkbox", { name: /CLAUDE.md/ })) as HTMLInputElement;
    expect(input.checked).toBe(false);
    expect(mock.preview).not.toHaveBeenCalled();
    fireEvent.click(input);
    fireEvent.click(screen.getByRole("button", { name: /预览所选/ }));
    await screen.findByText("已脱敏的偏好");
    expect(mock.preview).toHaveBeenCalledWith("chief-of-staff", ["opaque"]);
    expect(mock.connect).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("发送给当前配置的模型服务商");
    fireEvent.click(screen.getByRole("button", { name: "确认连接" }));
    const handoff = await screen.findByRole("button", { name: "让幕僚长先了解我" });
    expect(mock.connect).toHaveBeenCalledWith("chief-of-staff", "once");
    expect(mock.inspect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /附带当前工作区未提交变更/ }));
    await screen.findByText(/sample.md/);
    expect(mock.inspect).toHaveBeenCalledWith("chief-of-staff", "/repo");
    fireEvent.click(handoff);
    await screen.findByText("聊天");
    expect(store.get(newChatProfileAtom)).toBe("chief-of-staff");
    const prompt = store.get(composerPrefillAtom)?.text;
    for (const part of [
      "local-agent-memory",
      "references/index.md",
      "最多 8 条",
      "来源",
      "明确确认",
      "memory",
      "USER.md",
      "MEMORY.md",
      "sample.md",
    ]) {
      expect(prompt).toContain(part);
    }
  });
  it("克隆档案不会默认接入，可以单独清除", async () => {
    mock.refresh.mockResolvedValue({ ...empty, orphanedClone: true });
    mount();
    await screen.findByRole("heading", { name: "发现未授权的同步副本" });
    expect(mock.connect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "清除残留副本" }));
    await waitFor(() => expect(mock.disconnect).toHaveBeenCalledWith("chief-of-staff"));
  });
  it("幕僚长欢迎卡独立提供可关闭的发现入口，不依赖首次引导", async () => {
    const [chief] = toAgents(parseRoster({
      profiles: [{ name: "chief-of-staff", ui_meta: { "hermes-bots": { title: "幕僚长" } } }],
    }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChiefOfStaffWelcome agent={chief!} onSelectPrompt={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const close = await screen.findByRole("button", { name: "关闭跨工具记忆提示" });
    expect(screen.getByTestId("chief-of-staff-welcome").contains(close)).toBe(true);
    fireEvent.click(close);
    expect(screen.queryByText("查看跨工具记忆")).toBeNull();
  });

  it("启动和切档时在管理页外提示孤立镜像，可直达对应档案处理", async () => {
    mock.refresh.mockImplementation(async (profile: string) => ({
      ...empty,
      orphanedClone: profile !== "chief-of-staff",
    }));
    const client = new QueryClient();
    const app = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <MemoryBridgeSync />
          <Routes>
            <Route path="/" element={<p>聊天</p>} />
            <Route path="/memory/bridge" element={<MemoryBridgePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(app());
    await screen.findByText(/默认档案.*未授权的同步副本/);
    expect(mock.discover).not.toHaveBeenCalled();
    mock.active = "beta";
    view.rerender(app());
    await screen.findByText(/beta.*未授权的同步副本/);
    expect(screen.queryByText(/默认档案.*同步副本/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "处理同步副本" }));
    await screen.findByText("清除残留副本");
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("beta");
    expect(screen.queryByRole("button", { name: "处理同步副本" })).toBeNull();
    expect(mock.disconnect).not.toHaveBeenCalled();
    expect(mock.connect).not.toHaveBeenCalled();
  });

  it("运行模式变化立即隐藏本机内容，恢复托管后重新检查", async () => {
    mount(true);
    await screen.findByText("查看跨工具记忆");
    mock.managed = false;
    fireEvent(window, new Event("hermes-runtime-changed"));
    expect(screen.queryByText("查看跨工具记忆")).toBeNull();
    mock.managed = true;
    fireEvent(window, new Event("hermes-runtime-changed"));
    await screen.findByText("查看跨工具记忆");
  });

  it("展开请求中锁定目标，切到远程后迟到的结果不会恢复候选项", async () => {
    let finish!: () => void;
    mock.files.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve([file]);
    }));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Claude Code/ }));
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(true);
    mock.managed = false;
    fireEvent(window, new Event("hermes-runtime-changed"));
    expect(screen.queryByRole("combobox")).toBeNull();
    mock.managed = true;
    fireEvent(window, new Event("hermes-runtime-changed"));
    await act(async () => finish());
    await screen.findByRole("button", { name: /Claude Code/ });
    expect(screen.queryByRole("checkbox", { name: /CLAUDE.md/ })).toBeNull();
  });

  it("卸载后迟到的连接响应不回写缓存，也不执行成功回调", async () => {
    const client = new QueryClient();
    const done = vi.fn();
    const { result, unmount } = renderHook(() => useBridgeActions(mock, "default"), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    let finish!: () => void;
    mock.connect.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve(connected);
    }));
    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.update(() => mock.connect("default", "once"), done);
    });
    expect(mock.connect).toHaveBeenCalledTimes(1);
    unmount();
    finish();
    await pending;
    expect(done).not.toHaveBeenCalled();
    expect(client.getQueryData(["external-memory-status", "default"])).toBeUndefined();
  });

  it("目录选择期间锁定目标，卸载后不再发起 Git 读取", async () => {
    mock.workspace = "";
    mock.refresh.mockResolvedValue(connected);
    let finish!: () => void;
    const picker = new Promise((resolve) => {
      finish = () => resolve({ paths: ["/repo"] });
    });
    Object.assign(window.hermesDesktop!, { pickDirectory: () => picker });
    mount();
    fireEvent.click(await screen.findByRole("checkbox", { name: /附带当前工作区/ }));
    const locked = (screen.getByRole("combobox") as HTMLSelectElement).disabled;
    cleanup();
    await act(async () => finish());
    expect(mock.inspect).not.toHaveBeenCalled();
    expect(locked).toBe(true);
  });

  it("可关闭空态提示", async () => {
    mount(true);
    const close = await screen.findByRole("button", { name: "关闭跨工具记忆提示" });
    fireEvent.click(close);
    expect(screen.queryByRole("button", { name: "关闭跨工具记忆提示" })).toBeNull();
  });
  it("远程、已连接或未发现时不展示空态提示", async () => {
    mock.managed = false;
    mount(true);
    expect(mock.discover).not.toHaveBeenCalled();
    cleanup();
    mock.managed = true;
    mock.refresh.mockResolvedValue(connected);
    mount(true);
    await waitFor(() => expect(mock.refresh).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "关闭跨工具记忆提示" })).toBeNull();
    cleanup();
    mock.refresh.mockResolvedValue(empty);
    mock.discover.mockResolvedValue({ enabled: true, agents: [] });
    mount(true);
    await waitFor(() => expect(mock.discover).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "关闭跨工具记忆提示" })).toBeNull();
  });
  it("启动与回到窗口仅刷新已授权状态，30 秒内不重复请求、不自动采集 Git", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><MemoryBridgeSync /></MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(mock.refresh).toHaveBeenCalledTimes(2));
    expect(mock.refresh).toHaveBeenCalledWith("chief-of-staff");
    expect(mock.refresh).toHaveBeenCalledWith("default");
    now.mockReturnValue(1_029_999);
    fireEvent.focus(window);
    expect(mock.refresh).toHaveBeenCalledTimes(2);
    now.mockReturnValue(1_031_000);
    fireEvent.focus(window);
    await waitFor(() => expect(mock.refresh).toHaveBeenCalledTimes(4));
    expect(mock.files).not.toHaveBeenCalled();
    expect(mock.discover).not.toHaveBeenCalled();
    expect(mock.inspect).not.toHaveBeenCalled();
  });
  it("全部跳过时不能确认，切换档案会清除候选项", async () => {
    mock.preview.mockResolvedValue({ previewId: null, files: [{ ...file, reason: "脱敏未通过", content: null }] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Claude Code/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /CLAUDE.md/ }));
    fireEvent.click(screen.getByRole("button", { name: /预览所选/ }));
    await screen.findByText("脱敏未通过");
    expect((screen.getByRole("button", { name: "确认连接" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回选择" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "default" } });
    expect(screen.queryByRole("checkbox", { name: /CLAUDE.md/ })).toBeNull();
    expect(mock.connect).not.toHaveBeenCalled();
  });
  it("切换到普通档案时，只预填该档案并允许取消 Git 摘要", async () => {
    mock.refresh.mockResolvedValue(connected);
    const store = mount();
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "default" } });
    const attach = await screen.findByRole("checkbox", { name: /附带当前工作区/ });
    fireEvent.click(attach);
    await screen.findByText(/sample.md/);
    fireEvent.click(attach);
    fireEvent.click(screen.getByRole("button", { name: "让助手先了解我" }));
    await screen.findByText("聊天");
    expect(store.get(newChatProfileAtom)).toBe("default");
    expect(store.get(composerPrefillAtom)?.text).not.toContain("sample.md");
  });
});
