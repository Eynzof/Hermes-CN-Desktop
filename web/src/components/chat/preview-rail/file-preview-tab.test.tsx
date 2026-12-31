// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { EditorView } from "@codemirror/view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LARGE_FILE_READONLY_BYTES } from "@/components/chat/code-editor";
import type { FilePreview, PreviewFileChangedPayload } from "@/lib/runtime";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { ConfirmProvider } from "@/lib/use-confirm";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import { FilePreviewTab } from "./file-preview-tab";

vi.mock("@/hooks/use-fs-list", () => ({
  useFsList: () => ({
    isLoading: false,
    isError: false,
    data: {
      entries: [
        { name: "app.ts", path: "/ws/app.ts", is_dir: false },
        { name: "notes.md", path: "/ws/notes.md", is_dir: false },
        { name: "main.rs", path: "/ws/main.rs", is_dir: false },
      ],
    },
  }),
}));

vi.mock("@/components/chat/markdown-renderer", () => ({
  MarkdownText: ({ text }: { text: string }) => (
    <div data-testid="markdown-rendered">{text}</div>
  ),
}));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type DesktopBridgeMock = {
  windowType: "tauri";
  request: ReturnType<typeof vi.fn>;
  registerWorkspacePreviewRoot: ReturnType<typeof vi.fn>;
  readWorkspaceFile: ReturnType<typeof vi.fn>;
  writeWorkspaceFile: ReturnType<typeof vi.fn>;
  watchPreviewFile: ReturnType<typeof vi.fn>;
  stopPreviewFileWatch: ReturnType<typeof vi.fn>;
  onPreviewFileChanged: ReturnType<typeof vi.fn>;
  openWorkspacePath: ReturnType<typeof vi.fn>;
  emitFileChanged: (payload: PreviewFileChangedPayload) => void;
};

function installBridge(
  files: Record<string, FilePreview>,
  overrides: Partial<DesktopBridgeMock> = {},
): DesktopBridgeMock {
  let changeHandler: ((payload: PreviewFileChangedPayload) => void) | null = null;
  const bridge: DesktopBridgeMock = {
    windowType: "tauri",
    request: vi.fn(),
    registerWorkspacePreviewRoot: vi.fn(async () => ({ baseUrl: "http://127.0.0.1:41000/w/test", nonce: "test" })),
    readWorkspaceFile: vi.fn(async ({ path }: { path: string }) => {
      const hit = files[path];
      if (!hit) throw new Error(`ENOENT: ${path}`);
      return { ...hit, sha256: "baseline" };
    }),
    writeWorkspaceFile: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      files[path] = {
        text: content,
        byteSize: content.length,
        binary: false,
        truncated: false,
      };
      return { path, sha256: "updated" };
    }),
    watchPreviewFile: vi.fn(async () => ({ watchId: "watch-1" })),
    stopPreviewFileWatch: vi.fn(async () => true),
    onPreviewFileChanged: vi.fn((handler: (payload: PreviewFileChangedPayload) => void) => {
      changeHandler = handler;
      return () => {
        if (changeHandler === handler) changeHandler = null;
      };
    }),
    openWorkspacePath: vi.fn(async () => ({ ok: true, status: 200, statusText: "OK", headers: {}, body: "" })),
    emitFileChanged: (payload) => {
      changeHandler?.(payload);
    },
    ...overrides,
  };
  (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = bridge;
  return bridge;
}

function renderTab(
  filePath: string | null,
  store = createStore(),
  onSelectFile = vi.fn(),
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>
          <FilePreviewTab
            sessionId="session"
            workspaceRoot="/ws"
            filePath={filePath}
            onSelectFile={onSelectFile}
          />
        </ConfirmProvider>
      </QueryClientProvider>
    </Provider>,
  );
  return { ...result, store, onSelectFile };
}

async function findMountedEditor(): Promise<HTMLElement> {
  const host = await screen.findByTestId("codemirror-editor");
  await waitFor(() => {
    expect(host.querySelector(".cm-content")).not.toBeNull();
  });
  return host;
}

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = ResizeObserverMock;
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;
  }
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  __resetUiStoreForTests();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  __resetUiStoreForTests();
  vi.useRealTimers();
});

