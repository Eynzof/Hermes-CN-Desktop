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
        { src: "/api/artifacts/demo/versions/2/files/sub/chart.png?profile=work" },
        { isTauri: false, fetchArtifactContent, writeWebImageBlob: async (b) => { written.push(b); } },
      );
      const r2 = await copyOriginalImageToClipboard(
        { src: "/p/nonce-123/a/demo/v/2/sub/chart.png", profile: "lab" },
        { isTauri: false, fetchArtifactContent, writeWebImageBlob: async (b) => { written.push(b); } },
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
