import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractDataUrlImagesFromHtml,
  filesFromClipboardData,
  handleComposerPaste,
  htmlHasStandaloneImage,
  imageFileFromClipboardData,
  insertTextAtSelection,
  isLikelyImagePasteText,
  readClipboardImageAsFile,
  resolvePasteClipboardMedia,
  shouldProbeNativeClipboard,
  snapshotClipboardData,
  type NativeClipboardImage,
} from "./clipboard-image";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";
const FIXED_NOW = () => new Date("2026-06-14T01:02:03.004Z");

function clipboardDataWithFile(file: File): DataTransfer {
  return {
    files: [file],
    items: [],
    types: ["Files"],
    getData: () => "",
  } as unknown as DataTransfer;
}

function clipboardDataWithItem(file: File): DataTransfer {
  return {
    files: [],
    items: [{
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    }],
    types: ["Files"],
    getData: () => "",
  } as unknown as DataTransfer;
}

function makeClipboardData({
  files = [],
  items = [],
  text = "",
  html = "",
  types,
}: {
  files?: File[];
  items?: Array<{ kind: string; type: string; getAsFile: () => File | null }>;
  text?: string;
  html?: string;
  types?: string[];
} = {}): DataTransfer {
  const inferredTypes =
    types ??
    [
      ...(files.length || items.some((i) => i.kind === "file") ? ["Files"] : []),
      ...(text ? ["text/plain"] : []),
      ...(html ? ["text/html"] : []),
    ];
  return {
    files,
    items,
    types: inferredTypes,
    getData: (format: string) => {
      if (format === "text/plain") return text;
      if (format === "text/html") return html;
      return "";
    },
  } as unknown as DataTransfer;
}

describe("clipboard image helpers", () => {
  it("reads image files from paste event files", () => {
    const file = new File(["png"], "clip.png", { type: "image/png" });
    expect(imageFileFromClipboardData(clipboardDataWithFile(file))).toBe(file);
  });

  it("reads image files from paste event items", () => {
    const file = new File(["jpg"], "clip.jpg", { type: "image/jpeg" });
    expect(imageFileFromClipboardData(clipboardDataWithItem(file))).toBe(file);
  });

  describe("重复粘贴", () => {
    const shot = (lastModified: number, name = "截图.png") => new File(["像素"], name, { type: "image/png", lastModified });
    const clipboard = (files: File[], itemFiles: File[]) => ({
      files,
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        ...itemFiles.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
      ],
    }) as unknown as DataTransfer;

    it("files 和 items 里是同一张图时只取 files 的那份，修改时间差 1 毫秒也一样", () => {
      const fromFiles = shot(5_000);
      const result = filesFromClipboardData(clipboard([fromFiles], [shot(5_001)]));
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(fromFiles);
    });

    it.each(["files", "items"])("%s 里完全相同的只留一份，修改时间不同的都保留", (source) => {
      const pasted = [shot(5_000), shot(5_000), shot(5_001)];
      const result = filesFromClipboardData(source === "files" ? clipboard(pasted, []) : clipboard([], pasted));
      expect(result.map((file) => file.lastModified)).toEqual([5_000, 5_001]);
    });

    it("files 里的多个不同文件都保留", () => {
      const pasted = [shot(5_000, "一.png"), shot(5_000, "二.png"), new File(["表"], "三.csv", { type: "text/csv" })];
      expect(filesFromClipboardData(clipboard(pasted, [shot(5_000, "一.png")]))).toEqual(pasted);
    });
  });

  it("ignores non-image paste files", () => {
    const file = new File(["txt"], "note.txt", { type: "text/plain" });
    expect(imageFileFromClipboardData(clipboardDataWithFile(file))).toBeNull();
  });

  it("preserves non-image paste files for the composer attachment path", () => {
    const file = new File(["%PDF-"], "report.pdf", { type: "application/pdf" });
    expect(filesFromClipboardData(clipboardDataWithFile(file))).toEqual([file]);
  });

  it("falls back to native clipboard image when paste data has no image", async () => {
    const nativeImage: NativeClipboardImage = {
      size: vi.fn(async () => ({ width: 1, height: 1 })),
      rgba: vi.fn(async () => new Uint8Array([255, 0, 0, 255])),
      close: vi.fn(),
    };
    const encoded = new File(["png"], "encoded.png", { type: "image/png" });
    const out = await readClipboardImageAsFile(null, {
      readNativeImage: vi.fn(async () => nativeImage),
      encodeRgbaToPngFile: vi.fn(async () => encoded),
      now: FIXED_NOW,
    });

    expect(out).toBe(encoded);
    expect(nativeImage.close).toHaveBeenCalledOnce();
  });

  it("can disable native fallback for normal text paste handling", async () => {
    const readNativeImage = vi.fn(async () => {
      throw new Error("should not run");
    });

    await expect(
      readClipboardImageAsFile(null, { nativeFallback: false, readNativeImage }),
    ).resolves.toBeNull();
    expect(readNativeImage).not.toHaveBeenCalled();
  });
});

