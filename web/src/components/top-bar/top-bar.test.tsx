import fs from "node:fs";
import path from "node:path";
import ReactDOMServer from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TopBar, TopBarActionButton } from "./top-bar";

describe("TopBarActionButton", () => {
  it("固定使用通栏 sm 按钮尺寸", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <TopBarActionButton>操作</TopBarActionButton>,
    );

    expect(html).toContain('data-size="sm"');
  });
});

describe("TopBar", () => {
  it("长标题单行展示并保留完整标题与副标题悬停提示", () => {
    const longTitle =
      "这是一次调度连通性测试。请调用终端工具执行 uname -m && pwd，然后用简洁的一段中文回复：1) 命令输出；2) 137 * 29 的结果；3) 确认调度成功。";
    const sub = "当前模型 qwen4-35b-a3b-ultra";
    const html = ReactDOMServer.renderToStaticMarkup(
      <TopBar
        title={longTitle}
        sub={sub}
        right={<TopBarActionButton>预览</TopBarActionButton>}
      />,
    );

    expect(html).toContain(`title="${longTitle.replaceAll("&", "&amp;")}"`);
    expect(html).toContain(`title="${sub}"`);
  });

  it("自定义 ReactNode 标题不会生成无效 title 属性，且样式强制单行省略不折行", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <TopBar title={<span>自定义群聊标题</span>} />,
    );

    expect(html).not.toContain('title="[object Object]"');

    const css = fs.readFileSync(
      path.resolve(import.meta.dirname, "top-bar.module.css"),
      "utf8",
    );
    const titleBlock = css.match(/\.title\s*\{[^}]*\}/)?.[0] ?? "";
    const titleGroupBlock = css.match(/\.titleGroup\s*\{[^}]*\}/)?.[0] ?? "";
    const actionsBlock = css.match(/\.actions\s*\{[^}]*\}/)?.[0] ?? "";

    expect(titleBlock).toContain("white-space: nowrap;");
    expect(titleBlock).toContain("text-overflow: ellipsis;");
    expect(titleBlock).toContain("overflow: hidden;");
    expect(titleGroupBlock).toContain("overflow: hidden;");
    expect(actionsBlock).toContain("flex-shrink: 0;");
  });
});
