// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  CENTERED_MARGIN_PX,
  RICH_COPY_WIDTH,
  buildAssistantRichCopySource,
  copyOriginalImageToClipboard,
  copyRichContentToClipboard,
  extractAssistantProseHtml,
  inlineStyleFor,
  markdownToRichHtml,
  serializeRichCopyHtml,
} from "./rich-copy";

type StyleMap = Record<string, string>;

function makeStyle(values: StyleMap): CSSStyleDeclaration {
  return {
    getPropertyValue: (prop: string) => values[prop] ?? "",
  } as unknown as CSSStyleDeclaration;
}

describe("rich-copy pure serialization", () => {
  it("preserves full-width ideographic spaces (　　) and non-breaking spaces (&nbsp;) while collapsing ASCII whitespace", () => {
    const root = document.createElement("div");
    const p1 = document.createElement("p");
    p1.textContent = "　　第一段   正文\n\t换行";
    const p2 = document.createElement("p");
    p2.textContent = "价格\u00A0\u00A0\u00A099 元";
    root.append(p1, p2);

    const base = makeStyle({
      color: "rgb(24, 24, 27)",
      "font-size": "15px",
      "line-height": "26px",
      "white-space": "normal",
      display: "block",
    });
    const defaults = makeStyle({
      color: "rgb(0, 0, 0)",
      "font-size": "16px",
      "line-height": "normal",
      "white-space": "normal",
      display: "block",
    });

    const { html } = serializeRichCopyHtml(root, {
      styleOf: () => base,
      defaultStyleOf: () => defaults,
      rootWidth: RICH_COPY_WIDTH,
    });

    expect(html).toContain("　　第一段 正文 换行");
    expect(html).toContain("价格&nbsp;&nbsp;&nbsp;99 元");
  });

  it("preserves verbatim whitespace inside pre/code blocks and drops script/style/button chrome", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <pre><code>function add(a, b) {\n  return a + b;\n}</code></pre>
      <script>window.evil = 1;</script>
      <style>.x { color: red; }</style>
      <button type="button">复制代码</button>
      <table><thead><tr><th colspan="2">指标</th></tr></thead><tbody><tr><td>延迟</td><td>12ms</td></tr></tbody></table>
      <blockquote><p>引用说明</p></blockquote>
      <ol start="3"><li>第三项</li></ol>
    `;

    const styles = new Map<Element, CSSStyleDeclaration>();
    const normal = makeStyle({
      color: "rgb(24, 24, 27)",
      "font-size": "15px",
      "line-height": "26px",
      "white-space": "normal",
      display: "block",
    });
    const preStyle = makeStyle({
      color: "rgb(24, 24, 27)",
      "font-size": "13px",
      "line-height": "22px",
      "white-space": "pre",
      "background-color": "rgb(244, 245, 247)",
      "padding-top": "12px",
      "padding-right": "12px",
      "padding-bottom": "12px",
      "padding-left": "12px",
      display: "block",
    });
    const pre = root.querySelector("pre")!;
    const code = root.querySelector("code")!;
    styles.set(pre, preStyle);
    styles.set(code, preStyle);

    const { html, dropped } = serializeRichCopyHtml(root, {
      styleOf: (el) => styles.get(el) ?? normal,
      defaultStyleOf: () => makeStyle({ display: "block", "white-space": "normal" }),
    });

    expect(dropped).toBe(3);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<style");
    expect(html).not.toContain("复制代码");
    expect(html).toContain("function add(a, b) {\n  return a + b;\n}");
    expect(html).toContain('<th colspan="2"');
    expect(html).toContain("<blockquote");
    expect(html).toContain('<ol start="3"');
  });

  it("converts symmetric >=40px block margins back to auto + max-width for mobile WeChat centering and omits inherited duplicates", () => {
    const parent = document.createElement("div");
    const box = document.createElement("div");
    parent.append(box);

    const parentCs = makeStyle({
      color: "rgb(24, 24, 27)",
      "font-size": "15px",
      "line-height": "26px",
      display: "block",
    });
    const boxCs = makeStyle({
      color: "rgb(24, 24, 27)",
      "font-size": "15px",
      "line-height": "26px",
      display: "block",
      "margin-left": `${CENTERED_MARGIN_PX + 80}px`,
      "margin-right": `${CENTERED_MARGIN_PX + 80}px`,
      "max-width": "none",
      width: "336px",
      "background-color": "rgb(245, 246, 248)",
    });
    const defaults = makeStyle({
      display: "block",
      "background-color": "rgba(0, 0, 0, 0)",
      "max-width": "none",
      "margin-left": "0px",
      "margin-right": "0px",
    });

    const decls = inlineStyleFor(box, boxCs, parentCs, defaults);
    expect(decls).toContain("margin-left:auto");
    expect(decls).toContain("margin-right:auto");
    expect(decls).toContain("max-width:336px");
    expect(decls).toContain("background-color:rgb(245, 246, 248)");
    expect(decls.some((d) => d.startsWith("color:"))).toBe(false);
    expect(decls.some((d) => d.startsWith("font-size:"))).toBe(false);
  });

  it("markdownToRichHtml preserves full-width spaces, &nbsp;, tables, blockquotes, lists, and code blocks", () => {
    const md = [
      "## 标题",
      "",
      "　　第一段缩进&nbsp;&nbsp;保留。",
      "",
      "> 引用一句话",
      "",
      "- 列表 A",
      "- 列表 B",
      "",
      "| 列1 | 列2 |",
      "| --- | --- |",
      "| 甲 | 乙 |",
      "",
      "```ts",
      "const x = 1;",
      "```",
    ].join("\n");

    const html = markdownToRichHtml(md);
    expect(html).toContain("<h2>标题</h2>");
    expect(html).toContain("　　第一段缩进&nbsp;&nbsp;保留。");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<table>");
    expect(html).toContain("<pre><code>const x = 1;</code></pre>");
  });

  it("extractAssistantProseHtml skips user steer bubbles, reasoning blocks, code headers, and image-copy chrome", () => {
    const bubble = document.createElement("div");
    bubble.innerHTML = `
      <div class="reasoning"><button>思考 · 内部推理</button></div>
      <div data-role="user"><div data-markdown-surface="message"><p>中途补充</p></div></div>
      <div data-markdown-surface="message">
        <p>　　正式结论</p>
        <div data-streamdown="code-block">
          <div data-streamdown="code-block-header"><span>ts</span><button data-streamdown="code-block-copy-button">复制代码</button></div>
          <div data-streamdown="code-block-body"><pre><code>const ok = true;</code></pre></div>
        </div>
        <button data-image-copy-control="true">复制原图</button>
      </div>
    `;

    const extracted = extractAssistantProseHtml(bubble);
    expect(extracted).toContain("　　正式结论");
    expect(extracted).toContain("const ok = true;");
    expect(extracted).not.toContain("内部推理");
    expect(extracted).not.toContain("中途补充");
    expect(extracted).not.toContain("复制代码");
    expect(extracted).not.toContain("复制原图");
  });
});

describe("rich-copy clipboard adapters & graceful degradation", () => {
  it("uses Tauri writeHtml when running in Tauri", async () => {
    const writeTauriHtml = vi.fn<(html: string, plain: string) => Promise<void>>(async () => {});
    const result = await copyRichContentToClipboard({
      markdown: "　　公众号首段\n\n**加粗**",
      plainText: "　　公众号首段\n\n加粗",
      isTauri: true,
      writeTauriHtml,
    });

    expect(result.ok).toBe(true);
    expect(writeTauriHtml).toHaveBeenCalledTimes(1);
    const [html, plain] = writeTauriHtml.mock.calls[0]!;
    expect(html).toContain("<section");
    expect(html).toContain("　　公众号首段");
    expect(html).toContain("<strong>加粗</strong>");
    expect(plain).toContain("公众号首段");
  });

  it("uses Web ClipboardItem(text/html + text/plain) in browser mode and degrades cleanly when permission is denied", async () => {
    const written: Array<{ html: string; plain: string }> = [];
    const okResult = await copyRichContentToClipboard({
      markdown: "普通段落&nbsp;&nbsp;留白",
      plainText: "普通段落  留白",
      isTauri: false,
      writeWebRich: async (html, plain) => {
        written.push({ html, plain });
      },
    });
    expect(okResult.ok).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0]!.html).toContain("&nbsp;&nbsp;");

    const denied = await copyRichContentToClipboard({
      markdown: "内容",
      isTauri: false,
      writeWebRich: async () => {
        const err = new Error("Write permission denied.");
        err.name = "NotAllowedError";
        throw err;
      },
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain("权限");
  });
});

