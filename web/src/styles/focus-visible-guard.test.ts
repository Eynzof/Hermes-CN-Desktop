// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const GLOBAL_CSS_PATH = path.resolve(__dirname, "global.css");
const TIMELINE_CSS_PATH = path.resolve(__dirname, "../components/chat/message-timeline.module.css");
const PANEL_CSS_PATH = path.resolve(__dirname, "../routes/panel.module.css");
const SHELL_CSS_PATH = path.resolve(__dirname, "../components/app-shell/app-shell.module.css");

function extractFocusVisibleSelector(css: string): string {
  const match = css.match(/(body\s+[^\{]*:focus-visible[^\{]*)\{/);
  if (!match) throw new Error("Missing :focus-visible rule in global.css");
  return match[1]!.replace(/\s+/g, " ").trim();
}

describe("global :focus-visible selector guard (prevents Esc bottom black line on WKWebView scroll containers)", () => {
  it("scopes global :focus-visible strictly to interactive controls and never matches scrollable layout containers", () => {
    const css = fs.readFileSync(GLOBAL_CSS_PATH, "utf8");
    const selector = extractFocusVisibleSelector(css);

    expect(selector).not.toMatch(/^body\s+:focus-visible/);
    expect(selector).toContain("button");
    expect(selector).toContain("a[href]");
    expect(selector).toContain('[role="button"]');
    expect(selector).toContain('[tabindex="0"]');

    // Strip :focus-visible to test static element-type matching in jsdom.
    const staticSelector = selector.replace(":focus-visible", "");
    const root = document.createElement("div");
    root.innerHTML = `
      <button type="button" id="btn">Click</button>
      <a href="/models" id="lnk">Models</a>
      <div role="button" tabindex="-1" id="roleBtn">Session Row</div>
      <div tabindex="0" id="tabZero">Focusable Row</div>
      <div class="scroll" tabindex="-1" id="scrollDiv">Timeline</div>
      <main tabindex="-1" id="mainEl">Main Canvas</main>
      <section tabindex="-1" id="secEl">Section</section>
      <input type="text" id="textInput" />
      <textarea id="textArea"></textarea>
    `;
    document.body.appendChild(root);

    try {
      expect(document.getElementById("btn")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("lnk")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("roleBtn")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("tabZero")!.matches(staticSelector)).toBe(true);

      // Layout / scroll containers must NEVER match the global focus ring.
      expect(document.getElementById("scrollDiv")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("mainEl")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("secEl")!.matches(staticSelector)).toBe(false);

      // Form inputs use their own styling rather than the !important outline.
      expect(document.getElementById("textInput")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("textArea")!.matches(staticSelector)).toBe(false);
    } finally {
      root.remove();
    }
  });

  it("explicitly disables focus outlines on timeline and main scroll containers", () => {
    const timelineCss = fs.readFileSync(TIMELINE_CSS_PATH, "utf8");
    const panelCss = fs.readFileSync(PANEL_CSS_PATH, "utf8");
    const shellCss = fs.readFileSync(SHELL_CSS_PATH, "utf8");

    expect(timelineCss).toMatch(/\.scroll:focus[\s\S]*?\.scroll:focus-visible\s*\{\s*outline:\s*none;/);
    expect(panelCss).toMatch(/\.pageWrap:focus[\s\S]*?\.pageWrap:focus-visible\s*\{\s*outline:\s*none;/);
    expect(shellCss).toMatch(/\.mainSlot:focus[\s\S]*?\.mainSlot:focus-visible\s*\{\s*outline:\s*none;/);
  });
});
