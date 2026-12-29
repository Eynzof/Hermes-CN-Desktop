// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { boardsKey } from "@/lib/kanban/api";
import { runtime } from "@/lib/runtime";
import { ConfirmProvider } from "@/lib/use-confirm";
import { BoardSwitcher } from "./board-switcher";

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  vi.restoreAllMocks();
});

it.each([true, false])("gates file operations when remote=%s", async (remote) => {
  vi.spyOn(runtime, "isRemote").mockReturnValue(remote);
  const pick = vi.fn().mockResolvedValue({ canceled: true });
  Object.defineProperty(window, "hermesDesktop", { configurable: true, value: { pickFiles: pick, pickDirectory: pick } });
  const client = new QueryClient();
  client.setQueryData(boardsKey("local"), { boards: [{ slug: "default" }], current: "default" });
  render(<QueryClientProvider client={client}><ConfirmProvider><BoardSwitcher /></ConfirmProvider></QueryClientProvider>);
  const trigger = screen.getByRole("button", { name: "看板：default" });
  for (const name of ["导出…", "导入…"]) {
    if (!screen.queryByRole("menu")) fireEvent.click(trigger);
    const item = await screen.findByRole<HTMLButtonElement>("menuitem", { name });
    expect(item.disabled).toBe(remote);
    expect(!!screen.queryByText(/远程连接.*导入.*导出/)).toBe(remote);
    fireEvent.click(item);
  }
  expect(pick).toHaveBeenCalledTimes(remote ? 0 : 2);
});
