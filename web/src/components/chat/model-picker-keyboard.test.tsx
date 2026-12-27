// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

const options = {
  providers: [{ slug: "custom-a", name: "服务 A", authenticated: true, models: ["trial/cedar", "trial/maple"] }],
} as ModelOptionsResult;

async function openPicker(select = vi.fn()) {
  const send = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <GooseComposer initial="保留草稿" submitShortcut="ctrl-enter" onSend={send}
      modelPicker={{ label: "初始模型", initialOptions: options, loadOptions: async () => options, onSelect: select }} />
  </MemoryRouter></QueryClientProvider>);
  const composer = screen.getByRole("textbox", { name: "输入消息" });
  const trigger = screen.getByRole("button", { name: /模型.*初始模型/ });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog");
  const search = within(dialog).getByLabelText("搜索模型、服务商或能力");
  await waitFor(() => expect(document.activeElement).toBe(search));
  return { dialog, search, select, send, composer };
}

it("从搜索框用方向键选模型，回车确认后可直接发送草稿", async () => {
  const { dialog, search, select, send, composer } = await openPicker();
  fireEvent.change(search, { target: { value: "trial/" } });
  expect(search.getAttribute("role")).toBe("combobox");
  const list = within(dialog).getByRole("listbox");
  const options = within(list).getAllByRole("option");
  expect(options).toHaveLength(2);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(search.getAttribute("aria-activedescendant")).toBe(options[1].id);
  fireEvent.keyDown(search, { key: "ArrowUp" });
  expect(search.getAttribute("aria-activedescendant")).toBe(options[0].id);
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "trial/maple" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await waitFor(() => expect(document.activeElement).toBe(composer));
  expect(select).toHaveBeenCalledTimes(1);
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ model: "trial/maple", provider: "custom-a" }));
  fireEvent.keyDown(composer, { key: "Enter", ctrlKey: true });
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0]?.[0]).toMatchObject({ text: "保留草稿", modelSelection: { model: "trial/maple", provider: "custom-a" } });
});

it("Escape 返回输入框并保留模型和草稿", async () => {
  const { search, composer, select, send } = await openPicker();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(composer);
  expect((composer as HTMLTextAreaElement).value).toBe("保留草稿");
  expect(select).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each(["成功", "失败"])("切换确认%s时处理紧接着按下的发送快捷键", async (outcome) => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const response = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  const { search, select, send, composer } = await openPicker(vi.fn(() => response));
  fireEvent.change(search, { target: { value: "trial/maple" } });
  fireEvent.keyDown(search, { key: "Enter", keyCode: 229 });
  expect(select).not.toHaveBeenCalled();
  act(() => {
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.keyDown(search, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(search, { key: "Enter", ctrlKey: true, repeat: true });
  });
  expect(select).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  if (outcome === "成功") {
    resolve();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toMatchObject({ modelSelection: { model: "trial/maple" } });
  } else {
    reject(new Error("模型切换失败"));
    await screen.findByRole("alert");
    expect(send).not.toHaveBeenCalled();
    expect((composer as HTMLTextAreaElement).value).toBe("保留草稿");
  }
});
