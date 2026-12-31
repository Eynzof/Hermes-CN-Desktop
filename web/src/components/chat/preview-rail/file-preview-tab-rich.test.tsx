// @vitest-environment jsdom
import JSZip from "jszip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetDesktopPreviewBridgeForTests,
  __setPreviewInvokeForTests,
} from "@/lib/desktop-preview-bridge";
import type { FilePreview, PreviewFileChangedPayload } from "@/lib/runtime";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { ConfirmProvider } from "@/lib/use-confirm";
import { FilePreviewTab } from "./file-preview-tab";

vi.mock("@/hooks/use-fs-list", () => ({
  useFsList: () => ({
    isLoading: false,
    isError: false,
    data: { entries: [] },
  }),
}));

vi.mock("mammoth", () => ({
  default: {
    convertToHtml: vi.fn(async () => ({
      value: "<h2>项目计划</h2><p>正文内容</p><script>alert(1)</script>",
      messages: [],
    })),
  },
  convertToHtml: vi.fn(async () => ({
    value: "<h2>项目计划</h2><p>正文内容</p><script>alert(1)</script>",
    messages: [],
  })),
}));

vi.mock("@streamdown/mermaid", () => ({
  createMermaidPlugin: () => ({
    name: "mermaid",
    type: "diagram",
    language: "mermaid",
    getMermaid: () => ({
      initialize: () => {},
      render: async (_id: string, source: string) => ({
        svg: `<svg data-testid="rendered-mermaid-svg"><text>${source.slice(0, 20)}</text></svg>`,
      }),
    }),
  }),
}));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

async function makeMinimalXlsxDataUrl(): Promise<string> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
    </Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>预算汇总</t></is></c></row></sheetData>
    </worksheet>`,
  );
  const buf = await zip.generateAsync({ type: "arraybuffer" });
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${bytesToBase64(buf)}`;
}

function installWorkspaceBridge(
  files: Record<string, FilePreview>,
  dataUrls: Record<string, string> = {},
) {
  let changeHandler: ((payload: PreviewFileChangedPayload) => void) | null = null;
  const openWorkspacePath = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: {},
    body: "",
  }));
  const watchPreviewFile = vi.fn(async () => ({ watchId: "w-1" }));
  const stopPreviewFileWatch = vi.fn(async () => true);
  (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
    readWorkspaceFile: vi.fn(async ({ path }: { path: string }) => {
      const hit = files[path];
      if (!hit) throw new Error(`ENOENT: ${path}`);
      return { ...hit };
    }),
    readWorkspaceFileBytes: vi.fn(async ({ path }: { path: string }) => {
      const hit = dataUrls[path];
      if (!hit) throw new Error(`No dataUrl for ${path}`);
      return Uint8Array.from(atob(hit.split(",")[1]!), (c) => c.charCodeAt(0)).buffer;
    }),
    watchPreviewFile,
    stopPreviewFileWatch,
    onPreviewFileChanged: vi.fn((handler: (payload: PreviewFileChangedPayload) => void) => {
      changeHandler = handler;
      return () => {
        if (changeHandler === handler) changeHandler = null;
      };
    }),
    openWorkspacePath,
  };
  return {
    openWorkspacePath,
    watchPreviewFile,
    stopPreviewFileWatch,
    emitFileChanged: (payload: PreviewFileChangedPayload) => {
      changeHandler?.(payload);
    },
  };
}

function renderFileTab(filePath: string) {
  const store = createStore();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <Provider store={store}>
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <FilePreviewTab
            sessionId="session"
            workspaceRoot="/ws"
            filePath={filePath}
            onSelectFile={vi.fn()}
          />
        </ConfirmProvider>
      </QueryClientProvider>
    </Provider>,
  );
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
  __resetDesktopPreviewBridgeForTests();
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  __setPreviewInvokeForTests(vi.fn(async (cmd: string) => {
    if (cmd === "register_workspace_preview_root") {
      return { baseUrl: "http://127.0.0.1:49999/w/deadbeef00112233", nonce: "deadbeef00112233" };
    }
    if (cmd === "read_tabular_preview") {
      return {
        encoding: "GB18030",
        delimiter: ",",
        headers: ["商品", "数量"],
        rows: [["键盘", "12"]],
        totalRows: 1,
        truncated: false,
        columnCount: 2,
      };
    }
    return null;
  }));
});