describe("universal clipboard media paste engine", () => {
  it("recognizes pseudo-text image filenames, paths, and file URLs while rejecting prose and web URLs", () => {
    expect(isLikelyImagePasteText("WeChat_20261227.png")).toBe(true);
    expect(isLikelyImagePasteText("截屏 2026-12-27 16.09.35.png")).toBe(true);
    expect(isLikelyImagePasteText("/tmp/shots/diagram.heic")).toBe(true);
    expect(isLikelyImagePasteText('"C:\\Pictures\\shot 1.jpg"')).toBe(true);
    expect(isLikelyImagePasteText("file:///tmp/photo%201.webp")).toBe(true);
    expect(isLikelyImagePasteText("a.png\nb.JPG\nc.tiff")).toBe(true);

    expect(isLikelyImagePasteText("")).toBe(false);
    expect(isLikelyImagePasteText("https://example.com/photo.png")).toBe(false);
    expect(isLikelyImagePasteText("帮我看看这个报错信息")).toBe(false);
    expect(isLikelyImagePasteText("请检查一下 icon.png，这里有点问题。")).toBe(false);
    expect(isLikelyImagePasteText("const icon = 'logo.png';")).toBe(false);
    expect(isLikelyImagePasteText("report.pdf")).toBe(false);
  });

  it("extracts raster data-URL images from HTML and rejects SVG or non-image data URLs", () => {
    const html = [
      `<img src="data:image/svg+xml;base64,${btoa("<svg/>")}">`,
      `<img src="data:text/plain;base64,${btoa("secret")}">`,
      `<img src="data:image/png;base64,${SAMPLE_PNG_BASE64}">`,
      `<img src='data:image/jpg;base64,${btoa("\xff\xd8\xff\xe0")}'>`,
    ].join("");

    const files = extractDataUrlImagesFromHtml(html, { now: FIXED_NOW });
    expect(files).toHaveLength(2);
    expect(files[0]!.type).toBe("image/png");
    expect(files[0]!.name).toBe("clipboard-2026-06-14T01-02-03-004Z.png");
    expect(files[1]!.type).toBe("image/jpeg");
    expect(files[1]!.name).toBe("clipboard-2026-06-14T01-02-03-004Z-2.jpg");
  });

  it("does not treat a rich web article containing prose + an inline img as a standalone image paste", () => {
    const articleHtml =
      '<p>Here is a whole paragraph of documentation with an emoji <img src="https://example.com/e.png"> inside.</p>';
    expect(
      htmlHasStandaloneImage(
        articleHtml,
        "Here is a whole paragraph of documentation with an emoji inside.",
      ),
    ).toBe(false);

    const copyImgHtml = '<html><body><!--StartFragment--><img src="file:///tmp/wechat.png"><!--EndFragment--></body></html>';
    expect(htmlHasStandaloneImage(copyImgHtml, "")).toBe(true);
    expect(htmlHasStandaloneImage(copyImgHtml, "wechat.png")).toBe(true);
    expect(htmlHasStandaloneImage('<img src="https://cdn.example.com/a.png">', "https://cdn.example.com/a.png")).toBe(true);
  });

  it("resolves Finder / WeChat pseudo-text pastes via desktop readClipboardMedia() returning local paths", async () => {
    const readClipboardMedia = vi.fn(async () => ({
      kind: "files" as const,
      paths: ["/tmp/WeChat_20261227.png", "/tmp/shot2.jpg"],
    }));

    const resolved = await resolvePasteClipboardMedia(
      makeClipboardData({ text: "WeChat_20261227.png\nshot2.jpg", types: ["text/plain"] }),
      { readClipboardMedia },
    );

    expect(readClipboardMedia).toHaveBeenCalledOnce();
    expect(resolved).toEqual({
      kind: "paths",
      paths: ["/tmp/WeChat_20261227.png", "/tmp/shot2.jpg"],
    });
  });

  it("resolves raw or converted desktop clipboard image bytes into a standard File", async () => {
    const readClipboardMedia = vi.fn(async () => ({
      kind: "image" as const,
      mime: "image/png",
      filename: "iphone_photo.png",
      dataBase64: SAMPLE_PNG_BASE64,
    }));

    const resolved = await resolvePasteClipboardMedia(
      makeClipboardData({ text: "iphone_photo.heic", types: ["text/plain"] }),
      { readClipboardMedia, now: FIXED_NOW },
    );

    expect(resolved.kind).toBe("files");
    if (resolved.kind === "files") {
      expect(resolved.files).toHaveLength(1);
      expect(resolved.files[0]!.name).toBe("iphone_photo.png");
      expect(resolved.files[0]!.type).toBe("image/png");
      expect(resolved.files[0]!.size).toBeGreaterThan(0);
    }
  });

  it("resolves mixed multi-file bundle (e.g. PNG path + converted HEIC image)", async () => {
    const readClipboardMedia = vi.fn(async () => ({
      kind: "bundle" as const,
      paths: ["/tmp/a.png"],
      images: [{ mime: "image/png", filename: "b.png", dataBase64: SAMPLE_PNG_BASE64 }],
    }));

    const resolved = await resolvePasteClipboardMedia(
      makeClipboardData({ text: "a.png\nb.heic", types: ["text/plain", "Files"] }),
      { readClipboardMedia },
    );

    expect(resolved.kind).toBe("bundle");
    if (resolved.kind === "bundle") {
      expect(resolved.paths).toEqual(["/tmp/a.png"]);
      expect(resolved.files.map((f) => f.name)).toEqual(["b.png"]);
    }
  });

  it("resolves HTML data-URL images synchronously in handleComposerPaste without calling native IPC", () => {
    const onFiles = vi.fn();
    const onPaths = vi.fn();
    const readClipboardMedia = vi.fn();
    const preventDefault = vi.fn();

    const result = handleComposerPaste(
      {
        clipboardData: makeClipboardData({
          html: `<img src="data:image/png;base64,${SAMPLE_PNG_BASE64}">`,
        }),
        preventDefault,
      },
      { onFiles, onPaths },
      { readClipboardMedia, now: FIXED_NOW },
    );

    expect(result.handled).toBe(true);
    expect(result.pending).toBeUndefined();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(readClipboardMedia).not.toHaveBeenCalled();
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0]![0][0].type).toBe("image/png");
  });

  it("triggers native probe for HTML file:/// image tags (WeChat / Feishu)", async () => {
    const onFiles = vi.fn();
    const onPaths = vi.fn();
    const readClipboardMedia = vi.fn(async () => ({
      kind: "files" as const,
      paths: ["/tmp/wechat-cache/img.jpg"],
    }));
    const preventDefault = vi.fn();

    const result = handleComposerPaste(
      {
        clipboardData: makeClipboardData({
          html: '<img src="file:///tmp/wechat-cache/img.jpg">',
          text: "",
        }),
        preventDefault,
      },
      { onFiles, onPaths },
      { readClipboardMedia },
    );

    expect(result.handled).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    await result.pending;
    expect(readClipboardMedia).toHaveBeenCalledOnce();
    expect(onPaths).toHaveBeenCalledWith(["/tmp/wechat-cache/img.jpg"]);
  });

  it("restores literal filename text when user pasted plain text 'icon.png' and native clipboard has no image", async () => {
    const onFiles = vi.fn();
    const onPaths = vi.fn();
    const onFallbackText = vi.fn();
    const readClipboardMedia = vi.fn(async () => ({ kind: "none" as const }));
    const preventDefault = vi.fn();

    const result = handleComposerPaste(
      {
        clipboardData: makeClipboardData({ text: "icon.png", types: ["text/plain"] }),
        preventDefault,
      },
      { onFiles, onPaths, onFallbackText },
      { readClipboardMedia },
    );

    expect(result.handled).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    await result.pending;
    expect(readClipboardMedia).toHaveBeenCalledOnce();
    expect(onFiles).not.toHaveBeenCalled();
    expect(onPaths).not.toHaveBeenCalled();
    expect(onFallbackText).toHaveBeenCalledWith("icon.png");
  });

  it("does not intercept or delay normal prose / code / bare-URL text pastes", () => {
    const readClipboardMedia = vi.fn();
    for (const text of [
      "帮我看看这段代码哪里有问题",
      "const foo = 'bar';\nconsole.log(foo);",
      "https://github.com/Eynzof/Hermes-CN-Desktop",
    ]) {
      const preventDefault = vi.fn();
      const result = handleComposerPaste(
        { clipboardData: makeClipboardData({ text, types: ["text/plain"] }), preventDefault },
        { onFiles: vi.fn(), onPaths: vi.fn(), onFallbackText: vi.fn() },
        { readClipboardMedia },
      );
      expect(result.handled).toBe(false);
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(readClipboardMedia).not.toHaveBeenCalled();
  });

  it("falls back to navigator.clipboard.read() when desktop bridge is unavailable", async () => {
    const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    const readWebClipboard = vi.fn(async () => [
      {
        types: ["image/png"],
        getType: async () => blob,
      } as unknown as ClipboardItem,
    ]);

    const resolved = await resolvePasteClipboardMedia(
      makeClipboardData({ text: "", types: [] }),
      { readWebClipboard, now: FIXED_NOW },
    );

    expect(readWebClipboard).toHaveBeenCalledOnce();
    expect(resolved.kind).toBe("files");
    if (resolved.kind === "files") {
      expect(resolved.files[0]!.type).toBe("image/png");
    }
  });

  it("does not intercept plain filename text in browser mode when no desktop bridge exists", () => {
    const snapshot = snapshotClipboardData(
      makeClipboardData({ text: "icon.png", types: ["text/plain"] }),
    );
    expect(shouldProbeNativeClipboard(snapshot)).toBe(false);
  });

  it("inserts fallback text cleanly at any caret/selection range", () => {
    expect(insertTextAtSelection("hello world", 5, 11, " icon.png")).toEqual({
      text: "hello icon.png",
      cursor: 14,
    });
    expect(insertTextAtSelection("abc", 1, 1, "icon.png")).toEqual({
      text: "aicon.pngbc",
      cursor: 9,
    });
  });
});

