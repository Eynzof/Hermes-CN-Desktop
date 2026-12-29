// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  CENTERED_MARGIN_PX,
  RICH_COPY_WIDTH,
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
