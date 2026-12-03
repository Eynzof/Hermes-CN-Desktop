// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

const providerA = { slug: "custom:a", name: "服务 A", authenticated: true, models: ["model-a"] };
const providerB = { slug: "custom:b", name: "服务 B", authenticated: true, models: ["model-b"] };
const original = { providers: [providerA] } as ModelOptionsResult;
const updated = { providers: [providerA, providerB] } as ModelOptionsResult;
const selected = { provider: "custom:session", model: "session-override" };

function mountPicker(
  initial: ModelOptionsResult | null,
  loadOptions: () => Promise<ModelOptionsResult> = async () => original,
  onSelect = vi.fn(),
) {
  const send = vi.fn();
  const client = new QueryClient();
  const composer = (options: ModelOptionsResult | null) => (
    <QueryClientProvider client={client}><MemoryRouter>
      <GooseComposer initial="保留草稿" submitShortcut="ctrl-enter" onSend={send}
        modelPicker={{ selected, initialOptions: options, loadOptions, onSelect }} />
    </MemoryRouter></QueryClientProvider>
  );
  const { rerender } = render(composer(initial));
  fireEvent.click(screen.getByRole("button", { name: /模型.*session-override/ }));
  return { update: (options: ModelOptionsResult) => rerender(composer(options)), send };
}

const newModel = { name: "切换到 服务 B 的 model-b" };

it("目录更新后显示新增服务商且保留会话覆盖", async () => {
  const view = mountPicker(original);
  expect(screen.queryByRole("option", newModel)).toBeNull();
  view.update(updated);
  await screen.findByRole("option", newModel);
  expect(screen.getByRole("option", { name: /session-override/ }).getAttribute("aria-selected")).toBe("true");
});

it("先发出的加载晚于新目录返回时保留新目录", async () => {
  let finish!: (options: ModelOptionsResult) => void;
  const pending = new Promise<ModelOptionsResult>(resolve => { finish = resolve; });
  const load = vi.fn(() => pending);
  const view = mountPicker(null, load);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  view.update(updated);
  await screen.findByRole("option", newModel);
  await act(async () => { finish(original); await pending; });
  expect(screen.queryByRole("option", newModel)).toBeTruthy();
});

it("更新目录时已开始的模型切换与后续发送保持同一路由", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const select = vi.fn(() => pending);
  const view = mountPicker(original, undefined, select);
  fireEvent.click(screen.getByRole("option", { name: "切换到 服务 A 的 model-a" }));
  view.update(updated);
  await screen.findByRole("option", newModel);
  fireEvent.keyDown(screen.getByRole("combobox", { name: /搜索模型/ }), { key: "Enter", ctrlKey: true });
  expect(view.send).not.toHaveBeenCalled();
  await act(async () => { finish(); await pending; });
  expect(view.send).toHaveBeenCalledTimes(1);
  expect(view.send.mock.calls[0][0]).toMatchObject({ text: "保留草稿", modelSelection: { provider: "custom:a", model: "model-a" } });
});
