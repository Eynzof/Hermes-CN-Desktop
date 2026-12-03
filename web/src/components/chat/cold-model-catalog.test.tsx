// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import type { ComposerModelPickerProps } from "./composer-types";
import { GooseComposer } from "./goose-composer";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const ordinary = { provider: "deepseek", model: "deepseek-chat" };
const retired = { provider: "opencode-free", model: "laguna-s-2.1-free" };

function openComposer(picker: ComposerModelPickerProps) {
  const send = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <GooseComposer initial="用当前模型发送" onSend={send} modelPicker={picker} />
  </MemoryRouter></QueryClientProvider>);
  return send;
}

it("模型目录在后台等待或报错时，普通默认模型仍立即发送一次", async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  const loadOptions = vi.fn(() => new Promise<never>((_, fail) => { reject = fail; }));
  const send = openComposer({ label: ordinary.model, defaultSelection: ordinary, loadOptions });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(loadOptions).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); reject(new Error("目录离线")); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ text: "用当前模型发送", modelSelection: undefined });
});

it("显式选择的模型随消息一起发送", () => {
  const send = openComposer({ selected: ordinary, loadOptions: () => new Promise<ModelOptionsResult>(() => {}) });
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  expect(send.mock.calls[0][0].modelSelection).toEqual(ordinary);
});

it("已保存的退役服务必须等目录确认，不能套用其他服务的默认模型", async () => {
  let resolve!: (value: ModelOptionsResult) => void;
  const loadOptions = () => new Promise<ModelOptionsResult>(done => { resolve = done; });
  const send = openComposer({ defaultSelection: retired, loadOptions });
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  expect(send).not.toHaveBeenCalled();
  await act(async () => { resolve({ provider: ordinary.provider, model: ordinary.model, providers: [] }); });
  expect(send).not.toHaveBeenCalled();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("用当前模型发送");
  expect(screen.getByText("当前内核未提供已保存的 OpenCode Free 免费服务。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "发送消息" })).toHaveProperty("disabled", true);
});

it("查询未知模型时修改草稿会保留新文字并提示重发", async () => {
  let resolve!: (value: ModelOptionsResult) => void;
  const loadOptions = () => new Promise<ModelOptionsResult>(done => { resolve = done; });
  const send = openComposer({ loadOptions });
  fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
  const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(textbox, { target: { value: "修改后的草稿" } });
  await act(async () => { resolve({ ...ordinary, providers: [] }); });
  expect(send).not.toHaveBeenCalled();
  expect(textbox.value).toBe("修改后的草稿");
  expect(screen.getByText("草稿或模型已更改，请确认后重新发送。")).toBeTruthy();
});

it("无法核实退役默认服务时保留消息", async () => {
  const send = openComposer({ defaultSelection: retired, loadOptions: async () => { throw new Error("目录离线"); } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "发送消息" })); });
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText("无法确认当前模型，请重试或选择其他模型。")).toBeTruthy();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("用当前模型发送");
});