describe("desktop file selections", () => {
  function desktop(mode: "managed" | "local" | "remote" = "managed", platform = "tauri") {
    const readClipboardFiles = vi.fn<NonNullable<NonNullable<Window["hermesDesktop"]>["readClipboardFiles"]>>();
    const readClipboardMedia = vi.fn(async () => ({ kind: "none" as const }));
    vi.stubGlobal("window", {
      __HERMES_RUNTIME__: { platform, connectionMode: mode },
      hermesDesktop: { readClipboardFiles, readClipboardMedia },
    });
    return { readClipboardFiles, readClipboardMedia };
  }

  const handlers = () => ({ onFiles: vi.fn(), onPaths: vi.fn(), onFallbackText: vi.fn() });
  const event = (input: Parameters<typeof makeClipboardData>[0]) => ({
    clipboardData: makeClipboardData(input), preventDefault: vi.fn(),
  });
  const entry = (path: string) => ({ path, name: path.split("/").pop()!, size: 12 });

  afterEach(() => vi.unstubAllGlobals());

  it.each(["managed", "local"] as const)("pastes mixed %s file selections exactly once", async (mode) => {
    const { readClipboardFiles, readClipboardMedia } = desktop(mode);
    readClipboardFiles.mockResolvedValue([
      entry("C:/docs/note.pdf"), entry("C:/docs/shot.png"), entry("c:\\DOCS\\shot.png"),
    ]);
    const e = event({ types: ["Files", "text/plain"], text: "note.pdf\nshot.png" });
    const sink = handlers();
    const result = handleComposerPaste(e, sink);
    expect(e.preventDefault).toHaveBeenCalledOnce();
    await result.pending;
    expect(readClipboardFiles).toHaveBeenCalledOnce();
    expect(readClipboardMedia).not.toHaveBeenCalled();
    expect(sink.onPaths).toHaveBeenCalledExactlyOnceWith(["C:/docs/note.pdf", "C:/docs/shot.png"]);
    expect(sink.onFiles).not.toHaveBeenCalled();
    expect(sink.onFallbackText).not.toHaveBeenCalled();
  });

  it("preserves existing HEIC conversion without duplicating file or image paths", async () => {
    const { readClipboardFiles } = desktop();
    readClipboardFiles.mockResolvedValue([entry("/a.pdf"), entry("/a.png"), entry("/b.heic")]);
    const sink = handlers();
    await handleComposerPaste(event({}), sink, {
      readClipboardMedia: async () => ({
        kind: "bundle", paths: ["/a.png"],
        images: [{ mime: "image/png", filename: "b.png", dataBase64: SAMPLE_PNG_BASE64 }],
      }),
    }).pending;
    expect(sink.onPaths).toHaveBeenCalledExactlyOnceWith(["/a.pdf", "/a.png"]);
    expect(sink.onFiles).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ name: "b.png" })]);
  });

  it("uses browser files synchronously and never probes file paths for text or clipboard image data", async () => {
    const { readClipboardFiles } = desktop();
    const sink = handlers();
    const file = new File(["doc"], "doc.pdf");
    handleComposerPaste(event({ files: [file] }), sink);
    expect(sink.onFiles).toHaveBeenCalledExactlyOnceWith([file]);
    for (const text of ["doc.pdf", "/etc/passwd", "file:///tmp/id.pdf", "text and code"]) {
      expect(handleComposerPaste(event({ text }), sink).handled).toBe(false);
    }
    await handleComposerPaste(event({ types: ["image/png"] }), sink).pending;
    await handleComposerPaste(event({ text: "icon.png" }), sink).pending;
    expect(readClipboardFiles).not.toHaveBeenCalled();
  });

  it("does not access local selections from a browser or a remote profile, including mid-read switches", async () => {
    const sink = handlers();
    const remote = desktop("remote");
    await handleComposerPaste(event({ types: ["Files"] }), sink, {
      readClipboardMedia: async () => ({ kind: "files", paths: ["/secret.png"] }),
    }).pending;
    expect(remote.readClipboardFiles).not.toHaveBeenCalled();
    const web = desktop("managed", "web");
    await handleComposerPaste(event({ types: ["Files"] }), sink).pending;
    expect(web.readClipboardFiles).not.toHaveBeenCalled();
    const { readClipboardFiles } = desktop();
    readClipboardFiles.mockImplementation(async () => {
      window.__HERMES_RUNTIME__!.connectionMode = "remote";
      return [entry("/secret")];
    });
    await handleComposerPaste(event({ types: ["Files"] }), sink).pending;
    expect(sink.onPaths).not.toHaveBeenCalled();
  });

  it("falls back to image media or original text if the native selection is unavailable", async () => {
    const { readClipboardFiles } = desktop();
    readClipboardFiles.mockRejectedValue(new Error("old shell"));
    const sink = handlers();
    await handleComposerPaste(event({ types: ["public.file-url"] }), sink, {
      readClipboardMedia: async () => ({ kind: "files", paths: ["/a.png", "/a.png"] }),
    }).pending;
    expect(sink.onPaths).toHaveBeenCalledExactlyOnceWith(["/a.png"]);
    await handleComposerPaste(event({ types: ["public.file-url"], text: "doc.pdf" }), sink).pending;
    expect(sink.onFallbackText).toHaveBeenCalledExactlyOnceWith("doc.pdf");
  });
});
