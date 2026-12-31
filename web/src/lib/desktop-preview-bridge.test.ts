// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetDesktopPreviewBridgeForTests,
  __setPreviewInvokeForTests,
  buildWorkspacePreviewUrl,
  buildWorkspacePreviewUrlFromRoot,
  dataUrlToArrayBuffer,
  desktopPreviewBridge,
  parseTabularTextFallback,
  toWorkspaceRelativePath,
} from "./desktop-preview-bridge";

afterEach(() => {
  __resetDesktopPreviewBridgeForTests();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  delete window.hermesDesktop;
  vi.restoreAllMocks();
});

describe("desktop-preview-bridge URL & path helpers", () => {
  it("segment-encodes relative paths and rejects traversal", () => {
    expect(
      buildWorkspacePreviewUrl(
        "http://127.0.0.1:45678/w/0123456789abcdef0123456789abcdef/",
        "docs/报表 #1/hello world.pdf",
      ),
    ).toBe(
      "http://127.0.0.1:45678/w/0123456789abcdef0123456789abcdef/docs/%E6%8A%A5%E8%A1%A8%20%231/hello%20world.pdf",
    );

    expect(
      buildWorkspacePreviewUrlFromRoot(
        { baseUrl: "http://127.0.0.1:45678", nonce: "abcdef0123456789abcdef0123456789" },
        "assets/video 1.mp4",
        { t: "2" },
      ),
    ).toBe(
      "http://127.0.0.1:45678/w/abcdef0123456789abcdef0123456789/assets/video%201.mp4?t=2",
    );

    const base = "http://127.0.0.1:45678/w/abc";
    const forbiddenPaths = [
      "../secret.env",
      "%2e%2e/secret.env",
      "%2e%2e%2fsecret.env",
      "..%2fsecret.env",
      "/etc/passwd",
      "//etc/passwd",
      "\\etc\\passwd",
      "\\\\server\\share\\file",
      "index.html\0.png",
      "dir/%00/a.html",
      "assets\\video.mp4",
      "C:/Windows/win.ini",
      "a/\n/b.html",
    ];
    for (const bad of forbiddenPaths) {
      expect(() => buildWorkspacePreviewUrl(base, bad), `should reject ${JSON.stringify(bad)}`).toThrow();
    }

    // Unsafe baseUrl rejected by buildWorkspacePreviewUrlFromRoot via isSafeWorkspacePreviewUrl
    expect(() =>
      buildWorkspacePreviewUrlFromRoot(
        { baseUrl: "https://evil.example/w/abc", nonce: "abc" },
        "index.html",
      ),
    ).toThrow();
  });

  it("computes workspace-relative paths across POSIX and Windows roots and rejects escapes, control chars, and encoded traversal", () => {
    expect(toWorkspaceRelativePath("/Users/enzo/project", "/Users/enzo/project/a/b.html")).toBe("a/b.html");
    expect(toWorkspaceRelativePath("C:\\Work\\Repo", "c:\\work\\repo\\docs\\表.csv")).toBe("docs/表.csv");
    expect(toWorkspaceRelativePath("/Users/enzo/project", "/Users/enzo/other/x.html")).toBeNull();
    expect(toWorkspaceRelativePath("/Users/enzo/project", "/Users/enzo/project2/x.html")).toBeNull();
    expect(toWorkspaceRelativePath("/ws", "/ws/%2e%2e/secret.env")).toBeNull();
    expect(toWorkspaceRelativePath("/ws", "/ws/%2E%2E%2Fsecret.env")).toBeNull();
    expect(toWorkspaceRelativePath("/ws", "/ws/index.html\0.png")).toBeNull();
    expect(toWorkspaceRelativePath("/ws", "/ws/a/\n/b.html")).toBeNull();
  });

  it("decodes base64 data URLs to exact bytes", () => {
    const buf = dataUrlToArrayBuffer("data:application/octet-stream;base64,SGVsbG8=");
    expect(new TextDecoder().decode(buf)).toBe("Hello");
  });
});

