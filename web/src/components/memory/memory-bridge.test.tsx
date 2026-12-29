// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composerPrefillAtom } from "@/stores/panel";
import { newChatProfileAtom } from "@/lib/session-profile";
import { MemoryBridgeHint, MemoryBridgeSync } from "./memory-bridge-hint";
import { MemoryBridgePage } from "./memory-bridge";

const mock = vi.hoisted(() => ({
  managed: true,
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
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "default" }, { name: "chief-of-staff" }] }),
}));
vi.mock("@/lib/runtime", () => ({ runtime: { platform: "tauri", isManaged: () => mock.managed } }));
vi.mock("@/lib/workspaces", () => ({ readWorkspacePath: () => "/repo" }));
vi.mock("@/lib/ui-store", async (load) => ({
  ...(await load<typeof import("@/lib/ui-store")>()),
  readUiValue: (_key: string, fallback: unknown) => fallback,
  writeUiValue: vi.fn(),
}));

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
    await screen.findByText(/克隆/);
    expect(mock.connect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "清除孤立镜像" }));
    await waitFor(() => expect(mock.disconnect).toHaveBeenCalledWith("chief-of-staff"));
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
        <MemoryBridgeSync />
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