afterEach(() => {
  cleanup();
  __resetDesktopPreviewBridgeForTests();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  __resetUiStoreForTests();
  vi.restoreAllMocks();
});

describe("FilePreviewTab rich workspace file preview (H279b Phase 1)", () => {
  it("renders .html with Preview / Source toggle using workspace loopback sandbox URL", async () => {
    installWorkspaceBridge({
      "/ws/index.html": {
        text: "<!doctype html><html><body><h1>本地网页</h1></body></html>",
        byteSize: 58,
        binary: false,
        truncated: false,
      },
    });

    renderFileTab("/ws/index.html");
    const iframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    await waitFor(() => {
      expect(iframe.src).toContain("http://127.0.0.1:49999/w/deadbeef00112233/index.html");
    });

    // Switch to source view
    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    expect(await screen.findByTestId("codemirror-editor")).toBeTruthy();
  });

  it("renders .pdf via loopback Range URL in PdfRenderer instead of ProtectedFileCard", async () => {
    installWorkspaceBridge({
      "/ws/spec.pdf": { byteSize: 4096, binary: true, truncated: false },
    });

    renderFileTab("/ws/spec.pdf");
    const pdfIframe = (await screen.findByTestId("artifact-pdf-iframe")) as HTMLIFrameElement;
    expect(pdfIframe.src).toContain("http://127.0.0.1:49999/w/deadbeef00112233/spec.pdf");
    expect(screen.queryByText("二进制文件（只读保护）")).toBeNull();
  });

  it("renders .svg with SvgRenderer and Preview / Source toggle even when returned as dataUrl", async () => {
    const svgText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>`;
    installWorkspaceBridge({
      "/ws/icon.svg": {
        dataUrl: `data:image/svg+xml;base64,${btoa(svgText)}`,
        byteSize: svgText.length,
        binary: true,
        truncated: false,
      },
    });

    renderFileTab("/ws/icon.svg");
    expect(await screen.findByTestId("artifact-svg-canvas")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    expect(await screen.findByTestId("codemirror-editor")).toBeTruthy();
  });

  it("renders .mmd via @streamdown/mermaid with Preview / Source toggle", async () => {
    installWorkspaceBridge({
      "/ws/flow.mmd": {
        text: "graph TD\n  A --> B",
        byteSize: 18,
        binary: false,
        truncated: false,
      },
    });

    renderFileTab("/ws/flow.mmd");
    expect(await screen.findByTestId("mermaid-preview-canvas")).toBeTruthy();
    expect(await screen.findByTestId("rendered-mermaid-svg")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "源码" }));
    expect(await screen.findByTestId("codemirror-editor")).toBeTruthy();
  });

  it("renders .mp4, .xlsx, .docx, .csv (including GBK), and .pptx fallback cleanly", async () => {
    const xlsxDataUrl = await makeMinimalXlsxDataUrl();
    const { openWorkspacePath } = installWorkspaceBridge(
      {
        "/ws/demo.mp4": { byteSize: 10240, binary: true, truncated: false },
        "/ws/budget.xlsx": { byteSize: 2048, binary: true, truncated: false },
        "/ws/plan.docx": { byteSize: 2048, binary: true, truncated: false },
        "/ws/gbk.csv": { text: "bad\uFFFD", byteSize: 64, binary: false, truncated: false, lossyUtf8: true },
        "/ws/deck.pptx": { byteSize: 4096, binary: true, truncated: false },
      },
      {
        "/ws/budget.xlsx": xlsxDataUrl,
        "/ws/plan.docx": "data:application/octet-stream;base64,UEsDBA==",
      },
    );

    const r1 = renderFileTab("/ws/demo.mp4");
    const video = (await screen.findByTestId("media-preview-video")) as HTMLVideoElement;
    expect(video.src).toContain("http://127.0.0.1:49999/w/deadbeef00112233/demo.mp4");
    r1.unmount();

    const r2 = renderFileTab("/ws/budget.xlsx");
    expect(await screen.findByText("预算汇总")).toBeTruthy();
    r2.unmount();

    const r3 = renderFileTab("/ws/plan.docx");
    const docx = await screen.findByTestId("docx-preview-content");
    expect(docx.textContent).toContain("项目计划");
    expect(docx.querySelector("script")).toBeNull();
    r3.unmount();

    const r4 = renderFileTab("/ws/gbk.csv");
    expect(await screen.findByText("GB18030")).toBeTruthy();
    expect(screen.getByText("键盘")).toBeTruthy();
    r4.unmount();

    const r5 = renderFileTab("/ws/deck.pptx");
    const openBtn = await screen.findByRole("button", { name: /用系统默认应用打开/ });
    fireEvent.click(openBtn);
    expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/ws/deck.pptx" });
    r5.unmount();
  });

  it("P1-2: hot-reloads .html iframe URL and GBK .csv table when onPreviewFileChanged fires without resubscribing watcher", async () => {
    let csvVersion = 1;
    __setPreviewInvokeForTests(vi.fn(async (cmd: string) => {
      if (cmd === "register_workspace_preview_root") {
        return { baseUrl: "http://127.0.0.1:49999/w/deadbeef00112233", nonce: "deadbeef00112233" };
      }
      if (cmd === "read_tabular_preview") {
        return {
          encoding: "GB18030",
          delimiter: ",",
          headers: ["商品", "数量"],
          rows: [[csvVersion === 1 ? "旧商品" : "新商品", String(csvVersion)]],
          totalRows: 1,
          truncated: false,
          columnCount: 2,
        };
      }
      return null;
    }));

    const files: Record<string, FilePreview> = {
      "/ws/live.html": {
        text: "<!doctype html><html><body>v1</body></html>",
        byteSize: 45,
        binary: false,
        truncated: false,
      },
      "/ws/live.csv": {
        text: "bad\uFFFD",
        byteSize: 32,
        binary: false,
        truncated: false,
        lossyUtf8: true,
      },
    };
    const { emitFileChanged, watchPreviewFile } = installWorkspaceBridge(files);

    // 1. HTML iframe src bumps ?t= on disk change without tearing down file watcher
    const htmlView = renderFileTab("/ws/live.html");
    const iframe = (await screen.findByTestId("artifact-page-iframe")) as HTMLIFrameElement;
    const initialSrc = iframe.src;
    expect(initialSrc).toContain("http://127.0.0.1:49999/w/deadbeef00112233/live.html");
    expect(watchPreviewFile).toHaveBeenCalledTimes(1);

    files["/ws/live.html"] = {
      text: "<!doctype html><html><body>v2</body></html>",
      byteSize: 45,
      binary: false,
      truncated: false,
    };
    act(() => {
      emitFileChanged({ watchId: "w-1", path: "/ws/live.html" });
    });

    await waitFor(
      () => {
        expect(iframe.src).not.toBe(initialSrc);
        expect(iframe.src).toContain("?t=");
      },
      { timeout: 1000 },
    );
    expect(watchPreviewFile).toHaveBeenCalledTimes(1);
    htmlView.unmount();

    // 2. GBK CSV table re-reads via read_tabular_preview on disk change
    const csvView = renderFileTab("/ws/live.csv");
    expect(await screen.findByText("旧商品")).toBeTruthy();

    csvVersion = 2;
    act(() => {
      emitFileChanged({ watchId: "w-1", path: "/ws/live.csv" });
    });

    await waitFor(
      () => {
        expect(screen.getByText("新商品")).toBeTruthy();
      },
      { timeout: 1000 },
    );
    csvView.unmount();
  });
});
