import fs from "node:fs";
import path from "node:path";
import ReactDOMServer from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TopBar } from "./top-bar";

describe("TopBar", () => {
  it("长标题单行展示并保留完整标题与副标题悬停提示", () => {
    const longTitle =
      "这是一次调度连通性测试。请调用终端工具执行 uname -m && pwd，然后用简洁的一段中文回复：1) 命令输出；2) 137 * 29 的结果；3) 确认调度成功。";
    const sub = "当前模型 qwen4-35b-a3b-ultra";
    const html = ReactDOMServer.renderToStaticMarkup(
      <TopBar title={longTitle} sub={sub} />,
    );

    expect(html).toContain(`title="${longTitle.replaceAll("&", "&amp;")}"`);
    expect(html).toContain(`title="${sub}"`);
  });

  it("自定义 ReactNode 标题不会生成无效 title 属性，且样式强制 44px 全宽避让与单行省略", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <TopBar title={<span>自定义群聊标题</span>} />,
    );

    expect(html).not.toContain('title="[object Object]"');

    const css = fs.readFileSync(
      path.resolve(import.meta.dirname, "top-bar.module.css"),
      "utf8",
    );
    const topBarBlock = css.match(/\.topBar\s*\{[^}]*\}/)?.[0] ?? "";
    const innerBlock = css.match(/\.inner\s*\{[^}]*\}/)?.[0] ?? "";
    const titleBlock = css.match(/\.title\s*\{[^}]*\}/)?.[0] ?? "";
    const titleGroupBlock = css.match(/\.titleGroup\s*\{[^}]*\}/)?.[0] ?? "";

    const spacing = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../../../packages/shared-ui/src/tokens/spacing.css"),
      "utf8",
    );
    expect(topBarBlock).toContain("height: var(--h-shell-top-strip-h);");
    expect(spacing).toContain("--h-shell-top-strip-h: 44px;");
    expect(innerBlock).toContain("width: 100%;");
    expect(innerBlock).not.toContain("max-width:");
    expect(innerBlock).toContain("padding-right: calc(var(--h-floating-toolbar-w, 220px) + 24px);");
    expect(titleBlock).toContain("white-space: nowrap;");
    expect(titleBlock).toContain("text-overflow: ellipsis;");
    expect(titleBlock).toContain("overflow: hidden;");
    expect(titleGroupBlock).toContain("overflow: hidden;");
  });
});
