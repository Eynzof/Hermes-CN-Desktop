// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { FilePreviewTab } from "./file-preview-tab";

const mocks = vi.hoisted(() => ({
  refetch: vi.fn(),
  deleteJSON: vi.fn(),
  entries: [
    { name: "docs", path: "/ws/docs", is_dir: true },
    { name: "app.ts", path: "/ws/app.ts", is_dir: false },
  ],
}));

vi.mock("@/hooks/use-fs-list", () => ({
  useFsList: () => ({
    isLoading: false,
    isError: false,
    refetch: mocks.refetch,
    data: { entries: mocks.entries },
  }),
}));

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transport")>()),
  deleteJSON: (...args: unknown[]) => mocks.deleteJSON(...args),
}));

vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => <div>{text}</div>,
}));

const openWorkspacePath = vi.fn();
const revealInFileManager = vi.fn();
const writeText = vi.fn();

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as unknown as DOMRectList;
  }
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  mocks.refetch.mockReset().mockResolvedValue({});
  mocks.deleteJSON.mockReset().mockResolvedValue({ ok: true });
  openWorkspacePath.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: {},
    body: "",
  });
  revealInFileManager.mockReset().mockResolvedValue(undefined);
  writeText.mockReset().mockResolvedValue(undefined);

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
  };
  (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
    readWorkspaceFile: vi.fn().mockResolvedValue({
      text: "export const a = 1;\n",
      byteSize: 20,
      binary: false,
      truncated: false,
    }),
    watchPreviewFile: vi.fn().mockResolvedValue({ watchId: "w-1" }),
    stopPreviewFileWatch: vi.fn().mockResolvedValue(true),
    onPreviewFileChanged: vi.fn(() => () => {}),
    openWorkspacePath,
    revealInFileManager,
  };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
});

function renderTab(filePath: string | null = "/ws/app.ts", onSelectFile = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <Provider store={createStore()}>
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <FilePreviewTab workspaceRoot="/ws" filePath={filePath} onSelectFile={onSelectFile} />
        </ConfirmProvider>
      </QueryClientProvider>
    </Provider>,
  );
  return { ...result, onSelectFile, qc };
}

describe("FilePreviewTab context menu (#535 + #446)", () => {
  it("opens context menu on right-click and supports open default, reveal in file manager, and copy path", async () => {
    renderTab("/ws/app.ts");
    const rowBtn = screen.getByRole("button", { name: "app.ts" });

    fireEvent.contextMenu(rowBtn, { clientX: 120, clientY: 160 });
    const menu = await screen.findByRole("menu");

    fireEvent.click(within(menu).getByRole("menuitem", { name: "用默认程序打开" }));
    await waitFor(() => expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/ws/app.ts" }));

    // Also accessible via auxiliary more-actions button for keyboard/non-mouse users.
    fireEvent.click(screen.getByRole("button", { name: "更多操作：app.ts" }));
    const menu2 = await screen.findByRole("menu");
    fireEvent.click(within(menu2).getByRole("menuitem", { name: /在.*显示/ }));
    await waitFor(() => expect(revealInFileManager).toHaveBeenCalledWith("/ws/app.ts"));

    fireEvent.contextMenu(rowBtn, { clientX: 120, clientY: 160 });
    const menu3 = await screen.findByRole("menu");
    fireEvent.click(within(menu3).getByRole("menuitem", { name: "复制路径" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("/ws/app.ts"));
  });

  it("requires useConfirm() before deleting a file, refreshes list, and clears active preview selection", async () => {
    const onSelectFile = vi.fn();
    renderTab("/ws/app.ts", onSelectFile);

    fireEvent.contextMenu(screen.getByRole("button", { name: "app.ts" }), {
      clientX: 120,
      clientY: 160,
    });
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "删除" }));

    // Confirm dialog must appear before calling DELETE /api/files.
    expect(await screen.findByText("删除文件")).toBeTruthy();
    expect(mocks.deleteJSON).not.toHaveBeenCalled();

    // Cancel first -> nothing deleted.
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(mocks.deleteJSON).not.toHaveBeenCalled();

    // Open menu again and confirm deletion.
    fireEvent.contextMenu(screen.getByRole("button", { name: "app.ts" }), {
      clientX: 120,
      clientY: 160,
    });
    const menuAgain = await screen.findByRole("menu");
    fireEvent.click(within(menuAgain).getByRole("menuitem", { name: "删除" }));
    expect(await screen.findByText("删除文件")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(mocks.deleteJSON).toHaveBeenCalledWith(
        "/api/files",
        { path: "/ws/app.ts", recursive: false },
        expect.anything(),
      ),
    );
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
    expect(onSelectFile).toHaveBeenCalledWith(null);
  });

  it("disables local-only open/reveal/delete actions honestly in Remote/Webapp mode while keeping copy path", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "remote",
      backendReady: true,
    };
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;

    renderTab(null);
    fireEvent.contextMenu(screen.getByRole("button", { name: "docs" }), {
      clientX: 100,
      clientY: 100,
    });

    const menu = await screen.findByRole("menu");
    const openItem = within(menu).getByRole("menuitem", { name: /用默认程序打开/ }) as HTMLButtonElement;
    const revealItem = within(menu).getByRole("menuitem", { name: /显示/ }) as HTMLButtonElement;
    const deleteItem = within(menu).getByRole("menuitem", { name: /删除/ }) as HTMLButtonElement;
    const copyItem = within(menu).getByRole("menuitem", { name: "复制路径" }) as HTMLButtonElement;

    expect(openItem.disabled).toBe(true);
    expect(revealItem.disabled).toBe(true);
    expect(deleteItem.disabled).toBe(true);
    expect(copyItem.disabled).toBe(false);

    fireEvent.click(copyItem);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("/ws/docs"));
    expect(mocks.deleteJSON).not.toHaveBeenCalled();
  });

  it("deletes directories with recursive: true after confirmation and closes menu on Escape", async () => {
    const onSelectFile = vi.fn();
    renderTab("/ws/docs/readme.md", onSelectFile);

    const dirBtn = screen.getByRole("button", { name: "docs" });
    fireEvent.contextMenu(dirBtn, { clientX: 80, clientY: 90 });
    expect(await screen.findByRole("menu")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    fireEvent.contextMenu(dirBtn, { clientX: 80, clientY: 90 });
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "删除" }));
    expect(await screen.findByText("删除文件夹")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));

    await waitFor(() =>
      expect(mocks.deleteJSON).toHaveBeenCalledWith(
        "/api/files",
        { path: "/ws/docs", recursive: true },
        expect.anything(),
      ),
    );
    // Clearing selection because the previewed file was inside the deleted directory.
    expect(onSelectFile).toHaveBeenCalledWith(null);
  });
});
