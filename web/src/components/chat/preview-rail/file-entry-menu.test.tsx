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
    { name: "Demo.app", path: "/ws/Demo.app", is_dir: true },
    { name: "app.ts", path: "/ws/app.ts", is_dir: false },
    { name: "run.command", path: "/ws/run.command", is_dir: false },
    { name: "setup.exe", path: "/ws/setup.exe", is_dir: false },
    { name: "shortcut.lnk", path: "/ws/shortcut.lnk", is_dir: false },
    { name: "deploy.sh", path: "/ws/deploy.sh", is_dir: false },
    { name: "panel.prefPane", path: "/ws/panel.prefPane", is_dir: true },
    { name: "tool.jar", path: "/ws/tool.jar", is_dir: false },
    { name: "installer.run", path: "/ws/installer.run", is_dir: false },
    { name: "space.txt ", path: "/ws/space.txt ", is_dir: false },
    { name: "ctrl.txt", path: "/ws/ctrl\ntxt", is_dir: false },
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
  it("opens context menu with safe non-destructive actions only (no delete) and supports open, reveal, copy path, copy name", async () => {
    renderTab("/ws/app.ts");
    const rowBtn = screen.getByRole("button", { name: "app.ts" });

    fireEvent.contextMenu(rowBtn, { clientX: 120, clientY: 160 });
    const menu = await screen.findByRole("menu");

    // Permanent delete must NOT be exposed in this PR.
    expect(within(menu).queryByRole("menuitem", { name: /删除/ })).toBeNull();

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

    fireEvent.contextMenu(rowBtn, { clientX: 120, clientY: 160 });
    const menu4 = await screen.findByRole("menu");
    fireEvent.click(within(menu4).getByRole("menuitem", { name: "复制文件名" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("app.ts"));

    expect(mocks.deleteJSON).not.toHaveBeenCalled();
  });

  it("blocks openWorkspacePath for directories, app bundles, executables, and whitespace/control-char paths while keeping reveal/copy", async () => {
    renderTab(null);

    const blockedEntries = [
      { label: "docs", path: "/ws/docs", canReveal: true },
      { label: "Demo.app", path: "/ws/Demo.app", canReveal: true },
      { label: "run.command", path: "/ws/run.command", canReveal: true },
      { label: "setup.exe", path: "/ws/setup.exe", canReveal: true },
      { label: "shortcut.lnk", path: "/ws/shortcut.lnk", canReveal: true },
      { label: "deploy.sh", path: "/ws/deploy.sh", canReveal: true },
      { label: "panel.prefPane", path: "/ws/panel.prefPane", canReveal: true },
      { label: "tool.jar", path: "/ws/tool.jar", canReveal: true },
      { label: "installer.run", path: "/ws/installer.run", canReveal: true },
      { label: "space.txt", path: "/ws/space.txt ", canReveal: true },
      { label: "ctrl.txt", path: "/ws/ctrl\ntxt", canReveal: false },
    ];

    for (const item of blockedEntries) {
      openWorkspacePath.mockClear();
      revealInFileManager.mockClear();

      const row = screen.getByTitle(item.path, { normalizer: (text) => text });
      fireEvent.contextMenu(row, { clientX: 100, clientY: 120 });
      const menu = await screen.findByRole("menu");

      expect(within(menu).queryByRole("menuitem", { name: /删除/ })).toBeNull();
      const openItem = within(menu).getByRole("menuitem", { name: /用默认程序打开/ }) as HTMLButtonElement;
      expect(openItem.disabled, `${item.label} must disable default open`).toBe(true);
      fireEvent.click(openItem);
      expect(openWorkspacePath, `${item.label} must never call openWorkspacePath`).not.toHaveBeenCalled();

      const revealItem = within(menu).getByRole("menuitem", { name: /显示/ }) as HTMLButtonElement;
      if (item.canReveal) {
        expect(revealItem.disabled, `${item.label} should allow reveal`).toBe(false);
        fireEvent.click(revealItem);
        await waitFor(() => expect(revealInFileManager).toHaveBeenCalledWith(item.path));
      } else {
        expect(revealItem.disabled, `${item.label} with control chars must fail closed`).toBe(true);
        fireEvent.keyDown(window, { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      }
      expect(openWorkspacePath).not.toHaveBeenCalled();
    }
  });

  it("disables local-only open/reveal actions honestly in Remote/Webapp mode while keeping copy path and copy name", async () => {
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
    expect(within(menu).queryByRole("menuitem", { name: /删除/ })).toBeNull();
    const openItem = within(menu).getByRole("menuitem", { name: /用默认程序打开/ }) as HTMLButtonElement;
    const revealItem = within(menu).getByRole("menuitem", { name: /显示/ }) as HTMLButtonElement;
    const copyPathItem = within(menu).getByRole("menuitem", { name: "复制路径" }) as HTMLButtonElement;
    const copyNameItem = within(menu).getByRole("menuitem", { name: "复制文件名" }) as HTMLButtonElement;

    expect(openItem.disabled).toBe(true);
    expect(revealItem.disabled).toBe(true);
    expect(copyPathItem.disabled).toBe(false);
    expect(copyNameItem.disabled).toBe(false);

    fireEvent.click(copyPathItem);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("/ws/docs"));

    fireEvent.contextMenu(screen.getByRole("button", { name: "docs" }), {
      clientX: 100,
      clientY: 100,
    });
    const menu2 = await screen.findByRole("menu");
    fireEvent.click(within(menu2).getByRole("menuitem", { name: "复制文件名" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("docs"));
    expect(mocks.deleteJSON).not.toHaveBeenCalled();
  });

  it("closes context menu on Escape without mutating selection", async () => {
    const onSelectFile = vi.fn();
    renderTab("/ws/docs/readme.md", onSelectFile);

    const dirBtn = screen.getByRole("button", { name: "docs" });
    fireEvent.contextMenu(dirBtn, { clientX: 80, clientY: 90 });
    expect(await screen.findByRole("menu")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(onSelectFile).not.toHaveBeenCalled();
    expect(mocks.deleteJSON).not.toHaveBeenCalled();
  });
});
