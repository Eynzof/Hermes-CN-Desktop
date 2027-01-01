// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Alert, type AlertTone } from "./alert";

const CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "alert.module.css",
);

afterEach(cleanup);

describe("Alert (H265 unified restrained visual system, default icons & inline alignment)", () => {
  it.each<[AlertTone, string]>([
    ["warning", "sys-warn"],
    ["warn", "sys-warn"],
    ["danger", "sys-fail"],
    ["error", "sys-fail"],
    ["err", "sys-fail"],
    ["success", "sys-success"],
    ["ok", "sys-success"],
    ["info", "sys-info"],
    ["accent", "sys-info"],
    ["neutral", "sys-info"],
  ])("renders default 16px semantic icon %s -> %s when icon prop is omitted", (tone, expectedIcon) => {
    const { container } = render(
      <Alert tone={tone}>提示正文</Alert>,
    );

    const alert = container.firstElementChild as HTMLElement;
    expect(alert.getAttribute("data-tone")).toBe(tone);
    expect(alert.getAttribute("data-has-icon")).toBe("true");

    const svgs = alert.querySelectorAll("svg");
    expect(svgs.length).toBe(1);
    expect(svgs[0]?.getAttribute("data-hermes-icon")).toBe(expectedIcon);
    expect(svgs[0]?.getAttribute("width")).toBe("16");
    expect(svgs[0]?.getAttribute("height")).toBe("16");
    expect(svgs[0]?.getAttribute("aria-hidden")).toBe("true");
  });

  it("hides the default icon when icon={null} or icon={false}", () => {
    const { rerender, container } = render(
      <Alert tone="warning" icon={null}>
        无图标提示
      </Alert>,
    );

    let alert = container.firstElementChild as HTMLElement;
    expect(alert.getAttribute("data-has-icon")).toBeNull();
    expect(alert.querySelectorAll("svg").length).toBe(0);

    rerender(
      <Alert tone="info" icon={false}>
        无图标提示 2
      </Alert>,
    );

    alert = container.firstElementChild as HTMLElement;
    expect(alert.getAttribute("data-has-icon")).toBeNull();
    expect(alert.querySelectorAll("svg").length).toBe(0);
  });

  it("preserves custom icon without duplicating a default icon", () => {
    const { container } = render(
      <Alert tone="warning" icon={<span data-testid="custom-alert-icon">!</span>}>
        自定义图标提示
      </Alert>,
    );

    const alert = container.firstElementChild as HTMLElement;
    expect(alert.getAttribute("data-has-icon")).toBe("true");
    expect(screen.getByTestId("custom-alert-icon")).toBeTruthy();
    expect(alert.querySelectorAll("svg").length).toBe(0);
  });

  it("marks data-has-title and layout='inline' accurately for alignment styling", () => {
    const { rerender, container } = render(
      <Alert
        tone="warning"
        layout="inline"
        actions={<button type="button">切换主模型</button>}
      >
        <p>当前主模型可能不支持原图输入。</p>
      </Alert>,
    );

    let alert = container.firstElementChild as HTMLElement;
    expect(alert.getAttribute("data-layout")).toBe("inline");
    expect(alert.getAttribute("data-has-title")).toBeNull();
    expect(alert.getAttribute("data-has-icon")).toBe("true");
    expect(screen.getByRole("button", { name: "切换主模型" })).toBeTruthy();

    rerender(
      <Alert tone="warning" title="核对旧配置中的模型" layout="stack">
        <p>多行堆叠说明。</p>
      </Alert>,
    );

    alert = container.firstElementChild as HTMLElement;
    expect(alert.getAttribute("data-layout")).toBe("stack");
    expect(alert.getAttribute("data-has-title")).toBe("true");
  });

  it("enforces restrained neutral surface, left accent bar, inline center alignment, and <p> margin resets in CSS", () => {
    const css = fs.readFileSync(CSS_PATH, "utf8");

    // No hardcoded hex colors in alert.module.css
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);

    // Warning tone must not flood the entire background with full --h-color-warning-bg
    const warningBlock = css.match(/\.alert\[data-tone="warning"\][\s\S]*?\}/)?.[0] ?? "";
    expect(warningBlock).not.toContain("--h-alert-bg: var(--h-color-warning-bg);");
    expect(warningBlock).not.toContain("--h-alert-border: var(--h-color-warning-border);");

    // Uses left 3px semantic accent bar on a restrained surface
    expect(css).toContain("border-left: 3px solid var(--h-alert-accent);");
    expect(css).toContain("var(--h-bg-soft)");

    // Inline layout centers icon, text and right actions on the same horizontal axis
    // and wraps actions cleanly below readable copy before text collapses on narrow panes
    const inlineBlock = css.match(/\.alert\[data-layout="inline"\]\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(inlineBlock).toContain("align-items: center;");
    expect(inlineBlock).toContain("flex-wrap: wrap;");
    expect(css).toMatch(/\.alert\[data-layout="inline"\]\s+\.main\s*\{[\s\S]*?min-inline-size:\s*min\(220px,\s*100%\);/);
    expect(css).toMatch(/\.alert\[data-layout="inline"\]\s+\.actions\s*\{[\s\S]*?max-width:\s*100%;[\s\S]*?flex-wrap:\s*wrap;/);
    expect(css).toMatch(/\.alert\[data-layout="inline"\]:not\(\[data-has-title="true"\]\)\s+\.main\s*\{[\s\S]*?align-items:\s*center;/);

    // Explicit first-child / last-child <p> margin resets so page styles cannot shift vertical midpoint
    expect(css).toContain(".content > p:first-child");
    expect(css).toContain(".content > p:last-child");
  });
});