describe("original image clipboard copy", () => {
  // 1x1 valid PNG bytes
  const PNG_BYTES = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;

  const readBlobBytes = (blob: Blob) =>
    new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsArrayBuffer(blob);
    });

  it("writes the exact original PNG Blob bytes to web clipboard without thumbnail downscaling", async () => {
    let copiedBlob: Blob | null = null;
    const res = await copyOriginalImageToClipboard(
      { src: PNG_DATA_URL },
      {
        isTauri: false,
        writeWebImageBlob: async (blob) => {
          copiedBlob = blob;
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(copiedBlob).not.toBeNull();
    expect(copiedBlob!.type).toBe("image/png");
    const copiedBytes = await readBlobBytes(copiedBlob!);
    expect(Array.from(copiedBytes)).toEqual(Array.from(PNG_BYTES));
  });

  it("inlines local markdown images via fetchLocalDataUrl safely and drops svg data URLs", async () => {
    const written: string[] = [];
    const fetchLocal = vi.fn(async () => PNG_DATA_URL);
    const res = await copyRichContentToClipboard({
      markdown: "![本地图](/Users/demo/pic.png)\n\n![危险图](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)",
      isTauri: false,
      fetchLocalDataUrl: fetchLocal,
      writeWebRich: async (html) => {
        written.push(html);
      },
    });

    expect(res.ok).toBe(true);
    expect(fetchLocal).toHaveBeenCalledWith("/Users/demo/pic.png");
    expect(written[0]).toContain(PNG_DATA_URL);
    expect(written[0]).not.toContain("image/svg+xml");
    expect(res.missingImages).toBe(1);
  });

  it("writes full natural-resolution RGBA to Tauri clipboard when running in Tauri", async () => {
    const writeTauriRgba = vi.fn(async () => {});
    const fakeRgba = new Uint8Array(4 * 4 * 4);
    const res = await copyOriginalImageToClipboard(
      { src: PNG_DATA_URL },
      {
        isTauri: true,
        decodeBlobToRgba: async () => ({ rgba: fakeRgba, width: 4, height: 4 }),
        writeTauriRgba,
      },
    );

    expect(res.ok).toBe(true);
    expect(res.width).toBe(4);
    expect(res.height).toBe(4);
    expect(writeTauriRgba).toHaveBeenCalledWith(fakeRgba, 4, 4);
  });

  it("resolves localPath via fetchMediaDataUrl when src is missing or needs original bytes", async () => {
    const fetchLocal = vi.fn(async () => PNG_DATA_URL);
    let copiedSize = 0;
    const res = await copyOriginalImageToClipboard(
      { localPath: "/Users/demo/full-original.png" },
      {
        isTauri: false,
        fetchLocalDataUrl: fetchLocal,
        writeWebImageBlob: async (blob) => {
          copiedSize = blob.size;
        },
      },
    );

    expect(fetchLocal).toHaveBeenCalledWith("/Users/demo/full-original.png");
    expect(res.ok).toBe(true);
    expect(copiedSize).toBe(PNG_BYTES.length);
  });
});


describe("R2 hardening regressions (P1 & P2)", () => {
  const PNG_BYTES_R2 = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_DATA_URL_R2 = `data:image/png;base64,${Buffer.from(PNG_BYTES_R2).toString("base64")}`;

  it("P1-1: excludes expanded MoA reference panels even though they also render data-markdown-surface=message", () => {
    const bubble = document.createElement("div");
    bubble.innerHTML = `
      <div data-testid="moa-turn-panel">
        <div data-markdown-surface="message"><p>参考席位甲的内部草稿</p></div>
      </div>
      <div data-rich-copy-surface="reply">
        <div data-markdown-surface="message"><p>　　最终综合回答</p></div>
      </div>
    `;
    const extracted = extractAssistantProseHtml(bubble);
    expect(extracted).toContain("　　最终综合回答");
    expect(extracted).not.toContain("参考席位甲的内部草稿");
  });

  it("P1-3: rejects empty serialized rich output with ok=false instead of silently reporting ok=true", async () => {
    const writeWebRich = vi.fn(async () => {});
    const res = await copyRichContentToClipboard({
      html: "<div><button>仅按钮</button><script>alert(1)</script></div>",
      isTauri: false,
      writeWebRich,
    });
    expect(res.ok).toBe(false);
    expect(writeWebRich).not.toHaveBeenCalled();
  });

  it("P1-4: aborts immediately on download policy error without raw XHR or canvas retry", async () => {
    const xhrOpen = vi.fn();
    vi.stubGlobal(
      "XMLHttpRequest",
      class FakeXhr {
        open = xhrOpen;
        send = vi.fn();
      },
    );
    try {
      const res = await copyOriginalImageToClipboard(
        { src: "https://example.test/huge.png" },
        {
          isTauri: false,
          downloadExternalImage: async () => {
            throw new Error("图片大小超过限制（20MB）");
          },
          writeWebImageBlob: vi.fn(async () => {}),
        },
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("超过限制");
      expect(xhrOpen).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("P1-5: rejects oversized pixel dimensions before allocating RGBA and always closes ImageBitmap", async () => {
    const closeSpy = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({
        width: 8192,
        height: 8192,
        close: closeSpy,
      })),
    );
    try {
      const writeTauriRgba = vi.fn(async () => {});
      const res = await copyOriginalImageToClipboard(
        { src: PNG_DATA_URL_R2 },
        {
          isTauri: true,
          writeTauriRgba,
        },
      );
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/尺寸|像素|过大/);
      expect(closeSpy).toHaveBeenCalledTimes(1);
      expect(writeTauriRgba).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("P1-6: cancels clipboard write when shouldCommit returns false before committing", async () => {
    const writeWebImageBlob = vi.fn(async () => {});
    const res = await copyOriginalImageToClipboard(
      { src: PNG_DATA_URL_R2 },
      {
        isTauri: false,
        shouldCommit: () => false,
        writeWebImageBlob,
      },
    );
    expect(res.ok).toBe(false);
    expect(writeWebImageBlob).not.toHaveBeenCalled();
  });

  it("P1-9: immediately rejects already-broken img elements (complete && naturalWidth === 0)", async () => {
    const brokenImg = document.createElement("img");
    Object.defineProperty(brokenImg, "complete", { value: true });
    Object.defineProperty(brokenImg, "naturalWidth", { value: 0 });
    const res = await copyOriginalImageToClipboard(
      { imgElement: brokenImg },
      { isTauri: false, writeWebImageBlob: vi.fn(async () => {}) },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/加载失败|损坏/);
  });

  it("P1-8 & P2-2: strips url() in CSS/SVG and external srcset without creating live unstripped img src", async () => {
    const written: string[] = [];
    const res = await copyRichContentToClipboard({
      html: `<p style="background-image: url(https://tracker.evil/pixel.png); color: rgb(255, 255, 255)">正文</p><svg><image href="https://tracker.evil/a.png"/><rect fill="url(#x)"/></svg>`,
      isTauri: false,
      writeWebRich: async (html) => {
        written.push(html);
      },
    });
    expect(res.ok).toBe(true);
    expect(written[0]).not.toContain("tracker.evil");
    expect(written[0]).not.toContain("url(");
    // P2-6: explicit white text on white canvas normalized to dark ink
    expect(written[0]).not.toContain("color:rgb(255, 255, 255)");
  });

  it("P2-4: markdownToRichHtml terminates cleanly on empty heading/list/quote markers like '# '", () => {
    const html = markdownToRichHtml("# \n##   \n> \n- \n1. \n正常段落");
    expect(html).toContain("正常段落");
  });

  it("P1-3: buildAssistantRichCopySource keeps >48-line folded code blocks and standalone images while excluding MoA/reasoning/tools and fallback paths", () => {
    const sixtyLines = Array.from({ length: 60 }, (_, idx) => `const line_${idx + 1} = ${idx + 1};`).join("\n");
    const built = buildAssistantRichCopySource({
      id: "m-model",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [
        { type: "reasoning", text: "内部推理不得进富文本" },
        { type: "moa_reference", label: "ref", text: "MoA 参考稿不得进富文本", index: 1, count: 1 },
        { type: "text", text: `　　完整代码：\n\n\`\`\`ts\n${sixtyLines}\n\`\`\`` },
        { type: "image", image: { url: PNG_DATA_URL_R2, alt: "架构图" } },
      ],
    });
    expect(built.html).toContain("const line_60 = 60;");
    expect(built.html).toContain(`src="${PNG_DATA_URL_R2}"`);
    expect(built.html).not.toContain("内部推理");
    expect(built.html).not.toContain("MoA 参考稿");

    const bubbleWithLoadingImg = document.createElement("div");
    bubbleWithLoadingImg.innerHTML = `
      <div data-rich-copy-surface="reply">
        <p>正文段落</p>
        <div data-image-fallback="true">图片加载中 /Users/secret/private.png</div>
      </div>
    `;
    const extracted = extractAssistantProseHtml(bubbleWithLoadingImg);
    expect(extracted).toContain("正文段落");
    expect(extracted).not.toContain("/Users/secret/private.png");
  });

  it("P1-4: routes REST and sandbox artifact image URLs via profile-aware fetchArtifactContent without raw XHR", async () => {
    const xhrOpen = vi.fn();
    vi.stubGlobal("XMLHttpRequest", class { open = xhrOpen; send = vi.fn(); });
    const base64Png = Buffer.from(PNG_BYTES_R2).toString("base64");
    const fetchArtifactContent = vi.fn(async () => ({
      slug: "demo",
      version: 2,
      path: "sub/chart.png",
      mime_type: "image/png",
      encoding: "base64" as const,
      content: base64Png,
      size_bytes: PNG_BYTES_R2.length,
      sha256: "deadbeef",
    }));
    const written: Blob[] = [];
    try {
      const r1 = await copyOriginalImageToClipboard(
        { src: "/api/artifacts/demo/versions/2/files/sub/chart.png", profile: "work" },
        { isTauri: false, fetchArtifactContent, writeWebImageBlob: async (b) => { written.push(b); } },
      );
      const r2 = await copyOriginalImageToClipboard(
        { src: "http://127.0.0.1:43210/p/nonce-123/sub/chart.png", profile: "lab" },
        {
          isTauri: false,
          sandboxInfo: { baseUrl: "http://127.0.0.1:43210", nonce: "nonce-123", profile: "lab", slug: "demo", version: 2, pureOffline: true },
          fetchArtifactContent,
          writeWebImageBlob: async (b) => { written.push(b); },
        },
      );
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(written).toHaveLength(2);
      expect(fetchArtifactContent).toHaveBeenNthCalledWith(1, "demo", 2, "sub/chart.png", "work", expect.any(AbortSignal));
      expect(fetchArtifactContent).toHaveBeenNthCalledWith(2, "demo", 2, "sub/chart.png", "lab", expect.any(AbortSignal));
      expect(xhrOpen).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("P1-5: rejects PNG decompression bomb from IHDR header before createImageBitmap is ever called", async () => {
    const bombPng = new Uint8Array(PNG_BYTES_R2);
    const view = new DataView(bombPng.buffer);
    view.setUint32(16, 16384, false);
    view.setUint32(20, 16384, false);
    const createBitmapSpy = vi.fn();
    vi.stubGlobal("createImageBitmap", createBitmapSpy);
    try {
      const res = await copyOriginalImageToClipboard(
        { blob: new Blob([bombPng], { type: "image/png" }) },
        { isTauri: true, writeTauriRgba: vi.fn(async () => {}) },
      );
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/尺寸过大/);
      expect(createBitmapSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("P1-9: aborts hung local image resolution within bounded timeoutMs and leaks zero iframes", async () => {
    const neverResolve = () => new Promise<string>(() => {});
    const richRes = await copyRichContentToClipboard({
      html: `<p>正文</p><img src="/Users/demo/hung.png" alt="卡住">`,
      isTauri: false,
      timeoutMs: 30,
      fetchLocalDataUrl: neverResolve,
      writeWebRich: vi.fn(async () => {}),
    });
    expect(richRes.ok).toBe(false);
    expect(richRes.error).toMatch(/超时/);
    expect(document.querySelectorAll("iframe").length).toBe(0);

    const imgRes = await copyOriginalImageToClipboard(
      { localPath: "/Users/demo/hung.png" },
      { isTauri: false, timeoutMs: 30, fetchLocalDataUrl: neverResolve, writeWebImageBlob: vi.fn(async () => {}) },
    );
    expect(imgRes.ok).toBe(false);
    expect(imgRes.error).toMatch(/超时/);
  });

  it("P2-3: invokes navigator.clipboard.write synchronously with Promise-backed ClipboardItem and falls back on TypeError", async () => {
    let resolveLocal!: (value: string) => void;
    const deferredLocal = new Promise<string>((r) => { resolveLocal = r; });

    const writtenCalls: Array<Record<string, unknown>> = [];
    const write = vi.fn(async (items: Array<{ data: Record<string, unknown> }>) => {
      for (const it of items) writtenCalls.push(it.data);
    });
    class PromiseFriendlyClipboardItem {
      data: Record<string, unknown>;
      constructor(data: Record<string, unknown>) { this.data = data; }
    }
    vi.stubGlobal("ClipboardItem", PromiseFriendlyClipboardItem);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    try {
      const pending = copyOriginalImageToClipboard(
        { localPath: "/Users/demo/slow.png" },
        { isTauri: false, fetchLocalDataUrl: () => deferredLocal },
      );
      expect(write).toHaveBeenCalledTimes(1);
      resolveLocal(PNG_DATA_URL_R2);
      const res = await pending;
      expect(res.ok).toBe(true);
      const resolvedBlob = await Promise.resolve(writtenCalls[0]!["image/png"]);
      expect(resolvedBlob).toBeInstanceOf(Blob);

      class SyncOnlyClipboardItem {
        data: Record<string, Blob>;
        constructor(data: Record<string, unknown>) {
          for (const val of Object.values(data)) {
            if (!(val instanceof Blob)) throw new TypeError("Promise not supported");
          }
          this.data = data as Record<string, Blob>;
        }
      }
      vi.stubGlobal("ClipboardItem", SyncOnlyClipboardItem);
      write.mockClear();
      const fallbackRes = await copyRichContentToClipboard({
        html: "<p>　　兼容旧版回退</p>",
        isTauri: false,
      });
      expect(fallbackRes.ok).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("R3 hardening regressions (7 P1 + 8 P2)", () => {
  const PNG_1X1 = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_1X1_URL = `data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`;

  it("P1-1: rejects local absolute file paths and external URLs when allowLocalFilePaths=false & allowExternalHttpImages=false", async () => {
    const fetchLocal = vi.fn(async () => PNG_1X1_URL);
    const written: string[] = [];
    const res = await copyRichContentToClipboard({
      html: `<article><p>正文</p><img src="/Users/victim/secret.png"><img src="file:///Users/victim/b.png"><img src="https://evil.test/c.png"><img src="${PNG_1X1_URL}"></article>`,
      extractArticle: true,
      allowLocalFilePaths: false,
      allowExternalHttpImages: false,
      isTauri: false,
      fetchLocalDataUrl: fetchLocal,
      writeWebRich: async (html) => { written.push(html); },
    });
    expect(res.ok).toBe(true);
    expect(fetchLocal).not.toHaveBeenCalled();
    expect(res.missingImages).toBe(3);
    expect(written[0]).toContain(PNG_1X1_URL);
    expect(written[0]).not.toContain("/Users/victim");
    expect(written[0]).not.toContain("evil.test");
  });

  it("P1-2: refuses artifact API routing for external origins and ignores untrusted ?profile= query params", async () => {
    const fetchArtifactContent = vi.fn(async () => ({
      slug: "demo",
      version: 2,
      path: "chart.png",
      mime_type: "image/png",
      encoding: "base64" as const,
      content: Buffer.from(PNG_1X1).toString("base64"),
      size_bytes: PNG_1X1.length,
      sha256: "abc",
    }));
    const downloadExternalImage = vi.fn(async () => new File([PNG_1X1], "ext.png", { type: "image/png" }));

    // External origin with /api/artifacts/... pathname must NOT hit authenticated artifact API
    const extRes = await copyOriginalImageToClipboard(
      { src: "https://attacker.evil/api/artifacts/demo/versions/2/files/chart.png?profile=work" },
      { isTauri: false, fetchArtifactContent, downloadExternalImage, writeWebImageBlob: async () => {} },
    );
    expect(extRes.ok).toBe(true);
    expect(fetchArtifactContent).not.toHaveBeenCalled();
    expect(downloadExternalImage).toHaveBeenCalledWith(
      "https://attacker.evil/api/artifacts/demo/versions/2/files/chart.png?profile=work",
    );

    // Same-origin configured API route ignores untrusted URL ?profile=evil and uses caller's trusted profile
    const trustedRes = await copyOriginalImageToClipboard(
      { src: "/api/artifacts/demo/versions/2/files/chart.png?profile=evil", profile: "trusted-owner" },
      { isTauri: false, fetchArtifactContent, downloadExternalImage, writeWebImageBlob: async () => {} },
    );
    expect(trustedRes.ok).toBe(true);
    expect(fetchArtifactContent).toHaveBeenCalledWith("demo", 2, "chart.png", "trusted-owner", expect.any(AbortSignal));

    // Sandbox URL with wrong nonce must NOT hit artifact API
    fetchArtifactContent.mockClear();
    const wrongNonce = await copyOriginalImageToClipboard(
      { src: "http://127.0.0.1:43210/p/wrong-nonce/a/demo/v/2/chart.png", profile: "trusted-owner" },
      {
        isTauri: false,
        sandboxInfo: { baseUrl: "http://127.0.0.1:43210", nonce: "live-nonce", profile: "trusted-owner", slug: "demo", version: 2, pureOffline: true },
        fetchArtifactContent,
        downloadExternalImage,
        writeWebImageBlob: async () => {},
      },
    );
    expect(wrongNonce.ok).toBe(true);
    expect(fetchArtifactContent).not.toHaveBeenCalled();
  });

  it("P1-3: enforces pixel dimension header limits before Web PNG passthrough, JPEG/WebP decode, and rejects corrupt headers", async () => {
    const widePng = new Uint8Array(PNG_1X1);
    new DataView(widePng.buffer).setUint32(16, 8193, false);
    const writeWebImageBlob = vi.fn(async () => {});
    const pngRes = await copyOriginalImageToClipboard(
      { blob: new Blob([widePng], { type: "image/png" }) },
      { isTauri: false, writeWebImageBlob },
    );
    expect(pngRes.ok).toBe(false);
    expect(pngRes.error).toMatch(/尺寸过大/);
    expect(writeWebImageBlob).not.toHaveBeenCalled();

    // Minimal valid JPEG SOI + SOF0 claiming 8193 x 1 -> rejected BEFORE encodeBlobToPng
    const wideJpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, 0x00, 0x0b, 0x08, // SOF0, len=11, precision=8
      0x00, 0x01, // height = 1
      0x20, 0x01, // width = 8193
      0x01, 0x01, 0x11, 0x00,
      0xff, 0xd9, // EOI
    ]);
    const encodeSpy = vi.fn();
    const jpgRes = await copyOriginalImageToClipboard(
      { blob: new Blob([wideJpeg], { type: "image/jpeg" }) },
      { isTauri: false, encodeBlobToPng: encodeSpy, writeWebImageBlob },
    );
    expect(jpgRes.ok).toBe(false);
    expect(jpgRes.error).toMatch(/尺寸过大/);
    expect(encodeSpy).not.toHaveBeenCalled();

    // Minimal WebP VP8X claiming 8193 x 1 -> rejected before encode
    const wideWebp = new Uint8Array(30);
    wideWebp.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0]);
    const wMinus1 = 8193 - 1;
    wideWebp[24] = wMinus1 & 0xff;
    wideWebp[25] = (wMinus1 >> 8) & 0xff;
    wideWebp[26] = (wMinus1 >> 16) & 0xff;
    wideWebp[27] = 0; // height - 1 = 0 => height = 1
    const webpRes = await copyOriginalImageToClipboard(
      { blob: new Blob([wideWebp], { type: "image/webp" }) },
      { isTauri: false, encodeBlobToPng: encodeSpy, writeWebImageBlob },
    );
    expect(webpRes.ok).toBe(false);
    expect(webpRes.error).toMatch(/尺寸过大/);
    expect(encodeSpy).not.toHaveBeenCalled();

    // Unrecognized / corrupt bytes rejected cleanly
    const badRes = await copyOriginalImageToClipboard(
      { blob: new Blob([new TextEncoder().encode("not an image")], { type: "image/png" }) },
      { isTauri: false, writeWebImageBlob },
    );
    expect(badRes.ok).toBe(false);
    expect(writeWebImageBlob).not.toHaveBeenCalled();
  });

  it("P1-4: enforces cumulative 16 MiB rich-copy image budget across duplicate references to the same data URL", async () => {
    const bigDataUrl = `data:image/png;base64,${"A".repeat(6 * 1024 * 1024)}`;
    const html = `<p>正文</p><img src="${bigDataUrl}"><img src="${bigDataUrl}"><img src="${bigDataUrl}">`;
    let outHtml = "";
    const res = await copyRichContentToClipboard({
      html,
      isTauri: false,
      writeWebRich: async (h) => { outHtml = h; },
    });
    expect(res.ok).toBe(true);
    // 2 * 6 MiB = 12 MiB <= 16 MiB, 3rd would be 18 MiB > 16 MiB -> 2 emitted, 1 dropped as missingImages
    const imgCount = (outHtml.match(/<img\b/g) ?? []).length;
    expect(imgCount).toBe(2);
    expect(outHtml.length).toBeLessThan(16 * 1024 * 1024);
    expect(res.missingImages).toBe(1);
  });

  it("P1-6: enforces bounded timeout across hung clipboard writes without late commit or fallback retry", async () => {
    const neverWrite = vi.fn(() => new Promise<void>(() => {}));
    const richRes = await copyRichContentToClipboard({
      html: "<p>正文</p>",
      isTauri: false,
      timeoutMs: 30,
      writeWebRich: neverWrite,
    });
    expect(richRes.ok).toBe(false);
    expect(richRes.error).toMatch(/超时/);

    const imgRes = await copyOriginalImageToClipboard(
      { blob: new Blob([PNG_1X1], { type: "image/png" }) },
      { isTauri: false, timeoutMs: 30, writeWebImageBlob: neverWrite },
    );
    expect(imgRes.ok).toBe(false);
    expect(imgRes.error).toMatch(/超时/);
  });

  it("P1-7: strips local filesystem image paths from rich-copy text/plain while keeping code blocks and full-width spaces", async () => {
    const written: Array<{ html: string; plain: string }> = [];
    const built = buildAssistantRichCopySource({
      id: "m-plain",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [
        {
          type: "text",
          text: [
            "　　第一段结论 ![架构图](/Users/demo/secret.png) 以及 ![](file:///Users/demo/b.png)",
            "",
            "```md",
            "![示例](/Users/demo/keep-in-code.png)",
            "```",
          ].join("\n"),
        },
      ],
    });
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { written.push({ html, plain }); },
    });
    expect(res.ok).toBe(true);
    expect(written[0]!.plain).toContain("　　第一段结论 架构图");
    expect(written[0]!.plain).not.toContain("/Users/demo/secret.png");
    expect(written[0]!.plain).not.toContain("file:///Users/demo/b.png");
    expect(written[0]!.plain).toContain("![示例](/Users/demo/keep-in-code.png)");
  });

  it("P2-1: sanitizes extracted article root element attributes and strips CSS image-set() references", async () => {
    let outHtml = "";
    const res = await copyRichContentToClipboard({
      html: `<!doctype html><html><head><style>p{background-image:image-set("https://evil.test/bg.png" 1x);}</style></head><body><article onclick="alert(1)" style="background-image:-webkit-image-set('https://evil.test/a.png' 1x)"><p>安全内容</p></article></body></html>`,
      allowStyleTags: true,
      extractArticle: true,
      isTauri: false,
      writeWebRich: async (h) => { outHtml = h; },
    });
    expect(res.ok).toBe(true);
    expect(outHtml).toContain("安全内容");
    expect(outHtml).not.toContain("onclick");
    expect(outHtml).not.toContain("evil.test");
    expect(outHtml).not.toContain("image-set");
  });

  it("P2-5: emits explicit dark text color when a light child sits inside a dark parent with white text", () => {
    const root = document.createElement("div");
    const child = document.createElement("p");
    child.textContent = "亮底卡片文字";
    root.append(child);

    const { html } = serializeRichCopyHtml(root, {
      styleOf: (el) => {
        if (el === root) {
          return makeStyle({
            display: "block",
            "background-color": "rgb(24, 24, 27)",
            color: "rgb(255, 255, 255)",
          });
        }
        return makeStyle({
          display: "block",
          "background-color": "rgb(255, 255, 255)",
          color: "rgb(255, 255, 255)",
        });
      },
    });
    expect(html).toContain("<p style=\"color:rgb(24, 24, 27);");
    expect(html).toContain("background-color:rgb(255, 255, 255)\">亮底卡片文字</p>");
  });

  it("P2-6: preserves Markdown table center and right column alignments", () => {
    const html = markdownToRichHtml("| 左 | 居中 | 右对齐 |\n| :--- | :---: | ---: |\n| A | B | C |");
    expect(html).toContain('<th style="text-align:center">居中</th>');
    expect(html).toContain('<th style="text-align:right">右对齐</th>');
    expect(html).toContain('<td style="text-align:center">B</td>');
    expect(html).toContain('<td style="text-align:right">C</td>');
  });

  it("P2-7: rejects pure &nbsp;/U+3000 whitespace pages as empty while preserving leading U+3000 on real content", async () => {
    const writeWebRich = vi.fn(async () => {});
    const emptyRes = await copyRichContentToClipboard({
      html: "<article><p>&nbsp;&nbsp;　　</p></article>",
      extractArticle: true,
      isTauri: false,
      writeWebRich,
    });
    expect(emptyRes.ok).toBe(false);
    expect(writeWebRich).not.toHaveBeenCalled();

    let capturedPlain = "";
    const realRes = await copyRichContentToClipboard({
      html: "<article><p>　　首行缩进正文</p></article>",
      extractArticle: true,
      isTauri: false,
      writeWebRich: async (_html, plain) => { capturedPlain = plain; },
    });
    expect(realRes.ok).toBe(true);
    expect(capturedPlain.startsWith("　　首行缩进正文")).toBe(true);
  });

  it("P1-5: re-validates request freshness after Tauri Image.new resolves, skips stale writeImage, and always closes handle", async () => {
    let stillValid = true;
    const closeSpy = vi.fn(async () => {});
    const writeNativeSpy = vi.fn(async () => {});
    let resolveNative!: (handle: { close: () => Promise<void> }) => void;

    const pending = copyOriginalImageToClipboard(
      { blob: new Blob([PNG_1X1], { type: "image/png" }) },
      {
        isTauri: true,
        shouldCommit: () => stillValid,
        decodeBlobToRgba: async () => ({ rgba: new Uint8Array(4), width: 1, height: 1 }),
        createTauriImage: () => new Promise((r) => { resolveNative = r; }),
        writeTauriNativeImage: writeNativeSpy,
      },
    );

    await vi.waitFor(() => expect(resolveNative).toBeTypeOf("function"));
    // User switches image while Image.new is still resolving
    stillValid = false;
    resolveNative({ close: closeSpy });
    const res = await pending;

    expect(res.ok).toBe(false);
    expect(res.aborted).toBe(true);
    expect(writeNativeSpy).not.toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("P2-2: cleans up iframe timers/listeners cleanly without unhandled rejections when document.body.append throws", async () => {
    const origUserAgent = navigator.userAgent;
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 AppleWebKit/605.1.15" });
    const appendSpy = vi.spyOn(document.body, "append").mockImplementationOnce(() => {
      throw new Error("append blocked");
    });
    try {
      let outHtml = "";
      const res = await copyRichContentToClipboard({
        html: "<p>　　容错回退内容</p>",
        isTauri: false,
        writeWebRich: async (h) => { outHtml = h; },
      });
      expect(res.ok).toBe(true);
      expect(outHtml).toContain("　　容错回退内容");
      expect(document.querySelectorAll("iframe").length).toBe(0);
    } finally {
      appendSpy.mockRestore();
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: origUserAgent });
    }
  });
});

describe("R4 precision hardening regressions (3 P1 + 4 P2)", () => {
  const PNG_1X1 = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_1X1_URL = `data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`;
  // Valid 1x1 JPEG header bytes
  const JPEG_1X1 = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01,
    0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
  ]);

  it("R4 P1-2: handles reference-style, nested-bracket alt, and parenthesized-dir Markdown local images without leaking paths in HTML or text/plain", async () => {
    const md = [
      "　　摘要：![cap][pic]、![Forecast [Q4]](/Users/demo/forecast.png) 与 ![c](/Users/demo/(2026)/charts/chart.png)",
      "",
      "[pic]: /Users/demo/a.png",
      "",
      "```md",
      "[code-ref]: /Users/demo/keep-in-code.png",
      "![keep][code-ref]",
      "```",
    ].join("\n");

    const written: Array<{ html: string; plain: string }> = [];
    const built = buildAssistantRichCopySource({
      id: "r4-md-img",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const blockedRes = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { written.push({ html, plain }); },
    });
    expect(blockedRes.ok).toBe(true);
    expect(blockedRes.missingImages).toBe(3);
    expect(written[0]!.html).not.toContain("/Users/demo/a.png");
    expect(written[0]!.html).not.toContain("/Users/demo/forecast.png");
    expect(written[0]!.html).not.toContain("/Users/demo/(2026)/charts/chart.png");
    expect(written[0]!.html).not.toContain("[pic]:");
    expect(written[0]!.plain).toContain("　　摘要：cap、Forecast [Q4] 与 c");
    expect(written[0]!.plain).not.toContain("/Users/demo/a.png");
    expect(written[0]!.plain).not.toContain("/Users/demo/forecast.png");
    expect(written[0]!.plain).not.toContain("/Users/demo/(2026)/charts/chart.png");
    expect(written[0]!.plain).toContain("[code-ref]: /Users/demo/keep-in-code.png");

    // When local images ARE allowed, all 3 paths resolve cleanly via fetchLocalDataUrl
    const fetchedPaths: string[] = [];
    const allowedRes = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetchedPaths.push(p); return PNG_1X1_URL; },
      writeWebRich: async () => {},
    });
    expect(allowedRes.ok).toBe(true);
    expect(allowedRes.missingImages).toBe(0);
    expect(fetchedPaths).toEqual([
      "/Users/demo/a.png",
      "/Users/demo/forecast.png",
      "/Users/demo/(2026)/charts/chart.png",
    ]);
  });

  it("R4 P1-3: enforces bounded timeout on hung createImageBitmap, canvas.toBlob, and hung Tauri Image.close()", async () => {
    // 1) Hung createImageBitmap
    const lateClose = vi.fn();
    let resolveBitmap!: (bm: { width: number; height: number; close: () => void }) => void;
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(() => new Promise((r) => { resolveBitmap = r; })),
    );
    try {
      const bmTimeout = await copyOriginalImageToClipboard(
        { blob: new Blob([PNG_1X1], { type: "image/png" }) },
        { isTauri: true, timeoutMs: 30, writeTauriRgba: vi.fn(async () => {}) },
      );
      expect(bmTimeout.ok).toBe(false);
      expect(bmTimeout.error).toMatch(/超时/);
      // Late resolution after timeout must still close the leaked bitmap
      resolveBitmap({ width: 1, height: 1, close: lateClose });
      await new Promise((r) => setTimeout(r, 10));
      expect(lateClose).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    // 2) Hung canvas.toBlob during JPEG -> PNG conversion must abort cleanly at timeoutMs
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() })),
    );
    const getCtxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(() => {
      // intentionally never invokes callback
    });
    try {
      const toBlobTimeout = await copyOriginalImageToClipboard(
        { blob: new Blob([JPEG_1X1], { type: "image/jpeg" }) },
        { isTauri: false, timeoutMs: 30, writeWebImageBlob: vi.fn(async () => {}) },
      );
      expect(toBlobTimeout.ok).toBe(false);
      expect(toBlobTimeout.error).toMatch(/超时/);
    } finally {
      toBlobSpy.mockRestore();
      getCtxSpy.mockRestore();
      vi.unstubAllGlobals();
    }

    // 3) Hung Tauri nativeImage.close() must not block past timeoutMs or return ok=true
    const closeSpy = vi.fn(() => new Promise<void>(() => {}));
    const closeTimeout = await copyOriginalImageToClipboard(
      { blob: new Blob([PNG_1X1], { type: "image/png" }) },
      {
        isTauri: true,
        timeoutMs: 30,
        decodeBlobToRgba: async () => ({ rgba: new Uint8Array(4), width: 1, height: 1 }),
        createTauriImage: async () => ({ close: closeSpy }),
        writeTauriNativeImage: async () => {},
      },
    );
    expect(closeTimeout.ok).toBe(false);
    expect(closeTimeout.error).toMatch(/超时/);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("R4 P2-1: accepts typed { artifact, profile } source without src/blob/localPath", async () => {
    const fetchArtifactContent = vi.fn(async () => ({
      slug: "report-chart",
      version: 3,
      path: "img/out.png",
      mime_type: "image/png",
      encoding: "base64" as const,
      content: Buffer.from(PNG_1X1).toString("base64"),
      size_bytes: PNG_1X1.length,
      sha256: "abc",
    }));
    const writeWebImageBlob = vi.fn(async () => {});
    const res = await copyOriginalImageToClipboard(
      { artifact: { slug: "report-chart", version: 3, path: "img/out.png" }, profile: "work" },
      { isTauri: false, fetchArtifactContent, writeWebImageBlob },
    );
    expect(res.ok).toBe(true);
    expect(fetchArtifactContent).toHaveBeenCalledWith("report-chart", 3, "img/out.png", "work", expect.any(AbortSignal));
    expect(writeWebImageBlob).toHaveBeenCalledTimes(1);
  });

  it("R4 P2-2: checks binary header format instead of MIME for Web PNG passthrough", async () => {
    // Valid JPEG bytes falsely labeled as image/png must NOT pass through raw; must go through encodeBlobToPng
    const encodeSpy = vi.fn(async () => ({
      blob: new Blob([PNG_1X1], { type: "image/png" }),
      width: 1,
      height: 1,
    }));
    const writeWebImageBlob = vi.fn(async () => {});
    const res = await copyOriginalImageToClipboard(
      { blob: new Blob([JPEG_1X1], { type: "image/png" }) },
      { isTauri: false, encodeBlobToPng: encodeSpy, writeWebImageBlob },
    );
    expect(res.ok).toBe(true);
    expect(encodeSpy).toHaveBeenCalledTimes(1);
    expect(writeWebImageBlob).toHaveBeenCalledTimes(1);
  });

  it("R4 P2-4: stops fetching remaining distinct local images once 16 MiB cumulative cache budget is exhausted", async () => {
    const eightMiBUrl = `data:image/png;base64,${"A".repeat(8 * 1024 * 1024 - 22)}`;
    const fetchLocal = vi.fn(async () => eightMiBUrl);
    const res = await copyRichContentToClipboard({
      html: `<p>正文</p><img src="/Users/demo/1.png"><img src="/Users/demo/2.png"><img src="/Users/demo/3.png">`,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: fetchLocal,
      writeWebRich: async () => {},
    });
    expect(res.ok).toBe(true);
    // 1.png (8 MiB) + 2.png (8 MiB) = 16 MiB budget full -> 3.png must NOT even be fetched!
    expect(fetchLocal).toHaveBeenCalledTimes(2);
    expect(res.missingImages).toBe(1);
  });
});

describe("R5 Markdown parser P1 regressions (Windows/spaced paths, linked images, multiline/blockquote defs, 4-backtick fences)", () => {
  const PNG_1X1 = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_1X1_URL = `data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`;

  it("R5 P1-1a: handles Windows backslash paths, <C:\\...>, and bare spaced local paths without leaking paths", async () => {
    const md = [
      "　　清单：",
      "![结果1](C:\\图片\\生成.png)",
      "![结果2](<C:\\图片\\带尖括号.png>)",
      "![结果3](C:/图片/生成 结果.png)",
      "![照片4](/Users/demo/my photo.png)",
    ].join("\n\n");

    const built = buildAssistantRichCopySource({
      id: "r5-win-space",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const writtenBlocked: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { writtenBlocked.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(4);
    for (const leaked of ["C:\\图片", "生成.png", "带尖括号.png", "生成 结果.png", "my photo.png"]) {
      expect(writtenBlocked[0]!.html).not.toContain(leaked);
      expect(writtenBlocked[0]!.plain).not.toContain(leaked);
    }
    expect(writtenBlocked[0]!.plain).toContain("结果1");
    expect(writtenBlocked[0]!.plain).toContain("照片4");

    const fetched: string[] = [];
    const allowed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async () => {},
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.missingImages).toBe(0);
    expect(fetched).toEqual([
      "C:/图片/生成.png",
      "C:/图片/带尖括号.png",
      "C:/图片/生成 结果.png",
      "/Users/demo/my photo.png",
    ]);
  });

  it("R5 P1-1b: handles linked local images ([![alt](/Users/demo/a.png)](https://example.com)) in both approved and fallback modes", async () => {
    const md = "点击查看：[![架构总览](/Users/demo/a.png)](https://example.com/docs)";
    const built = buildAssistantRichCopySource({
      id: "r5-linked-img",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    // Unapproved: falls back to safe alt text inside <a>, zero path leak in HTML or text/plain
    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(1);
    expect(blockedOut[0]!.html).toContain('href="https://example.com/docs"');
    expect(blockedOut[0]!.html).toContain("架构总览");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/a.png");
    expect(blockedOut[0]!.plain).toContain("[架构总览](https://example.com/docs)");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/a.png");

    // Approved: renders <a href="..."><img src="data:image/png;..." alt="架构总览"></a>
    let approvedHtml = "";
    const approved = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async () => PNG_1X1_URL,
      writeWebRich: async (html) => { approvedHtml = html; },
    });
    expect(approved.ok).toBe(true);
    expect(approved.missingImages).toBe(0);
    expect(approvedHtml).toContain('href="https://example.com/docs"');
    expect(approvedHtml).toContain(PNG_1X1_URL);
  });

  it("R5 P1-1c: resolves multi-line reference definitions and blockquote-scoped reference definitions cleanly", async () => {
    const md = [
      "正文图：![图一][pic1]",
      "",
      "[pic1]:",
      "  /Users/demo/multiline.png",
      "",
      "> 引用说明：![图二][pic2]",
      ">",
      "> [pic2]: /Users/demo/quoted.png",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r5-ref-defs",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(2);
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/multiline.png");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/quoted.png");
    expect(blockedOut[0]!.html).not.toContain("[pic1]:");
    expect(blockedOut[0]!.html).not.toContain("[pic2]:");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/multiline.png");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/quoted.png");
    expect(blockedOut[0]!.plain).toContain("图一");
    expect(blockedOut[0]!.plain).toContain("图二");

    const fetched: string[] = [];
    const allowed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async () => {},
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.missingImages).toBe(0);
    expect(fetched).toEqual(["/Users/demo/multiline.png", "/Users/demo/quoted.png"]);
  });

  it("R5 P1-2: does not close 4-backtick code fences on inner 3-backtick fences and never triggers fetchLocalDataUrl for tutorial examples", async () => {
    const md = [
      "下面是 Markdown 写法示例：",
      "",
      "````md",
      "```md",
      "![示例图](/Users/demo/should-never-read.png)",
      "```",
      "![外层示例图](/Users/demo/still-inside-4-ticks.png)",
      "[fake]: /Users/demo/fake-def.png",
      "![引用示例][fake]",
      "````",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r5-four-ticks",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const fetchLocal = vi.fn(async () => PNG_1X1_URL);
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: fetchLocal,
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });

    expect(res.ok).toBe(true);
    expect(fetchLocal).not.toHaveBeenCalled();
    expect(res.missingImages).toBe(0);
    expect(out[0]!.html).not.toContain("<img");
    expect(out[0]!.html).toContain("<pre");
    expect(out[0]!.plain).toBe(md);
  });
});

describe("R6 CommonMark container, indented code, multiline & nested-alt P1 regressions", () => {
  const PNG_1X1 = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_1X1_URL = `data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`;

  it("R6 P1-1a: deeper blockquote lines inside backtick/tilde fences never close the outer fence", async () => {
    const md = [
      "````md",
      "> ````",
      "![ex](/Users/demo/ex.png)",
      "````",
      "",
      "~~~~md",
      "> ~~~~",
      "![ex2](/Users/demo/ex2.png)",
      "~~~~",
      "",
      "> ````md",
      ">> ````",
      "> ![ex3](/Users/demo/ex3.png)",
      "> ````",
      "",
      "![real](/Users/demo/real.png)",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r6-deeper-bq-fence",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const fetched: string[] = [];
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });

    expect(res.ok).toBe(true);
    expect(fetched).toEqual(["/Users/demo/real.png"]);
    expect(out[0]!.plain).toContain("![ex](/Users/demo/ex.png)");
    expect(out[0]!.plain).not.toContain("/Users/demo/real.png");
    expect(out[0]!.plain).toContain("real");
  });

  it("R6 P1-1b: protects 4-space list-nested fences and CommonMark indented code blocks (zero reads on examples, 1 read on real image)", async () => {
    const md = [
      "1.  Example",
      "",
      "    ```",
      "    ![list-ex](/Users/demo/list-ex.png)",
      "    ```",
      "",
      "    > ```",
      "    > ![list-bq-ex](/Users/demo/list-bq-ex.png)",
      "    > ```",
      "",
      "        ![list-indent-ex](/Users/demo/list-indent-ex.png)",
      "",
      "-     ![list-5sp](/Users/demo/list-5sp.png)",
      "",
      "普通段落：",
      "",
      "    ![indent-ex](/Users/demo/indent-ex.png)",
      "",
      "    ```",
      "    ![indent-fence-ex](/Users/demo/indent-fence-ex.png)",
      "    [code-ref]: /Users/demo/code-ref.png",
      "",
      "![real](/Users/demo/real.png)",
      "![not-a-ref][code-ref]",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r6-indented-code",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const fetched: string[] = [];
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });

    expect(res.ok).toBe(true);
    expect(fetched).toEqual(["/Users/demo/real.png"]);
    expect(res.missingImages).toBe(0);
    expect(out[0]!.plain).toContain("![list-ex](/Users/demo/list-ex.png)");
    expect(out[0]!.plain).toContain("![list-bq-ex](/Users/demo/list-bq-ex.png)");
    expect(out[0]!.plain).toContain("![list-indent-ex](/Users/demo/list-indent-ex.png)");
    expect(out[0]!.plain).toContain("![list-5sp](/Users/demo/list-5sp.png)");
    expect(out[0]!.plain).toContain("![indent-ex](/Users/demo/indent-ex.png)");
    expect(out[0]!.plain).not.toContain("/Users/demo/real.png");
  });

  it("R6 P1-2a: parses tab-after-blockquote and list-nested reference definitions cleanly without leaking paths", async () => {
    const md = [
      "正文：![r1][pic1] ![r2][pic2] ![r3][pic3] ![r4][pic4]",
      "",
      ">\t[pic1]: /Users/demo/tab-bq.png",
      "",
      "- [pic2]:",
      "  /Users/demo/list-multi.png",
      "",
      "> - [pic3]: /Users/demo/bq-list.png",
      "",
      "- > [pic4]: /Users/demo/list-bq.png",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r6-tab-list-ref",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(4);
    for (const leak of [
      "/Users/demo/tab-bq.png",
      "/Users/demo/list-multi.png",
      "/Users/demo/bq-list.png",
      "/Users/demo/list-bq.png",
      "[pic1]:",
      "[pic2]:",
      "[pic3]:",
      "[pic4]:",
    ]) {
      expect(blockedOut[0]!.html).not.toContain(leak);
      expect(blockedOut[0]!.plain).not.toContain(leak);
    }
    expect(blockedOut[0]!.plain).toContain("正文：r1 r2 r3 r4");

    const fetched: string[] = [];
    const allowed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async () => {},
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.missingImages).toBe(0);
    expect(fetched).toEqual([
      "/Users/demo/tab-bq.png",
      "/Users/demo/list-multi.png",
      "/Users/demo/bq-list.png",
      "/Users/demo/list-bq.png",
    ]);
  });

  it("R6 P1-2b: parses multiline linked image destinations and multiline titles without leaking paths", async () => {
    const md = [
      "　　段落一：[![alt1](/Users/demo/a.png",
      '  "多行标题")](https://example.com/1)',
      "",
      "段落二：[![alt2](",
      "  /Users/demo/b.png",
      ")](https://example.com/2)",
      "",
      "- [![alt3](/Users/demo/c.png",
      '  "列表内标题")](https://example.com/3)',
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r6-multiline-link-img",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(3);
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/a.png");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/b.png");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/c.png");
    expect(blockedOut[0]!.html).toContain("alt1");
    expect(blockedOut[0]!.html).toContain("alt2");
    expect(blockedOut[0]!.html).toContain("alt3");
    expect(blockedOut[0]!.plain).toContain("　　段落一：[alt1](https://example.com/1)");
    expect(blockedOut[0]!.plain).toContain("段落二：[alt2](https://example.com/2)");
    expect(blockedOut[0]!.plain).toContain("- [alt3](https://example.com/3)");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/a.png");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/b.png");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/c.png");

    const fetched: string[] = [];
    const allowed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async () => {},
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.missingImages).toBe(0);
    expect(fetched).toEqual(["/Users/demo/a.png", "/Users/demo/b.png", "/Users/demo/c.png"]);
  });

  it("R6 P1-2c: extracts CommonMark plain alt text for nested images in alt labels without fetching inner image or leaking paths", async () => {
    const md = "[![outer ![ex](/Users/demo/ex.png)](/Users/demo/cover.png)](https://example.com)";
    const built = buildAssistantRichCopySource({
      id: "r6-nested-alt",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    // Approved mode: reads ONLY cover.png (never ex.png), alt="outer ex"
    const fetched: string[] = [];
    const approvedOut: Array<{ html: string; plain: string }> = [];
    const approved = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { approvedOut.push({ html, plain }); },
    });
    expect(approved.ok).toBe(true);
    expect(fetched).toEqual(["/Users/demo/cover.png"]);
    expect(approvedOut[0]!.html).toContain('alt="outer ex"');
    expect(approvedOut[0]!.html).not.toContain("/Users/demo/ex.png");
    expect(approvedOut[0]!.plain).toBe("[outer ex](https://example.com)");

    // Blocked/failed mode: 0 reads, link fallback text is "outer ex" with zero path leakage
    const blockedOut: Array<{ html: string; plain: string }> = [];
    const fetchBlocked = vi.fn(async () => PNG_1X1_URL);
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      fetchLocalDataUrl: fetchBlocked,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(fetchBlocked).not.toHaveBeenCalled();
    expect(blocked.missingImages).toBe(1);
    expect(blockedOut[0]!.html).toContain(">outer ex</a>");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/ex.png");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/cover.png");
    expect(blockedOut[0]!.plain).toBe("[outer ex](https://example.com)");
  });
});

