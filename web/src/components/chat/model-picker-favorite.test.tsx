// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { readFavoriteModels, toggleFavoriteModel } from "@/lib/favorite-models";
import { GooseComposer } from "./goose-composer";

afterEach(() => {
  cleanup();
  for (const key of readFavoriteModels()) {
    const at = key.lastIndexOf(":");
    toggleFavoriteModel(key.slice(0, at), key.slice(at + 1));
  }
});

const options = {
  providers: [
    { slug: "custom:a", name: "服务 A", authenticated: true, models: ["cedar", "maple"] },
    { slug: "custom:b", name: "服务 B", authenticated: true, models: ["cedar"] },
    { slug: "moa", name: "MoA", authenticated: true, models: ["trio"] },
  ],
} as ModelOptionsResult;

async function openPicker() {
  const select = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter>
    <GooseComposer initial="" submitShortcut="enter" onSend={vi.fn()}
      modelPicker={{ label: "初始模型", initialOptions: options, loadOptions: async () => options, onSelect: select }} />
  </MemoryRouter></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: /模型.*初始模型/ }));
  return { select, dialog: await screen.findByRole("dialog") };
}

it("收藏后移到最前面的「收藏」组，不会重复出现，也不会切换模型", async () => {
  const { dialog, select } = await openPicker();
  expect(within(dialog).queryByRole("group", { name: "收藏" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "收藏 服务 B 的 cedar" }));

  const group = within(dialog).getByRole("group", { name: "收藏" });
  expect(within(group).getAllByRole("option")).toHaveLength(1);
  expect(within(dialog).getAllByRole("option")[0].getAttribute("aria-label")).toBe("切换到 服务 B 的 cedar");
  // 同名模型在另一个服务商下不受影响，总数不变。
  expect(within(dialog).getAllByRole("option")).toHaveLength(4);
  expect(select).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole("button", { name: "取消收藏 服务 B 的 cedar" }));
  expect(within(dialog).queryByRole("group", { name: "收藏" })).toBeNull();
  expect(within(dialog).getAllByRole("option")).toHaveLength(4);
});

it("收藏会保留；服务商不可用时不显示，也不删记录", async () => {
  toggleFavoriteModel("custom:gone", "old");
  toggleFavoriteModel("moa", "trio");
  const { dialog } = await openPicker();
  const group = within(dialog).getByRole("group", { name: "收藏" });
  expect(within(group).getAllByRole("option").map((row) => row.getAttribute("aria-label"))).toEqual(["切换到 MoA 的 trio"]);
  expect(readFavoriteModels()).toEqual(["custom:gone:old", "moa:trio"]);
});