describe("desktop-preview-bridge IPC contracts and graceful degradation", () => {
  it("invokes the exact H279a Tauri commands with wrapped input objects", async () => {
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    const mockInvoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "register_workspace_preview_root") {
        return { baseUrl: "http://127.0.0.1:51234/w/11223344", nonce: "11223344" };
      }
      if (cmd === "read_workspace_file_bytes") return new Uint8Array([80, 75, 3, 4]).buffer;
      if (cmd === "read_tabular_preview") {
        return {
          encoding: "GB18030",
          delimiter: ",",
          headers: ["姓名", "分数"],
          rows: [["张三", "98"]],
          totalRows: 1,
          truncated: false,
          columnCount: 2,
        };
      }
      if (cmd === "capture_preview_snapshot") {
        return { pngBase64: "iVBORw0KGgo=", width: 640, height: 480 };
      }
      throw new Error(`unexpected command: ${cmd} ${JSON.stringify(args)}`);
    });
    __setPreviewInvokeForTests(mockInvoke);

    const root = await desktopPreviewBridge.registerWorkspacePreviewRoot({ sessionId: "session", profile: "default" });
    expect(root).toEqual({ baseUrl: "http://127.0.0.1:51234/w/11223344", nonce: "11223344" });
    expect(mockInvoke).toHaveBeenCalledWith("register_workspace_preview_root", {
      input: { sessionId: "session", profile: "default" },
    });

    for (const path of ["book.xlsx", "doc.docx"]) {
      const input = { grant: "11223344", path };
      const bytes = await desktopPreviewBridge.readWorkspaceFileBytes(input);
      expect(bytes).toEqual(new Uint8Array([80, 75, 3, 4]).buffer);
      expect(mockInvoke).toHaveBeenCalledWith("read_workspace_file_bytes", { input });
    }
    const table = await desktopPreviewBridge.readTabularPreview({
      grant: "11223344",
      relPath: "data/sales.csv",
      maxRows: 5000,
    });
    expect(table?.encoding).toBe("GB18030");
    expect(mockInvoke).toHaveBeenCalledWith("read_tabular_preview", {
      input: { grant: "11223344", relPath: "data/sales.csv", maxRows: 5000 },
    });

    const snap = await desktopPreviewBridge.capturePreviewSnapshot({
      x: 12,
      y: 24,
      width: 640,
      height: 480,
      devicePixelRatio: 2,
    });
    expect(snap).toEqual({ pngBase64: "iVBORw0KGgo=", width: 640, height: 480 });
    expect(mockInvoke).toHaveBeenCalledWith("capture_preview_snapshot", {
      input: { x: 12, y: 24, width: 640, height: 480, devicePixelRatio: 2 },
    });
  });

  it("degrades gracefully in pure web mode and when Rust commands are unregistered", async () => {
    // Pure browser mode (no Tauri internals)
    expect(await desktopPreviewBridge.registerWorkspacePreviewRoot({ sessionId: "session", profile: "default" })).toBeNull();
    expect(
      await desktopPreviewBridge.capturePreviewSnapshot({ x: 0, y: 0, width: 100, height: 100 }),
    ).toBeNull();

    // Pure web CSV fallback parsing
    const fallbackTable = await desktopPreviewBridge.readTabularPreview(
      { grant: "", relPath: "a.csv", maxRows: 2 },
      { text: 'name,note\n"Alice","line1\nline2"\nBob,"hi ""world"""\nCharlie,3' },
    );
    expect(fallbackTable).toEqual({
      encoding: "UTF-8",
      delimiter: ",",
      headers: ["name", "note"],
      rows: [
        ["Alice", "line1\nline2"],
        ["Bob", 'hi "world"'],
      ],
      totalRows: 3,
      truncated: true,
      columnCount: 2,
    });

    // Tauri present, command rejects as unregistered -> still returns null / fallback without throwing
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    __setPreviewInvokeForTests(vi.fn(async () => {
      throw new Error("Command register_workspace_preview_root not found");
    }));
    expect(await desktopPreviewBridge.registerWorkspacePreviewRoot({ sessionId: "session", profile: "default" })).toBeNull();
    expect(
      await desktopPreviewBridge.capturePreviewSnapshot({ x: 0, y: 0, width: 100, height: 100 }),
    ).toBeNull();
  });

  it("parses TSV fallback with tab delimiter and UTF-8 BOM stripping", () => {
    const parsed = parseTabularTextFallback("\uFEFF指标\t数值\r\n营收\t100\r\n利润\t20", {
      delimiter: "\t",
    });
    expect(parsed.delimiter).toBe("\t");
    expect(parsed.headers).toEqual(["指标", "数值"]);
    expect(parsed.rows).toEqual([
      ["营收", "100"],
      ["利润", "20"],
    ]);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.truncated).toBe(false);
  });
});
