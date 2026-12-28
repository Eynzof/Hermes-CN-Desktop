// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const GLOBAL_CSS_PATH = path.resolve(__dirname, "global.css");
const SEMANTIC_TOKENS_PATH = path.resolve(REPO_ROOT, "packages/shared-ui/src/tokens/semantic.css");
const INPUT_CSS_PATH = path.resolve(REPO_ROOT, "packages/shared-ui/src/components/input/input.module.css");
const COMPOSER_CSS_PATH = path.resolve(__dirname, "../components/chat/goose-composer.module.css");
const GROUP_COMPOSER_CSS_PATH = path.resolve(__dirname, "../components/group-chat/group-composer.module.css");
const TIMELINE_CSS_PATH = path.resolve(__dirname, "../components/chat/message-timeline.module.css");
const PANEL_CSS_PATH = path.resolve(__dirname, "../routes/panel.module.css");
const SHELL_CSS_PATH = path.resolve(__dirname, "../components/app-shell/app-shell.module.css");

function walkCssFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkCssFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith(".css")) out.push(full);
  }
  return out;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractGlobalFocusResetSelector(css: string): string {
  const clean = stripCssComments(css);
  const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(clean)) !== null) {
    const selector = match[1]!.replace(/\s+/g, " ").trim();
    const body = match[2]!.trim();
    if (selector.includes(":focus-visible") && /^outline:\s*none;?$/i.test(body)) {
      return selector;
    }
  }
  throw new Error("Missing global :focus/:focus-visible { outline: none; } reset rule in global.css");
}

