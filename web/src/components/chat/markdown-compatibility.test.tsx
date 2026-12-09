import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

it("loads Markdown with lookbehind constructors unavailable and preserves GFM text", async () => {
  // Safari 15 rejects the constructors that previously prevented app startup.
  const guardedRegExp = new Proxy(RegExp, {
    construct(target, args) {
      if (typeof args[0] === "string" && /\(\?<([=!])/.test(args[0])) {
        throw new SyntaxError("Lookbehind is unavailable");
      }
      return Reflect.construct(target, args);
    },
  });
  vi.stubGlobal("RegExp", guardedRegExp);
  try {
    const { MarkdownText } = await import("./markdown-renderer");
    const html = renderToStaticMarkup(<MarkdownText streaming text={
      "Contact a+b@example.com and next@example.org.\n\n中文~字符 and a~b~c; `x~y`; ~~deleted~~"
    } />);
    expect(html).toContain('href="mailto:a+b@example.com"');
    expect(html).toContain('href="mailto:next@example.org"');
    expect(html).toContain("中文~字符 and a~b~c");
    expect(html).toContain("x~y");
    expect(html).toContain("<del>deleted</del>");
    expect(html).not.toContain('href="mailto:字符');
  } finally {
    vi.unstubAllGlobals();
  }
});

it("renders plain and angle-bracketed Windows image paths through the local preview", async () => {
  const { MarkdownText } = await import("./markdown-renderer");
  for (const path of ["C:/图片/生成 结果.png", String.raw`C:\图片\生成 结果.png`]) {
    for (const destination of [path, `<${path}>`]) {
      const html = renderToStaticMarkup(<MarkdownText text={`![结果](${destination})`} />);
      expect(html, destination).toContain("图片加载中");
      expect(html).not.toContain("Image blocked");
    }
  }
  const remote = renderToStaticMarkup(<MarkdownText text="![预览](<https://example.com/a.png>)" />);
  expect(remote).toContain('src="https://example.com/a.png"');
  const ordinaryLink = renderToStaticMarkup(<MarkdownText text="[链接](<C:/图片/结果.png>)" />);
  expect(ordinaryLink).not.toContain("图片加载中");
});
