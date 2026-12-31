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
    const subBlock = css.match(/\.sub\s*\{[^}]*\}/)?.[0] ?? "";
    const titleGroupBlock = css.match(/\.titleGroup\s*\{[^}]*\}/)?.[0] ?? "";
    const narrowMediaBlock =
      css.match(/@media\s*\(max-width:\s*640px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";

    const spacing = fs.readFileSync(
      path.resolve(import.meta.dirname, "../../../../packages/shared-ui/src/tokens/spacing.css"),
      "utf8",
    );
    expect(topBarBlock).toContain("height: var(--h-shell-top-strip-h);");
    expect(spacing).toContain("--h-shell-top-strip-h: 44px;");
    expect(innerBlock).toContain("width: 100%;");
    expect(innerBlock).not.toContain("max-width:");
    expect(innerBlock).toContain("padding-right: calc(var(--h-floating-toolbar-w, 220px) + 24px);");
    expect(titleBlock).toContain("flex: 0 1 auto;");
    expect(titleBlock).toContain("white-space: nowrap;");
    expect(titleBlock).toContain("text-overflow: ellipsis;");
    expect(titleBlock).toContain("overflow: hidden;");
    expect(subBlock).toContain("flex: 1 1 0%;");
    expect(narrowMediaBlock).toContain(".sub");
    expect(narrowMediaBlock).toContain("display: none;");
    expect(titleGroupBlock).toContain("overflow: hidden;");
    expect(titleGroupBlock).toContain("align-items: center;");
    expect(titleGroupBlock).not.toContain("align-items: baseline;");
  });

  it("带返回按钮的向导顶栏使用 block flex 容器并居中对齐，避免基线退化错位", () => {
    const builderCss = fs.readFileSync(
      path.resolve(import.meta.dirname, "../profiles/profile-builder.module.css"),
      "utf8",
    );
    const titleWithBackBlock = builderCss.match(/\.titleWithBack\s*\{[^}]*\}/)?.[0] ?? "";
    expect(titleWithBackBlock).toContain("display: flex;");
    expect(titleWithBackBlock).toContain("align-items: center;");
    expect(titleWithBackBlock).not.toContain("display: inline-flex;");
    expect(titleWithBackBlock).not.toContain("align-items: baseline;");

    const auditedFixedRules: Array<{ rel: string; selector: string }> = [
      { rel: "../profiles/profiles.module.css", selector: ".nameBlock" },
      { rel: "../sidebar/profile-selector.module.css", selector: ".menuItemCopy" },
      { rel: "../settings/moa-overlays.module.css", selector: ".pickerTriggerText" },
      { rel: "../chat/context-analyzer.module.css", selector: ".itemName" },
      { rel: "../chat/cli-delegation-card.module.css", selector: ".timelineRow" },
      { rel: "../projects/project-folders.module.css", selector: ".head" },
      { rel: "../group-chat/create-group-dialog.module.css", selector: ".memberOptionTop" },
      { rel: "../kanban/kanban.module.css", selector: ".feedRow" },
      { rel: "../notifications/critical-announcement-banner.module.css", selector: ".copy" },
      { rel: "../app-shell/app-shell.module.css", selector: ".sidebarInfoRow" },
      { rel: "../../routes/agents.module.css", selector: ".itemName" },
      { rel: "../../routes/project-detail.module.css", selector: ".crumb" },
    ];

    for (const { rel, selector } of auditedFixedRules) {
      const css = fs.readFileSync(path.resolve(import.meta.dirname, rel), "utf8");
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const block = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? "";
      expect(block, `${rel} ${selector}`).toContain("align-items: center;");
      expect(block, `${rel} ${selector}`).not.toContain("align-items: baseline;");
    }
  });
});