describe("H189 focus outline contract (no stray black/blue focus boxes on click or Esc)", () => {
  it("removes global !important focus outline and suppresses UA outlines on non-text controls without affecting text inputs", () => {
    const css = fs.readFileSync(GLOBAL_CSS_PATH, "utf8");
    const clean = stripCssComments(css);

    // Must never reintroduce the unlayered !important focus outline rule.
    expect(clean).not.toMatch(/outline\s*:\s*var\(--h-focus-outline\)/);
    expect(clean).not.toMatch(/outline\s*:[^;{}]*!important/);

    const selector = extractGlobalFocusResetSelector(css);
    // Strip :focus / :focus-visible pseudo-classes to test element-type matching in jsdom.
    const staticSelector = selector.replace(/:focus-visible\b|:focus\b/g, "");

    const root = document.createElement("div");
    root.innerHTML = `
      <button type="button" id="avatarBtn">Avatar</button>
      <a href="/models" id="lnk">Models</a>
      <summary id="sum">Details</summary>
      <div role="button" tabindex="-1" id="roleBtn">Session Row</div>
      <div role="tab" tabindex="0" id="tabZero">Tab</div>
      <button role="switch" id="sw">Switch</button>
      <div class="scroll" tabindex="-1" id="scrollDiv">Timeline</div>
      <main tabindex="-1" id="mainEl">Main Canvas</main>
      <section tabindex="-1" id="secEl">Section</section>
      <input type="checkbox" id="chk" />
      <input type="radio" id="rad" />
      <input type="range" id="rng" />
      <input id="bareInput" />
      <input type="text" id="textInput" />
      <input type="search" id="searchInput" />
      <textarea id="textArea"></textarea>
      <select id="selectEl"><option>A</option></select>
      <div contenteditable="true" id="editableDiv">Editable</div>
      <div contenteditable="false" id="readOnlyDiv">ReadOnly</div>
    `;
    document.body.appendChild(root);

    try {
      // Non-text interactive controls and containers MUST get outline: none.
      expect(document.getElementById("avatarBtn")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("lnk")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("sum")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("roleBtn")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("tabZero")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("sw")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("scrollDiv")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("mainEl")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("secEl")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("chk")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("rad")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("rng")!.matches(staticSelector)).toBe(true);
      expect(document.getElementById("readOnlyDiv")!.matches(staticSelector)).toBe(true);

      // Text inputs, textareas, selects, and editable surfaces MUST stay excluded
      // so their soft focus borders and typing affordances remain untouched.
      expect(document.getElementById("bareInput")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("textInput")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("searchInput")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("textArea")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("selectEl")!.matches(staticSelector)).toBe(false);
      expect(document.getElementById("editableDiv")!.matches(staticSelector)).toBe(false);
    } finally {
      root.remove();
    }
  });

  it("keeps --h-focus-outline tokens disabled in semantic.css", () => {
    const tokens = stripCssComments(fs.readFileSync(SEMANTIC_TOKENS_PATH, "utf8"));
    expect(tokens).toMatch(/--h-focus-outline:\s*none;/);
    expect(tokens).toMatch(/--h-focus-outline-danger:\s*none;/);
  });

  it("forbids stray focus outline rules across all web/src and packages/shared-ui stylesheets", () => {
    const roots = [
      path.resolve(REPO_ROOT, "web/src"),
      path.resolve(REPO_ROOT, "packages/shared-ui/src"),
    ];
    const violations: string[] = [];

    for (const root of roots) {
      for (const file of walkCssFiles(root)) {
        const rel = path.relative(REPO_ROOT, file);
        const clean = stripCssComments(fs.readFileSync(file, "utf8"));

        if (rel !== "packages/shared-ui/src/tokens/semantic.css" && clean.includes("--h-focus-outline")) {
          violations.push(`${rel}: references deprecated --h-focus-outline`);
        }

        // Scan leaf declaration blocks (`selector { declarations }`).
        const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
        let match: RegExpExecArray | null;
        while ((match = blockRe.exec(clean)) !== null) {
          const selector = match[1]!.replace(/\s+/g, " ").trim();
          const body = match[2]!;
          if (!/:focus(?:-visible)?\b/.test(selector)) continue;

          const outlineDecls = body.match(/\boutline(?:-color|-style|-width)?\s*:\s*[^;]+/g) ?? [];
          for (const decl of outlineDecls) {
            if (!/\boutline\s*:\s*(?:none|0)(?:\s*!important)?\s*$/i.test(decl.trim())) {
              violations.push(`${rel}: "${selector}" sets "${decl.trim()}"`);
            }
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("preserves explicit outline: none on scroll containers and soft focus borders on inputs/composers", () => {
    const timelineCss = fs.readFileSync(TIMELINE_CSS_PATH, "utf8");
    const panelCss = fs.readFileSync(PANEL_CSS_PATH, "utf8");
    const shellCss = fs.readFileSync(SHELL_CSS_PATH, "utf8");
    const inputCss = fs.readFileSync(INPUT_CSS_PATH, "utf8");
    const composerCss = fs.readFileSync(COMPOSER_CSS_PATH, "utf8");
    const groupComposerCss = fs.readFileSync(GROUP_COMPOSER_CSS_PATH, "utf8");

    expect(timelineCss).toMatch(/\.scroll:focus[\s\S]*?\.scroll:focus-visible\s*\{\s*outline:\s*none;/);
    expect(panelCss).toMatch(/\.pageWrap:focus[\s\S]*?\.pageWrap:focus-visible\s*\{\s*outline:\s*none;/);
    expect(shellCss).toMatch(/\.mainSlot:focus[\s\S]*?\.mainSlot:focus-visible\s*\{\s*outline:\s*none;/);

    expect(inputCss).toMatch(/\.control:focus[\s\S]*?border-color:\s*var\(--h-color-accent-border\)/);
    expect(composerCss).toMatch(/\.box:focus-within\s*\{[\s\S]*?border-color:\s*var\(--h-accent-border\)/);
    expect(groupComposerCss).toMatch(/\.composer:focus-within\s*\{[\s\S]*?border-color:\s*var\(--h-accent-border\)/);
  });
});