describe("R7 Streamdown mdast AST alignment regressions", () => {
  const PNG_1X1 = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
    0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
    0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
  const PNG_1X1_URL = `data:image/png;base64,${Buffer.from(PNG_1X1).toString("base64")}`;

  it("R7-1: protects 4-space indented code block immediately after a Setext heading", async () => {
    const md = [
      "Example",
      "===",
      "    ![ex](/Users/demo/ex.png)",
      "",
      "![real](/Users/demo/real.png)",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r7-setext-indented",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const fetched: string[] = [];
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });

    expect(res.ok).toBe(true);
    expect(fetched).toEqual(["/Users/demo/real.png"]);
    expect(res.missingImages).toBe(0);
    expect(out[0]!.html).toContain("<h1");
    expect(out[0]!.html).toContain("<pre");
    expect(out[0]!.plain).toContain("    ![ex](/Users/demo/ex.png)");
    expect(out[0]!.plain).not.toContain("/Users/demo/real.png");
  });

  it("R7-2: ignores reference definitions inside multiline inline code spans", async () => {
    const md = [
      "`Reference",
      "[pic]: /Users/demo/ref.png",
      "end`",
      "",
      "![r][pic]",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r7-multiline-inline-code-def",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const fetchLocal = vi.fn(async () => PNG_1X1_URL);
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: fetchLocal,
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });

    expect(res.ok).toBe(true);
    expect(fetchLocal).not.toHaveBeenCalled();
    expect(res.missingImages).toBe(0);
    expect(out[0]!.html).not.toContain("<img");
    expect(out[0]!.html).toContain("<code");
    expect(out[0]!.plain).toBe(md);
  });

  it("R7-3: isolates literal backticks across sibling list items so middle local images are still stripped and loaded", async () => {
    const md = [
      "> - literal `",
      "> - ![real](/Users/demo/real.png)",
      "> - literal `",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r7-sibling-list-ticks",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(1);
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/real.png");
    expect(blockedOut[0]!.plain).not.toContain("/Users/demo/real.png");
    expect(blockedOut[0]!.plain).toContain("> - literal `");
    expect(blockedOut[0]!.plain).toContain("> - real");

    const fetched: string[] = [];
    const allowedOut: Array<{ html: string; plain: string }> = [];
    const allowed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { allowedOut.push({ html, plain }); },
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.missingImages).toBe(0);
    expect(fetched).toEqual(["/Users/demo/real.png"]);
    expect(allowedOut[0]!.html).toContain(PNG_1X1_URL);
  });

  it("R7-4: merges lazy blockquote continuation lines for multiline linked local images", async () => {
    const md = '> [![alt](/Users/demo/a.png\n  "title")](https://example.com)';

    const built = buildAssistantRichCopySource({
      id: "r7-lazy-bq-link",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.missingImages).toBe(1);
    expect(blockedOut[0]!.html).toContain('href="https://example.com"');
    expect(blockedOut[0]!.html).toContain(">alt</a>");
    expect(blockedOut[0]!.html).not.toContain("/Users/demo/a.png");
    expect(blockedOut[0]!.plain).toBe("> [alt](https://example.com)");

    const fetched: string[] = [];
    const allowedOut: Array<{ html: string; plain: string }> = [];
    const allowed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { allowedOut.push({ html, plain }); },
    });
    expect(allowed.ok).toBe(true);
    expect(allowed.missingImages).toBe(0);
    expect(fetched).toEqual(["/Users/demo/a.png"]);
    expect(allowedOut[0]!.html).toContain('href="https://example.com"');
    expect(allowedOut[0]!.html).toContain(PNG_1X1_URL);
    expect(allowedOut[0]!.html).toContain('alt="alt"');
  });

  it("R7-5: resolves 8-level nested image alt text with zero inner reads or path leaks across approved, blocked, and failed modes", async () => {
    const md = [
      "[![L1 ![L2 ![L3 ![L4 ![L5 ![L6 ![L7 ![L8](/Users/demo/8.png)](/Users/demo/7.png)](/Users/demo/6.png)](/Users/demo/5.png)](/Users/demo/4.png)](/Users/demo/3.png)](/Users/demo/2.png)](/Users/demo/1.png)](https://example.com/deep)",
      "",
      "![outer ![ex](/Users/demo/inner-ext.png)](https://example.com/ok.png)",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r7-nested-8",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const innerLeaks = [
      "/Users/demo/2.png",
      "/Users/demo/3.png",
      "/Users/demo/4.png",
      "/Users/demo/5.png",
      "/Users/demo/6.png",
      "/Users/demo/7.png",
      "/Users/demo/8.png",
      "/Users/demo/inner-ext.png",
    ];

    // 1. Approved: fetches ONLY 1.png, alt="L1 L2 L3 L4 L5 L6 L7 L8"
    const fetched: string[] = [];
    const approvedOut: Array<{ html: string; plain: string }> = [];
    const approved = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return PNG_1X1_URL; },
      writeWebRich: async (html, plain) => { approvedOut.push({ html, plain }); },
    });
    expect(approved.ok).toBe(true);
    expect(approved.missingImages).toBe(0);
    expect(fetched).toEqual(["/Users/demo/1.png"]);
    expect(approvedOut[0]!.html).toContain('alt="L1 L2 L3 L4 L5 L6 L7 L8"');
    expect(approvedOut[0]!.html).toContain('alt="outer ex"');
    expect(approvedOut[0]!.plain).toContain("[L1 L2 L3 L4 L5 L6 L7 L8](https://example.com/deep)");
    expect(approvedOut[0]!.plain).toContain("![outer ex](https://example.com/ok.png)");
    for (const leak of [...innerLeaks, "/Users/demo/1.png"]) {
      expect(approvedOut[0]!.html).not.toContain(leak);
      expect(approvedOut[0]!.plain).not.toContain(leak);
    }

    // 2. Blocked: 0 reads, link falls back to plain alt text
    const blockedOut: Array<{ html: string; plain: string }> = [];
    const fetchBlocked = vi.fn(async () => PNG_1X1_URL);
    const blocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: false,
      isTauri: false,
      fetchLocalDataUrl: fetchBlocked,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(fetchBlocked).not.toHaveBeenCalled();
    expect(blocked.missingImages).toBe(1);
    expect(blockedOut[0]!.html).toContain(">L1 L2 L3 L4 L5 L6 L7 L8</a>");
    for (const leak of [...innerLeaks, "/Users/demo/1.png"]) {
      expect(blockedOut[0]!.html).not.toContain(leak);
      expect(blockedOut[0]!.plain).not.toContain(leak);
    }

    // 3. Failed fetch: 1 read (1.png), link falls back to plain alt text with zero leaks
    const failedFetched: string[] = [];
    const failedOut: Array<{ html: string; plain: string }> = [];
    const failed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => {
        failedFetched.push(p);
        throw new Error("ENOENT");
      },
      writeWebRich: async (html, plain) => { failedOut.push({ html, plain }); },
    });
    expect(failed.ok).toBe(true);
    expect(failedFetched).toEqual(["/Users/demo/1.png"]);
    expect(failed.missingImages).toBe(1);
    expect(failedOut[0]!.html).toContain(">L1 L2 L3 L4 L5 L6 L7 L8</a>");
    for (const leak of [...innerLeaks, "/Users/demo/1.png"]) {
      expect(failedOut[0]!.html).not.toContain(leak);
      expect(failedOut[0]!.plain).not.toContain(leak);
    }
  });
});

