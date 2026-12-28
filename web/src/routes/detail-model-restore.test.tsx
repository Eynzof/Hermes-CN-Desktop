// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { pickedEffortsAtom } from "@/lib/reasoning-effort";
import { activeSessionIdAtom } from "@/stores/ui";
import { DetailRoute } from "./detail";

const { sessionQuery, catalog, resume, usage, submit } = vi.hoisted(() => ({
  sessionQuery: vi.fn(), resume: vi.fn(), usage: vi.fn(), submit: vi.fn(),
  catalog: { model: "profile-default", provider: "service-b", providers: [
    { slug: "service-a", name: "Service A", models: ["original"], authenticated: true },
    { slug: "service-b", name: "Service B", models: ["profile-default"], authenticated: true },
  ] },
}));
vi.mock("@/hooks/use-sessions", async (load) => ({
  ...await load<typeof import("@/hooks/use-sessions")>(), useSession: sessionQuery,
}));
vi.mock("@/hooks/use-model-options", () => ({ useModelOptions: () => ({ data: catalog }) }));
vi.mock("@/hooks/use-config", async (load) => ({
  ...await load<typeof import("@/hooks/use-config")>(), useModelInfo: () => ({ data: catalog }),
}));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ getModelOptions: async () => catalog, resumeSession: resume, getSessionUsage: usage, sendPrompt: submit }) }));
// Isolate connection/confirmation; delivery and replay have their own tests.
vi.mock("@/hooks/use-submit-recoverable-prompt", () => ({
  useSubmitRecoverablePrompt: () => async (target: { connect(): Promise<string> }) => submit(await target.connect()),
}));
vi.mock("@/components/chat/message-timeline", () => ({ MessageTimeline: () => null }));
vi.mock("@/components/chat/preview-rail/preview-rail", () => ({ PreviewRail: () => null }));

afterEach(() => { cleanup(); resume.mockReset(); usage.mockReset(); submit.mockReset(); });

function openConversation(seed?: (client: QueryClient, id: string, store: ReturnType<typeof createStore>) => void) {
  const id = "20261124_090000_123abc";
  const store = createStore();
  store.set(activeSessionIdAtom, id);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  seed?.(client, id, store);
  const tree = () => (
    <Provider store={store}><QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/tasks/${id}`]}>
        <Routes><Route path="/tasks/:taskId" element={<DetailRoute />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider></Provider>
  );
  const view = render(tree());
  return () => view.rerender(tree());
}

it("读取历史会话时，按钮和已打开的选择器一起从加载切换为原模型", async () => {
  sessionQuery.mockReturnValue({ data: undefined, isError: false });
  const refresh = openConversation();
  fireEvent.click(screen.getByRole("button", { name: /模型.*正在读取这个对话的模型/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("正在读取这个对话的模型…")).toBeTruthy();
  expect(within(dialog).queryByText("profile-default")).toBeNull();

  sessionQuery.mockReturnValue({ data: { model: "original", model_config: '{"model":"original","provider":"service-a"}' } });
  refresh();
  expect(screen.getByRole("button", { name: /模型.*original/, hidden: true })).toBeTruthy();
  const selection = await within(dialog).findByText("当前", { exact: true });
  expect(selection.closest("button")?.getAttribute("aria-label")).toBe("切换到 Service A 的 original");
});

it("历史详情读取失败时显示重试，其他服务的同名或默认模型均不会标记为当前", async () => {
  const refetch = vi.fn();
  sessionQuery.mockReturnValue({ data: undefined, isError: true, refetch });
  openConversation();
  fireEvent.click(screen.getByRole("button", { name: /模型.*读取对话模型失败/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "重新读取对话模型" }));
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(dialog.querySelector('[data-current="true"]')).toBeNull();
});

it("从历史列表首次进入即显示原模型，不借用其他档案或默认服务", async () => {
  sessionQuery.mockReturnValue({ data: undefined, isError: false });
  openConversation((client, id) => {
    client.setQueryData(["sessions", "other", 100, 0, "all"], { sessions: [{ id, model: "wrong-profile" }] });
    client.setQueryData(["sessions", "default", 100, 0, "all"], {
      sessions: [{ id: "different", model: "wrong-chat" }, { id, model: "original" }],
    });
  });
  const chip = screen.getByRole("button", { name: /模型.*original/ });
  fireEvent.click(chip);
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("当前对话").parentElement?.textContent).toBe("当前对话original");
  expect(dialog.querySelector('[data-current="true"]')).toBeNull();
});

it("直达历史会话后立刻连点发送，保留后来输入的草稿，原模型先于发送显示", async () => {
  const sid = "20261124_090000_123abc";
  let finishResume!: () => void;
  let finishSend!: () => void;
  usage.mockResolvedValue({ model: "original" });
  resume.mockImplementation(async (id: string) => {
    await new Promise<void>((done) => { finishResume = done; });
    return id;
  });
  submit.mockImplementation(async () => {
    expect(screen.getByRole("button", { name: /模型.*original/ })).toBeTruthy();
    await new Promise<void>((done) => { finishSend = done; });
  });
  sessionQuery.mockReturnValue({ data: undefined, isError: false });
  openConversation();
  const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
  fireEvent.change(editor, { target: { value: "first" } });
  const send = screen.getByRole("button", { name: "发送消息" });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(await screen.findByRole("button", { name: "正在确认这个对话的模型…" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /模型.*正在确认这个对话的模型/ })).toBeTruthy();
  expect(editor.value).toBe("first");
  fireEvent.change(editor, { target: { value: "next draft" } });
  await act(async () => finishResume());
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(resume).toHaveBeenCalledTimes(1);
  expect(resume.mock.calls[0][0]).toBe(sid);
  await act(async () => finishSend());
  expect(editor.value).toBe("next draft");
});

it("无法确认模型时阻止静默发送并保留重试入口，详情恢复后显示原模型", async () => {
  const refetch = vi.fn();
  sessionQuery.mockReturnValue({ data: undefined, isError: false, refetch });
  usage.mockRejectedValue(new Error("offline"));
  resume.mockImplementation(async (id: string) => id);
  const rerender = openConversation();
  const editor = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
  fireEvent.change(editor, { target: { value: "test" } });
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /模型.*无法确认模型/ })).toBeTruthy(), { timeout: 3500 });
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /模型.*无法确认模型/ }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "重新读取对话模型" }));
  expect(refetch).toHaveBeenCalledTimes(1);
  sessionQuery.mockReturnValue({ data: { model: "original" }, isError: false, refetch });
  rerender();
  expect(screen.getByRole("button", { name: /模型.*original/, hidden: true })).toBeTruthy();
});

it("思考强度显示这个对话自己的档位，不显示全局配置的", async () => {
  sessionQuery.mockReturnValue({ data: { model: "original", model_config: '{"model":"original","reasoning_config":{"enabled":true,"effort":"low"}}' } });
  openConversation((client) => {
    for (const key of [["config"], ["config", "default"]]) client.setQueryData(key, { agent: { reasoning_effort: "high" } });
  });
  expect(screen.getByTitle("思考强度：低")).toBeTruthy();
});

it("会话详情还没有时，先显示刚选的档位；别的对话选的不算", async () => {
  sessionQuery.mockReturnValue({ data: undefined, isError: false });
  openConversation((_client, id, store) => {
    store.set(pickedEffortsAtom, ["another-chat"], "max");
    store.set(pickedEffortsAtom, [id], "low");
  });
  expect(screen.getByTitle("思考强度：低")).toBeTruthy();
  expect(screen.queryByTitle("思考强度：最大")).toBeNull();
});
