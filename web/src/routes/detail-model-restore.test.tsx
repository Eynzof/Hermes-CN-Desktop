// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { activeSessionIdAtom } from "@/stores/ui";
import { DetailRoute } from "./detail";

const { sessionQuery, catalog } = vi.hoisted(() => ({
  sessionQuery: vi.fn(),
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
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ getModelOptions: async () => catalog }) }));
vi.mock("@/components/chat/message-timeline", () => ({ MessageTimeline: () => null }));
vi.mock("@/components/chat/preview-rail/preview-rail", () => ({ PreviewRail: () => null }));

afterEach(cleanup);

function openConversation() {
  const id = "20261124_090000_123abc";
  const store = createStore();
  store.set(activeSessionIdAtom, id);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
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
  fireEvent.click(screen.getByRole("button", { name: /模型.*正在读取此对话的模型/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("正在读取此对话的模型…")).toBeTruthy();
  expect(within(dialog).queryByText("profile-default")).toBeNull();

  sessionQuery.mockReturnValue({ data: { model: "original", model_config: '{"model":"original","provider":"service-a"}' } });
  refresh();
  expect(screen.getByRole("button", { name: /模型.*original/ })).toBeTruthy();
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