describe("R8 destination preprocessing path fidelity regressions", () => {
  const makeUniquePngDataUrl = (seed: number): string => {
    const bytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
      0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
      0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
      0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
      0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82, seed & 0xff,
    ]);
    return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
  };

  it("R8 P1: requests exact chat-UI-aligned filesystem paths across all 7 Windows, percent-encoding, and CommonMark title cases", async () => {
    const cases: Array<{ name: string; md: string; expectedPath: string; seed: number }> = [
      {
        name: "angle-bracket Windows path with \\(new) directory and space",
        md: String.raw`![a](<C:\Users\me\(new)\demo file.png>)`,
        expectedPath: "C:/Users/me/(new)/demo file.png",
        seed: 11,
      },
      {
        name: "double-encoded percent (%2520) decoded exactly once to %20",
        md: "![p](/Users/demo/100%2520ok.png)",
        expectedPath: "/Users/demo/100%20ok.png",
        seed: 22,
      },
      {
        name: "single-encoded percent (%20) decoded exactly once to space",
        md: "![p](/Users/demo/100%20ok.png)",
        expectedPath: "/Users/demo/100 ok.png",
        seed: 33,
      },
      {
        name: "inline image with parenthesized CommonMark title",
        md: "![a](/Users/demo/a.png (title))",
        expectedPath: "/Users/demo/a.png",
        seed: 44,
      },
      {
        name: "reference definition with parenthesized CommonMark title",
        md: "![a][pic]\n\n[pic]: /Users/demo/a.png (title)",
        expectedPath: "/Users/demo/a.png",
        seed: 55,
      },
      {
        name: "inline image with escaped-quote CommonMark title",
        md: String.raw`![a](/Users/demo/a.png "say \"yes\"")`,
        expectedPath: "/Users/demo/a.png",
        seed: 66,
      },
      {
        name: "bare spaced Windows backslash path",
        md: String.raw`![a](C:\图片\生成 结果.png)`,
        expectedPath: "C:/图片/生成 结果.png",
        seed: 77,
      },
      {
        name: "POSIX-normalized Windows ref definition /C:/...",
        md: "![a][pic]\n\n[pic]: /C:/Users/me/_draft.png",
        expectedPath: "C:/Users/me/_draft.png",
        seed: 88,
      },
      {
        name: "POSIX-normalized Windows inline image /C:/... with escaped-quote title",
        md: String.raw`![a](/C:/Users/me/_draft.png "say \"yes\"")`,
        expectedPath: "C:/Users/me/_draft.png",
        seed: 89,
      },
    ];

    for (const c of cases) {
      const uniqueUrl = makeUniquePngDataUrl(c.seed);
      const fetched: string[] = [];
      const out: Array<{ html: string; plain: string }> = [];
      const built = buildAssistantRichCopySource({
        id: `r8-${c.seed}`,
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [{ type: "text", text: c.md }],
      });

      const res = await copyRichContentToClipboard({
        html: built.html,
        plainText: built.plainText,
        allowLocalFilePaths: true,
        isTauri: false,
        fetchLocalDataUrl: async (path) => {
          fetched.push(path);
          if (path !== c.expectedPath) {
            throw new Error(`Unexpected path for [${c.name}]: got ${path}, expected ${c.expectedPath}`);
          }
          return uniqueUrl;
        },
        writeWebRich: async (html, plain) => {
          out.push({ html, plain });
        },
      });

      expect(res.ok, c.name).toBe(true);
      expect(res.missingImages, c.name).toBe(0);
      expect(fetched, c.name).toEqual([c.expectedPath]);
      expect(out[0]!.html, c.name).toContain(uniqueUrl);
      expect(out[0]!.plain, c.name).not.toContain("/Users/demo/");
      expect(out[0]!.plain, c.name).not.toContain("C:\\");
      expect(out[0]!.plain, c.name).not.toContain("C:/");
    }
  });

  it("R9/R10 inline parity: normalizes all inline mixed-slash C:/...\\... Windows paths identically to normalizeMarkdownImageDestinations", async () => {
    const cases: Array<{ name: string; md: string; expectedPath: string; seed: number }> = [
      {
        name: "bare mixed-slash with \\_ underscore",
        md: String.raw`![a](C:/Users/me\_draft.png)`,
        expectedPath: "C:/Users/me/_draft.png",
        seed: 101,
      },
      {
        name: "angle-bracket mixed-slash with \\_ underscore",
        md: String.raw`![a](<C:/Users/me\_draft.png>)`,
        expectedPath: "C:/Users/me/_draft.png",
        seed: 102,
      },
      {
        name: "linked angle-bracket mixed-slash with \\_ underscore",
        md: String.raw`[![a](<C:/Users/me\_draft.png>)](https://example.com)`,
        expectedPath: "C:/Users/me/_draft.png",
        seed: 103,
      },
      {
        name: "angle-bracket mixed-slash with \\(new) dir and space",
        md: String.raw`![a](<C:/Users/me\(new)\demo file.png>)`,
        expectedPath: "C:/Users/me/(new)/demo file.png",
        seed: 104,
      },
      {
        name: "bare mixed-slash with \\- hyphen",
        md: String.raw`![a](C:/Users/me\-draft.png)`,
        expectedPath: "C:/Users/me/-draft.png",
        seed: 105,
      },
      {
        name: "bare mixed-slash with \\. dot",
        md: String.raw`![a](C:/Users/me\.preview.png)`,
        expectedPath: "C:/Users/me/.preview.png",
        seed: 106,
      },
      {
        name: "bare mixed-slash with \\_ and space",
        md: String.raw`![a](C:/Users/me\_draft copy.png)`,
        expectedPath: "C:/Users/me/_draft copy.png",
        seed: 107,
      },
      {
        name: "bare mixed-slash with non-punct \\d",
        md: String.raw`![a](C:/Users/me\draft.png)`,
        expectedPath: "C:/Users/me/draft.png",
        seed: 108,
      },
      {
        name: "two normalized Windows images on one line preserve surrounding text",
        md: String.raw`前文 ![a](<C:\Users\me\(new)\demo file.png>) 中间 ![b](C:\图片\生成.png) 后文`,
        expectedPath: "MULTI",
        seed: 109,
      },
    ];

    for (const c of cases) {
      const uniqueUrl = makeUniquePngDataUrl(c.seed);
      const uniqueUrlB = makeUniquePngDataUrl(c.seed + 1);
      const fetched: string[] = [];
      const out: Array<{ html: string; plain: string }> = [];
      const built = buildAssistantRichCopySource({
        id: `r9-${c.seed}`,
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [{ type: "text", text: c.md }],
      });

      const res = await copyRichContentToClipboard({
        html: built.html,
        plainText: built.plainText,
        allowLocalFilePaths: true,
        isTauri: false,
        fetchLocalDataUrl: async (path) => {
          fetched.push(path);
          if (c.expectedPath === "MULTI") {
            if (path === "C:/Users/me/(new)/demo file.png") return uniqueUrl;
            if (path === "C:/图片/生成.png") return uniqueUrlB;
            throw new Error(`Unexpected multi path: ${path}`);
          }
          if (path !== c.expectedPath) {
            throw new Error(`Unexpected path for [${c.name}]: got ${path}, expected ${c.expectedPath}`);
          }
          return uniqueUrl;
        },
        writeWebRich: async (html, plain) => {
          out.push({ html, plain });
        },
      });

      expect(res.ok, c.name).toBe(true);
      expect(res.missingImages, c.name).toBe(0);
      if (c.expectedPath === "MULTI") {
        expect(fetched, c.name).toEqual(["C:/Users/me/(new)/demo file.png", "C:/图片/生成.png"]);
        expect(out[0]!.html, c.name).toContain(uniqueUrl);
        expect(out[0]!.html, c.name).toContain(uniqueUrlB);
        expect(out[0]!.plain, c.name).toBe("前文 a 中间 b 后文");
      } else {
        expect(fetched, c.name).toEqual([c.expectedPath]);
        expect(out[0]!.html, c.name).toContain(uniqueUrl);
      }
      expect(out[0]!.plain, c.name).not.toContain("C:/Users/");
      expect(out[0]!.plain, c.name).not.toContain("C:\\");
    }
  });

  it("R10 rehype-harden parity: blocks raw C: scheme images/defs with 0 local reads, 0 <img>, 0 path leaks, and safe alt fallback", async () => {
    const blockedCases: Array<{ name: string; md: string }> = [
      {
        name: "raw C: reference definition with mixed slash",
        md: String.raw`![alt-def][pic]` + "\n\n" + String.raw`[pic]: C:/Users/me\_draft.png`,
      },
      {
        name: "blockquote multiline ref def indented 1 space",
        md: "> [pic]:\n> <C:/Users/me\\_draft.png>\n\n![alt-bq1][pic]",
      },
      {
        name: "blockquote multiline ref def indented 2 spaces",
        md: "> [pic]:\n>  <C:/Users/me\\_draft.png>\n\n![alt-bq2][pic]",
      },
      {
        name: "blockquote multiline ref def indented 3 spaces",
        md: "> [pic]:\n>   <C:/Users/me\\_draft.png>\n\n![alt-bq3][pic]",
      },
      {
        name: "blockquote multiline ref def indented 4 spaces",
        md: "> [pic]:\n>    <C:/Users/me\\_draft.png>\n\n![alt-bq4][pic]",
      },
      {
        name: "blockquote multiline ref def with full Windows backslash",
        md: "> [pic]:\n>   <C:\\Users\\me\\_draft.png>\n\n![alt-bq-bs][pic]",
      },
      {
        name: "inline raw C: image with escaped-quote title (not rewritten by normalizeMarkdownImageDestinations)",
        md: String.raw`![alt-title](C:/Users/me/_draft.png "say \"yes\"")`,
      },
      {
        name: "inline raw C: mixed-slash image with escaped-quote title",
        md: String.raw`![alt-title-bs](C:/Users/me\_draft.png "say \"yes\"")`,
      },
    ];

    for (const c of blockedCases) {
      const fetchLocal = vi.fn(async () => makeUniquePngDataUrl(200));
      const out: Array<{ html: string; plain: string }> = [];
      const built = buildAssistantRichCopySource({
        id: `r10-blocked-${c.name}`,
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [{ type: "text", text: c.md }],
      });

      const res = await copyRichContentToClipboard({
        html: built.html,
        plainText: built.plainText,
        allowLocalFilePaths: true,
        isTauri: false,
        fetchLocalDataUrl: fetchLocal,
        writeWebRich: async (html, plain) => {
          out.push({ html, plain });
        },
      });

      expect(res.ok, c.name).toBe(true);
      expect(fetchLocal, c.name).not.toHaveBeenCalled();
      expect(res.missingImages, c.name).toBe(0);
      expect(out[0]!.html, c.name).not.toContain("<img");
      expect(out[0]!.html, c.name).not.toContain("Users");
      expect(out[0]!.html, c.name).not.toContain("draft.png");
      expect(out[0]!.html, c.name).toContain("alt-");
      expect(out[0]!.plain, c.name).not.toContain("Users");
      expect(out[0]!.plain, c.name).not.toContain("draft.png");
      expect(out[0]!.plain, c.name).not.toContain("[pic]:");
      expect(out[0]!.plain, c.name).toContain("alt-");
    }
  });

  it("R11 P1-1: preserves multiline destinations and inlineCode inside image alt via in-place masking without touching real code spans", async () => {
    const cases: Array<{ name: string; md: string; expectedPath: string; expectedAlt: string; seed: number }> = [
      {
        name: "multiline spaced POSIX destination",
        md: "![c](\n  /Users/demo/my photo.png\n)",
        expectedPath: "/Users/demo/my photo.png",
        expectedAlt: "c",
        seed: 211,
      },
      {
        name: "multiline mixed-slash Windows destination",
        md: "![d](\n  C:/Users/me\\_draft.png\n)",
        expectedPath: "C:/Users/me/_draft.png",
        expectedAlt: "d",
        seed: 212,
      },
      {
        name: "inlineCode inside image alt with spaced path",
        md: "![plot `v1`](/Users/demo/my photo.png)",
        expectedPath: "/Users/demo/my photo.png",
        expectedAlt: "plot v1",
        seed: 213,
      },
      {
        name: "linked image with inlineCode inside alt and spaced path",
        md: "[![plot `v1`](/Users/demo/my photo.png)](https://example.com/plot)",
        expectedPath: "/Users/demo/my photo.png",
        expectedAlt: "plot v1",
        seed: 214,
      },
    ];

    for (const c of cases) {
      const mdWithCode = [
        c.md,
        "",
        "行内代码示例：`![ex](/Users/demo/my photo.png)`",
        "",
        "```md",
        "![fence-ex](C:/Users/me\\_draft.png)",
        "```",
      ].join("\n");

      const uniqueUrl = makeUniquePngDataUrl(c.seed);
      const fetched: string[] = [];
      const out: Array<{ html: string; plain: string }> = [];
      const built = buildAssistantRichCopySource({
        id: `r11-p1-1-${c.seed}`,
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [{ type: "text", text: mdWithCode }],
      });

      const res = await copyRichContentToClipboard({
        html: built.html,
        plainText: built.plainText,
        allowLocalFilePaths: true,
        isTauri: false,
        fetchLocalDataUrl: async (path) => {
          fetched.push(path);
          if (path !== c.expectedPath) {
            throw new Error(`Unexpected path for [${c.name}]: got ${path}, expected ${c.expectedPath}`);
          }
          return uniqueUrl;
        },
        writeWebRich: async (html, plain) => {
          out.push({ html, plain });
        },
      });

      expect(res.ok, c.name).toBe(true);
      expect(res.missingImages, c.name).toBe(0);
      expect(fetched, c.name).toEqual([c.expectedPath]);
      expect(out[0]!.html, c.name).toContain(uniqueUrl);
      expect(out[0]!.html, c.name).toContain(`alt="${c.expectedAlt}"`);
      expect(out[0]!.plain, c.name).toContain(c.expectedAlt);
      expect(out[0]!.plain, c.name).toContain("`![ex](/Users/demo/my photo.png)`");
      expect(out[0]!.plain, c.name).toContain("![fence-ex](C:/Users/me\\_draft.png)");
      const firstLine = out[0]!.plain.split("\n")[0] ?? "";
      expect(firstLine, c.name).not.toContain("/Users/demo/");
      expect(firstLine, c.name).not.toContain("C:/Users/");
    }
  });

  it("R11 P1-2: strips blocked-scheme image reference definitions from text/plain regardless of order while keeping link-only definitions", async () => {
    const blockedDefs: Array<{ name: string; md: string; leakToken: string }> = [
      {
        name: "tauri: definition after image reference",
        md: "![alt-tauri][pic]\n\n[pic]: tauri://localhost/Users/demo/hidden.png",
        leakToken: "tauri://",
      },
      {
        name: "asset: definition before image reference",
        md: "[pic]: asset://localhost/a.png\n\n![alt-asset][pic]",
        leakToken: "asset://",
      },
      {
        name: "javascript: definition before image reference",
        md: "[pic]: javascript:blocked\n\n![alt-js][pic]",
        leakToken: "javascript:",
      },
    ];

    for (const c of blockedDefs) {
      const fetchLocal = vi.fn(async () => makeUniquePngDataUrl(220));
      const out: Array<{ html: string; plain: string }> = [];
      const built = buildAssistantRichCopySource({
        id: `r11-p1-2-${c.name}`,
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [{ type: "text", text: c.md }],
      });

      const res = await copyRichContentToClipboard({
        html: built.html,
        plainText: built.plainText,
        allowLocalFilePaths: true,
        isTauri: false,
        fetchLocalDataUrl: fetchLocal,
        writeWebRich: async (html, plain) => {
          out.push({ html, plain });
        },
      });

      expect(res.ok, c.name).toBe(true);
      expect(fetchLocal, c.name).not.toHaveBeenCalled();
      expect(res.missingImages, c.name).toBe(0);
      expect(out[0]!.html, c.name).not.toContain("<img");
      expect(out[0]!.html, c.name).not.toContain(c.leakToken);
      expect(out[0]!.html, c.name).toContain("alt-");
      expect(out[0]!.plain, c.name).not.toContain(c.leakToken);
      expect(out[0]!.plain, c.name).not.toContain("[pic]:");
      expect(out[0]!.plain, c.name).toContain("alt-");
    }

    // Pure link definition (e.g. mailto:) must stay intact in text/plain.
    const linkMd = "[contact][m]\n\n[m]: mailto:a@b.com";
    const linkBuilt = buildAssistantRichCopySource({
      id: "r11-p1-2-mailto-link",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: linkMd }],
    });
    const linkOut: Array<{ html: string; plain: string }> = [];
    const linkRes = await copyRichContentToClipboard({
      html: linkBuilt.html,
      plainText: linkBuilt.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      writeWebRich: async (html, plain) => { linkOut.push({ html, plain }); },
    });
    expect(linkRes.ok).toBe(true);
    expect(linkOut[0]!.html).toContain('href="mailto:a@b.com"');
    expect(linkOut[0]!.plain).toBe(linkMd);
  });

  it("R12 P1-1 & P1-2: routes /api/media* and local images through owner mediaProfile with gatewayOnly=true, strips URLs from text/plain, and preserves artifact isolation", async () => {
    const pngTwo = makeUniquePngDataUrl(241);
    const pngOther = makeUniquePngDataUrl(242);

    const md = [
      "说明：![图1](/home/uploads/shared.png)",
      "![图2](/api/media/file?path=%2Fhome%2Fuploads%2Fshared.png&profile=foreign)",
      "![图3](/api/media?path=%2Fhome%2Fuploads%2Fa%2520b.png)",
      "![图4][mref]",
      "",
      "[mref]: /api/media/file?path=%2Fhome%2Fuploads%2Fref.png&profile=foreign",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r12-media-profile",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [
        { type: "text", text: md },
        {
          type: "image",
          image: { url: "/api/media/file?path=%2Fhome%2Fuploads%2Fblock.png&profile=foreign", alt: "独立图" },
        },
      ],
    });

    const calls: Array<{ path: string; ownerProfile?: string | null; gatewayOnly?: boolean }> = [];
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      mediaProfile: "two",
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (path, ownerProfile, gatewayOnly) => {
        calls.push({ path, ownerProfile, gatewayOnly });
        return ownerProfile === "two" ? pngTwo : pngOther;
      },
      writeWebRich: async (html, plain) => {
        out.push({ html, plain });
      },
    });

    expect(res.ok).toBe(true);
    expect(res.missingImages).toBe(0);
    expect(calls).toEqual([
      { path: "/home/uploads/shared.png", ownerProfile: "two", gatewayOnly: false },
      { path: "/home/uploads/shared.png", ownerProfile: "two", gatewayOnly: true },
      { path: "/home/uploads/a%20b.png", ownerProfile: "two", gatewayOnly: true },
      { path: "/home/uploads/ref.png", ownerProfile: "two", gatewayOnly: true },
      { path: "/home/uploads/block.png", ownerProfile: "two", gatewayOnly: true },
    ]);
    expect(out[0]!.html).toContain(pngTwo);
    expect(out[0]!.html).not.toContain(pngOther);
    for (const leak of ["/api/media", "/home/uploads/", "profile=foreign", "[mref]:"]) {
      expect(out[0]!.html).not.toContain(leak);
      expect(out[0]!.plain).not.toContain(leak);
    }
    expect(out[0]!.plain).toContain("说明：图1");
    expect(out[0]!.plain).toContain("图2");
    expect(out[0]!.plain).toContain("图3");
    expect(out[0]!.plain).toContain("图4");

    // Artifact page isolation (allowLocalFilePaths=false) must STILL block /api/media* URLs with 0 reads.
    const blockedFetch = vi.fn(async () => pngTwo);
    const blockedOut: Array<{ html: string; plain: string }> = [];
    const blocked = await copyRichContentToClipboard({
      html: `<article><p>产物说明</p><img src="/api/media/file?path=%2Fhome%2Fuploads%2Fsecret.png&profile=two"></article>`,
      extractArticle: true,
      allowLocalFilePaths: false,
      allowExternalHttpImages: false,
      mediaProfile: "two",
      isTauri: false,
      fetchLocalDataUrl: blockedFetch,
      writeWebRich: async (html, plain) => { blockedOut.push({ html, plain }); },
    });
    expect(blocked.ok).toBe(true);
    expect(blockedFetch).not.toHaveBeenCalled();
    expect(blocked.missingImages).toBe(1);
    expect(blockedOut[0]!.html).not.toContain("<img");
  });

  it("R12 P1-3: matches chat UI on literal ] and newline inside inlineCode labels (0 reads) while still hitting ![plot `v1`] and same-line real images", async () => {
    const literalCases = [
      "![plot `arr[0]`](/Users/demo/my photo.png)",
      "[![plot `arr[0]`](/Users/demo/my photo.png)](https://example.com)",
      String.raw`![plot ` + "`arr[0]`" + String.raw`](C:/Users/me\_draft.png)`,
      "![plot `a\nb`](/Users/demo/my photo.png)",
    ];

    for (const md of literalCases) {
      const fetchLocal = vi.fn(async () => makeUniquePngDataUrl(245));
      const out: Array<{ html: string; plain: string }> = [];
      const built = buildAssistantRichCopySource({
        id: `r12-literal-${md.length}`,
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [{ type: "text", text: md }],
      });
      const res = await copyRichContentToClipboard({
        html: built.html,
        plainText: built.plainText,
        allowLocalFilePaths: true,
        isTauri: false,
        fetchLocalDataUrl: fetchLocal,
        writeWebRich: async (html, plain) => { out.push({ html, plain }); },
      });
      expect(res.ok, md).toBe(true);
      expect(fetchLocal, md).not.toHaveBeenCalled();
      expect(res.missingImages, md).toBe(0);
      expect(out[0]!.html, md).not.toContain("<img");
    }

    // Positive control: ![plot `v1`] and same-line real image beside inlineCode still resolve cleanly.
    const pngOk = makeUniquePngDataUrl(246);
    const mdMixed = [
      "![plot `v1`](/Users/demo/my photo.png)",
      "`![ex](/Users/demo/my photo.png)` and ![real](/Users/demo/my photo.png)",
    ].join("\n\n");
    const builtMixed = buildAssistantRichCopySource({
      id: "r12-positive-control",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: mdMixed }],
    });
    const fetched: string[] = [];
    const outMixed: Array<{ html: string; plain: string }> = [];
    const resMixed = await copyRichContentToClipboard({
      html: builtMixed.html,
      plainText: builtMixed.plainText,
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async (p) => { fetched.push(p); return pngOk; },
      writeWebRich: async (html, plain) => { outMixed.push({ html, plain }); },
    });
    expect(resMixed.ok).toBe(true);
    expect(resMixed.missingImages).toBe(0);
    expect(fetched).toEqual(["/Users/demo/my photo.png"]);
    expect(outMixed[0]!.html).toContain('alt="plot v1"');
    expect(outMixed[0]!.html).toContain('alt="real"');
    expect(outMixed[0]!.html).toContain(pngOk);
    expect(outMixed[0]!.plain).toContain("plot v1");
    expect(outMixed[0]!.plain).toContain("`![ex](/Users/demo/my photo.png)` and real");
  });

  it("R13 P1-1: sanitizes leaked query/path alt on standalone Core media and local image blocks while keeping explicit alt", async () => {
    const pngOk = makeUniquePngDataUrl(251);
    const built = buildAssistantRichCopySource({
      id: "r13-block-alt-fallback",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [
        { type: "text", text: "摘要" },
        {
          type: "image",
          image: {
            url: "/api/media/file?path=%2Fhome%2Fuploads%2Fshared.png&profile=foreign",
            alt: "file?path=%2Fhome%2Fuploads%2Fshared.png&profile=foreign",
          },
        },
        {
          type: "image",
          image: {
            url: "/Users/demo/secret.png",
            alt: "/Users/demo/secret.png",
          },
        },
        {
          type: "image",
          image: {
            url: "/api/media?path=%2Fhome%2Fuploads%2Fkeep.png&profile=foreign",
            alt: "Q1/Q2 营收图",
          },
        },
      ],
    });
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      mediaProfile: "two",
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async () => pngOk,
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });
    expect(res.ok).toBe(true);
    expect(res.missingImages).toBe(0);
    expect(out[0]!.html).toContain('alt="shared.png"');
    expect(out[0]!.html).toContain('alt="Q1/Q2 营收图"');
    for (const leak of ["?path=", "%2F", "uploads", "foreign", "/Users/demo/secret.png"]) {
      expect(out[0]!.html).not.toContain(leak);
      expect(out[0]!.plain).not.toContain(leak);
    }
  });

  it("R13 P1-2: unwraps image-wrapping links targeting Core media/local/blocked URLs in text/plain across approved, blocked, and failed modes", async () => {
    const mediaUrl1 = "/api/media/file?path=%2Fhome%2Fuploads%2Fshared.png&profile=foreign";
    const mediaUrl2 = "/api/media?path=%2Fhome%2Fuploads%2Ffull.png&profile=foreign";
    const localFull = "/Users/demo/full-res.png";
    const pngOk = makeUniquePngDataUrl(252);

    const md = [
      `说明1：[![plot1](${mediaUrl1})](${mediaUrl1})`,
      `说明2：[![plot2][pic]](${mediaUrl1})`,
      `说明3：[![plot3](${mediaUrl1})][full]`,
      `说明4：[![thumb](https://example.com/thumb.png)](${localFull})`,
      `说明5：[![extlink](${mediaUrl1})](https://example.com/view)`,
      "联系：[contact][m]",
      "",
      `[pic]: ${mediaUrl1}`,
      `[full]: ${mediaUrl2}`,
      "[m]: mailto:a@b.com",
    ].join("\n");

    const built = buildAssistantRichCopySource({
      id: "r13-linked-media",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      blocks: [{ type: "text", text: md }],
    });

    const leaks = ["/api/media", "%2F", "uploads", "foreign", localFull, "[pic]:", "[full]:"];

    // 1) Approved mode
    const outOk: Array<{ html: string; plain: string }> = [];
    const resOk = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      mediaProfile: "two",
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async () => pngOk,
      writeWebRich: async (html, plain) => { outOk.push({ html, plain }); },
    });
    expect(resOk.ok).toBe(true);
    expect(resOk.missingImages).toBe(0);

    // 2) Blocked mode (allowLocalFilePaths: false)
    const outBlocked: Array<{ html: string; plain: string }> = [];
    const resBlocked = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      mediaProfile: "two",
      allowLocalFilePaths: false,
      isTauri: false,
      writeWebRich: async (html, plain) => { outBlocked.push({ html, plain }); },
    });
    expect(resBlocked.ok).toBe(true);
    expect(resBlocked.missingImages).toBeGreaterThan(0);

    // 3) Failed fetch mode
    const outFailed: Array<{ html: string; plain: string }> = [];
    const resFailed = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      mediaProfile: "two",
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async () => { throw new Error("ENOENT"); },
      writeWebRich: async (html, plain) => { outFailed.push({ html, plain }); },
    });
    expect(resFailed.ok).toBe(true);
    expect(resFailed.missingImages).toBeGreaterThan(0);

    for (const [mode, out] of [["approved", outOk[0]!], ["blocked", outBlocked[0]!], ["failed", outFailed[0]!]] as const) {
      for (const leak of leaks) {
        expect(out.html, `${mode} html`).not.toContain(leak);
        expect(out.plain, `${mode} plain`).not.toContain(leak);
      }
      expect(out.plain, `${mode} plain`).toContain("说明1：plot1");
      expect(out.plain, `${mode} plain`).toContain("说明2：plot2");
      expect(out.plain, `${mode} plain`).toContain("说明3：plot3");
      expect(out.plain, `${mode} plain`).toContain("说明4：thumb");
      expect(out.plain, `${mode} plain`).toContain("说明5：[extlink](https://example.com/view)");
      expect(out.plain, `${mode} plain`).toContain("[m]: mailto:a@b.com");
      expect(out.html, `${mode} html`).toContain('href="https://example.com/view"');
      expect(out.html, `${mode} html`).toContain('href="mailto:a@b.com"');
    }
  });
});
