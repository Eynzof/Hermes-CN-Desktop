// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { $pinnedBoards, $boardSlug, __setKanbanRestForTests, boardKey, boardsKey, logKey, taskKey } from "@/lib/kanban/api";
import { runtime } from "@/lib/runtime";
import { ConfirmProvider } from "@/lib/use-confirm";
import { BoardSwitcher } from "./board-switcher";

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  $boardSlug.set("");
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

it("R4 P0: importing a board evicts stale board/task/log caches for the imported slug", async () => {
  vi.spyOn(runtime, "isRemote").mockReturnValue(false);
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: { pickFiles: vi.fn().mockResolvedValue({ canceled: false, paths: ["/tmp/copy.tar.gz"] }) },
  });
  const restore = __setKanbanRestForTests(async <T,>(path: string, opts?: { method?: string }) => {
    if (path === "/boards/import" && opts?.method === "POST") {
      return {
        board: "copy",
        name: "重导入 C",
        renamed: false,
        requested_board: "copy",
        counts: { tasks: 1 },
        warnings: [],
      } as T;
    }
    if (path === "/boards") {
      return {
        boards: [
          { slug: "default", name: "默认看板" },
          { slug: "copy", name: "重导入 C" },
        ],
        current: "default",
      } as T;
    }
    return {} as T;
  });

  try {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
    client.setQueryData(boardsKey("local"), { boards: [{ slug: "default", name: "默认看板" }], current: "default" });
    client.setQueryData(boardKey("local", "copy", false), { columns: [{ name: "ready", tasks: [{ id: "t_1", title: "Copy B", status: "ready" }] }], tenants: [], assignees: [], latest_event_id: 1, now: 0 });
    client.setQueryData(taskKey("local", "copy", "t_1"), { task: { id: "t_1", title: "Copy B", status: "ready" }, comments: [], events: [], runs: [], links: { parents: [], children: [] } });
    client.setQueryData(logKey("local", "copy", "t_1"), { exists: true, content: "old log" });

    render(
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <BoardSwitcher />
        </ConfirmProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "看板：默认看板" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "导入…" }));

    await waitFor(() => expect($boardSlug.get()).toBe("copy"));
    expect(client.getQueryData(boardKey("local", "copy", false))).toBeUndefined();
    expect(client.getQueryData(taskKey("local", "copy", "t_1"))).toBeUndefined();
    expect(client.getQueryData(logKey("local", "copy", "t_1"))).toBeUndefined();
  } finally {
    restore();
  }
});

it("consumes Alt+Arrow on pinned board boundaries without navigating history", () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(boardsKey("local"), { boards: [{ slug: "default" }], current: "default" });
  const navigate = vi.fn();
  const previous = $pinnedBoards.get();
  $pinnedBoards.set(["default"]);
  window.addEventListener("keydown", navigate);
  try {
    const { container } = render(<QueryClientProvider client={client}><ConfirmProvider><BoardSwitcher /></ConfirmProvider></QueryClientProvider>);
    const tab = container.querySelector('[data-pinned-slug="default"]')!;
    expect(tab).toBeTruthy();
    for (const key of ["ArrowLeft", "ArrowRight"]) expect(fireEvent.keyDown(tab, { key, altKey: true })).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(tab, { key: "ArrowLeft", altKey: true, isComposing: true })).toBe(true);
  } finally {
    window.removeEventListener("keydown", navigate);
    $pinnedBoards.set(previous);
  }
});