describe("FilePreviewTab CodeMirror 6 upgrade", () => {
  it("renders CodeMirror 6 in read-only mode with language badge and remembers wrap preference", async () => {
    installBridge({
      "/ws/app.ts": { text: "const x = 1;\n", byteSize: 13, binary: false, truncated: false },
      "/ws/main.rs": { text: "fn main() {}\n", byteSize: 13, binary: false, truncated: false },
    });

    const { rerender, store, onSelectFile } = renderTab("/ws/app.ts");
    const host = await findMountedEditor();

    expect(host.getAttribute("data-editor-mode")).toBe("readonly");
    expect(screen.getByText("TypeScript")).toBeTruthy();
    // No legacy <textarea> rendered.
    expect(document.querySelector("textarea")).toBeNull();

    // Code files default to horizontal scroll (wrap=false).
    const wrapBtn = screen.getByRole("button", { name: "横向滚动" });
    expect(wrapBtn.getAttribute("aria-pressed")).toBe("false");
    expect(host.getAttribute("data-editor-wrap")).toBe("false");

    // Toggle to auto-wrap.
    fireEvent.click(wrapBtn);
    expect(screen.getByRole("button", { name: "自动换行" }).getAttribute("aria-pressed")).toBe("true");
    expect(host.getAttribute("data-editor-wrap")).toBe("true");
    expect(host.querySelector(".cm-content")?.classList.contains("cm-lineWrapping")).toBe(true);

    // Switch to another code file — preference is remembered!
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <ConfirmProvider>
            <FilePreviewTab sessionId="session" workspaceRoot="/ws" filePath="/ws/main.rs" onSelectFile={onSelectFile} />
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    );
    await waitFor(() => {
      expect(screen.getByText("Rust")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "自动换行" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("supports smooth Markdown preview / CodeMirror source toggle", async () => {
    installBridge({
      "/ws/notes.md": {
        text: "# Hello\n\nLong markdown paragraph.\n",
        byteSize: 34,
        binary: false,
        truncated: false,
      },
    });

    renderTab("/ws/notes.md");

    // Defaults to rendered Markdown preview.
    const rendered = await screen.findByTestId("markdown-rendered");
    expect(rendered.textContent).toContain("# Hello");
    expect(screen.queryByTestId("codemirror-editor")).toBeNull();

    // Switch smoothly to CodeMirror source view.
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    const editor = await findMountedEditor();
    expect(editor.getAttribute("data-editor-mode")).toBe("readonly");
    // Markdown defaults to soft-wrap ON.
    expect(editor.getAttribute("data-editor-wrap")).toBe("true");
    expect(editor.textContent).toContain("# Hello");

    // Switch back to rendered preview.
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    expect(await screen.findByTestId("markdown-rendered")).toBeTruthy();
    expect(screen.queryByTestId("codemirror-editor")).toBeNull();
  });

  it("tracks dirty state via previewEditorDirtyAtom, preserves CRLF on Mod-s save, and detects disk conflicts", async () => {
    const files: Record<string, FilePreview> = {
      "/ws/win.ts": {
        text: "const a = 1;\r\nconst b = 2;\r\n",
        byteSize: 28,
        binary: false,
        truncated: false,
      },
    };
    const bridge = installBridge(files);
    const { store } = renderTab("/ws/win.ts");

    await findMountedEditor();
    expect(store.get(previewEditorDirtyAtom)).toBe(false);

    // Enter edit mode.
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const editHost = await findMountedEditor();
    await waitFor(() => {
      expect(editHost.getAttribute("data-editor-mode")).toBe("edit");
    });

    const view = EditorView.findFromDOM(editHost.querySelector(".cm-editor") as HTMLElement);
    expect(view).not.toBeNull();

    // Edit line 2 inside CodeMirror.
    act(() => {
      const line2 = view!.state.doc.line(2);
      view!.dispatch({
        changes: { from: line2.from, to: line2.to, insert: "const b = 99;" },
      });
    });

    await waitFor(() => {
      expect(store.get(previewEditorDirtyAtom)).toBe(true);
    });
    expect(screen.getByText("● 未保存")).toBeTruthy();

    // Save with Mod-s (Ctrl+S in non-Mac jsdom, ⌘S on macOS) — CRLF must be preserved on disk!
    fireEvent.keyDown(view!.contentDOM, { key: "s", ctrlKey: true });

    await waitFor(() => {
      expect(bridge.writeWorkspaceFile).toHaveBeenCalledWith({
        path: "/ws/win.ts",
        grant: "test",
        expectedSha256: "baseline",
        content: "const a = 1;\r\nconst b = 99;\r\n",
      });
    });
    await waitFor(() => {
      expect(store.get(previewEditorDirtyAtom)).toBe(false);
    });

    // External disk modification creates a conflict on the next save instead of clobbering.
    files["/ws/win.ts"] = {
      text: "const a = 1;\r\nconst b = 777;\r\n",
      byteSize: 29,
      binary: false,
      truncated: false,
    };
    act(() => {
      view!.dispatch({
        changes: { from: 0, to: 5, insert: "let" },
      });
    });
    await waitFor(() => {
      expect(store.get(previewEditorDirtyAtom)).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("文件已在磁盘上发生变化")).toBeTruthy();
    // Write was NOT called a second time before user resolves the conflict.
    expect(bridge.writeWorkspaceFile).toHaveBeenCalledTimes(1);

    // User picks "覆盖保存" → force writes.
    fireEvent.click(screen.getByRole("button", { name: "覆盖保存" }));
    await waitFor(() => {
      expect(bridge.writeWorkspaceFile).toHaveBeenCalledTimes(2);
    });
  });

  it("protects binary files with read-only notice and external open/locate buttons", async () => {
    const bridge = installBridge({
      "/ws/archive.bin": {
        byteSize: 2048,
        binary: true,
        truncated: false,
      },
    });

    renderTab("/ws/archive.bin");

    expect(await screen.findByText("二进制文件（只读保护）")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(screen.queryByTestId("codemirror-editor")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "使用外部程序打开" }));
    expect(bridge.openWorkspacePath).toHaveBeenCalledWith({ path: "/ws/archive.bin" });

    fireEvent.click(screen.getByRole("button", { name: "打开所在目录" }));
    expect(bridge.openWorkspacePath).toHaveBeenCalledWith({ path: "/ws" });
  });

  it("protects non-UTF-8 files without showing mojibake by default and blocks editing even in opt-in lossy view", async () => {
    installBridge({
      "/ws/gbk.txt": {
        text: "hi\uFFFD\uFFFD",
        byteSize: 64,
        binary: false,
        truncated: false,
        lossyUtf8: true,
      },
    });

    renderTab("/ws/gbk.txt");

    // Default view shows protective card, never raw mojibake, and never an Edit button.
    expect(await screen.findByText("非 UTF-8 编码文件（只读保护）")).toBeTruthy();
    expect(screen.queryByTestId("codemirror-editor")).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();

    // Opt-in lossy view shows warning banner + read-only CodeMirror, still no Edit button.
    fireEvent.click(screen.getByRole("button", { name: "仍以有损只读模式查看" }));
    const editor = await screen.findByTestId("codemirror-editor");
    expect(editor.getAttribute("data-editor-mode")).toBe("readonly");
    expect(screen.getByText(/非 UTF-8 有损只读预览/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("automatically switches > 2MB files into read-only large-file protection mode", async () => {
    installBridge({
      "/ws/huge.log": {
        text: "line 1\nline 2\n",
        byteSize: LARGE_FILE_READONLY_BYTES + 1024 * 1024,
        binary: false,
        truncated: true,
      },
    });

    renderTab("/ws/huge.log");

    expect(await screen.findByText(/大文件只读保护/)).toBeTruthy();
    const editor = await screen.findByTestId("codemirror-editor");
    expect(editor.getAttribute("data-editor-mode")).toBe("readonly");
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("preserves image preview and zoom controls", async () => {
    installBridge({
      "/ws/diagram.png": {
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        byteSize: 128,
        binary: true,
        truncated: false,
      },
    });

    renderTab("/ws/diagram.png");

    const img = (await screen.findByAltText("diagram.png")) as HTMLImageElement;
    expect(img.src).toContain("data:image/png;base64");
    expect(screen.getByRole("button", { name: "适应" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "放大图片" }));
    expect(screen.getByRole("button", { name: "125%" })).toBeTruthy();
    expect(img.getAttribute("data-zoomed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "125%" }));
    expect(screen.getByRole("button", { name: "适应" })).toBeTruthy();
  });

  it("debounces 200ms live watcher notifications and refreshes read-only CodeMirror content", async () => {
    const files: Record<string, FilePreview> = {
      "/ws/live.ts": { text: "const v = 1;", byteSize: 12, binary: false, truncated: false },
    };
    const bridge = installBridge(files);

    renderTab("/ws/live.ts");
    const host = await findMountedEditor();
    expect(host.textContent).toContain("const v = 1;");
    expect(bridge.readWorkspaceFile).toHaveBeenCalledTimes(1);

    // Burst of 3 disk-change events within 200ms collapses into 1 re-read.
    files["/ws/live.ts"] = { text: "const v = 2;", byteSize: 12, binary: false, truncated: false };
    act(() => {
      bridge.emitFileChanged({ watchId: "watch-1", path: "/ws/live.ts" });
      bridge.emitFileChanged({ watchId: "watch-1", path: "/ws/live.ts" });
      bridge.emitFileChanged({ watchId: "watch-1", path: "/ws/live.ts" });
    });

    await waitFor(
      () => {
        expect(host.textContent).toContain("const v = 2;");
      },
      { timeout: 1000 },
    );
    expect(bridge.readWorkspaceFile).toHaveBeenCalledTimes(2);
  });

  it("enters edit mode on bare `e` when focused, ignores `e` in search input, and confirms discard on dirty file switch", async () => {
    installBridge({
      "/ws/app.ts": { text: "const x = 1;", byteSize: 12, binary: false, truncated: false },
      "/ws/main.rs": { text: "fn main() {}", byteSize: 12, binary: false, truncated: false },
    });
    const onSelectFile = vi.fn();
    const { store } = renderTab("/ws/app.ts", createStore(), onSelectFile);

    const host = await findMountedEditor();
    const content = host.querySelector(".cm-content") as HTMLElement;

    // Open search in read-only mode via Ctrl+F and type `e` inside the search input — must NOT enter edit mode.
    fireEvent.keyDown(host, { key: "f", ctrlKey: true });
    const searchInput = host.querySelector(".cm-search input") as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    searchInput.focus();
    fireEvent.keyDown(window, { key: "e" });
    expect(host.getAttribute("data-editor-mode")).toBe("readonly");

    // Focus the read-only code surface and press bare `e` — enters edit mode.
    content.focus();
    fireEvent.keyDown(window, { key: "e" });
    await waitFor(() => {
      expect(screen.getByTestId("codemirror-editor").getAttribute("data-editor-mode")).toBe("edit");
    });

    // Make the buffer dirty.
    const editHost = screen.getByTestId("codemirror-editor");
    const view = EditorView.findFromDOM(editHost.querySelector(".cm-editor") as HTMLElement)!;
    act(() => {
      view.dispatch({ changes: { from: 0, to: 5, insert: "let" } });
    });
    await waitFor(() => {
      expect(store.get(previewEditorDirtyAtom)).toBe(true);
    });

    // Clicking another file in the directory list prompts discard confirmation before switching.
    fireEvent.click(screen.getByRole("button", { name: "main.rs" }));
    expect(await screen.findByText("放弃未保存的修改")).toBeTruthy();
    expect(onSelectFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => {
      expect(onSelectFile).toHaveBeenCalledWith("/ws/main.rs");
    });
  });

  it("RC1-P1-04: keeps fileMeta single-line and action controls invariant when toggling Markdown/CSV preview <-> source by placing wrap toggle in dedicated code toolbar", async () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/preview-rail/preview-rail.module.css"),
      "utf8",
    );
    expect(css).toMatch(/\.fileMeta\s*\{[^}]*flex-wrap:\s*nowrap;/s);

    installBridge({
      "/ws/notes.md": {
        text: "# Heading\n\nParagraph text.\n",
        byteSize: 28,
        binary: false,
        truncated: false,
      },
      "/ws/metrics.csv": {
        text: "name,value\nalpha,10\nbeta,20\n",
        byteSize: 28,
        binary: false,
        truncated: false,
      },
    });

    // 1. Markdown: preview <-> source keeps fileMetaActions children identical and mounts wrap in file-code-toolbar
    const mdView = renderTab("/ws/notes.md");
    await screen.findByTestId("markdown-rendered");
    const mdMeta = screen.getByTestId("file-meta-bar");
    const mdActions = screen.getByTestId("file-meta-actions");
    const mdButtonsBefore = Array.from(mdActions.querySelectorAll("button")).map((b) => b.textContent);
    expect(screen.queryByTestId("file-code-toolbar")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    await findMountedEditor();
    const mdButtonsAfter = Array.from(mdActions.querySelectorAll("button")).map((b) => b.textContent);
    expect(mdButtonsAfter).toEqual(mdButtonsBefore);
    const mdCodeToolbar = screen.getByTestId("file-code-toolbar");
    expect(mdMeta.contains(mdCodeToolbar)).toBe(false);
    expect(mdCodeToolbar.contains(screen.getByRole("button", { name: "自动换行" }))).toBe(true);
    mdView.unmount();

    // 2. CSV: 表格 <-> 源码 keeps fileMetaActions children identical and mounts wrap in file-code-toolbar
    const csvView = renderTab("/ws/metrics.csv");
    const csvSourceBtn = await screen.findByRole("button", { name: "源码" });
    const csvMeta = screen.getByTestId("file-meta-bar");
    const csvActions = screen.getByTestId("file-meta-actions");
    const csvButtonsBefore = Array.from(csvActions.querySelectorAll("button")).map((b) => b.textContent);
    expect(screen.queryByTestId("file-code-toolbar")).toBeNull();

    fireEvent.click(csvSourceBtn);
    await findMountedEditor();
    const csvButtonsAfter = Array.from(csvActions.querySelectorAll("button")).map((b) => b.textContent);
    expect(csvButtonsAfter).toEqual(csvButtonsBefore);
    const csvCodeToolbar = screen.getByTestId("file-code-toolbar");
    expect(csvMeta.contains(csvCodeToolbar)).toBe(false);
    expect(csvCodeToolbar.contains(screen.getByRole("button", { name: /^(自动换行|横向滚动)$/ }))).toBe(true);
    csvView.unmount();
  });

  it("RC1-P2-03: renders platform-specific Save shortcut tooltip (⌘S on macOS, Ctrl+S on Windows)", async () => {
    const platformDesc = Object.getOwnPropertyDescriptor(navigator, "platform");
    const uaDesc = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const setHost = (platform: string, userAgent: string) => {
      Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
    };

    installBridge({
      "/ws/app.ts": { text: "const x = 1;\n", byteSize: 13, binary: false, truncated: false },
    });

    try {
      setHost("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macView = renderTab("/ws/app.ts");
      await findMountedEditor();
      fireEvent.click(screen.getByRole("button", { name: "编辑" }));
      expect(screen.getByRole("button", { name: "保存" }).getAttribute("title")).toBe("保存（⌘S）");
      macView.unmount();

      setHost("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      const winView = renderTab("/ws/app.ts");
      await findMountedEditor();
      fireEvent.click(screen.getByRole("button", { name: "编辑" }));
      const saveTitle = screen.getByRole("button", { name: "保存" }).getAttribute("title") ?? "";
      expect(saveTitle).toBe("保存（Ctrl+S）");
      expect(saveTitle).not.toContain("⌘");
      winView.unmount();
    } finally {
      if (platformDesc) Object.defineProperty(navigator, "platform", platformDesc);
      if (uaDesc) Object.defineProperty(navigator, "userAgent", uaDesc);
    }
  });
});
