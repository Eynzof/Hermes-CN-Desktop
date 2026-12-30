import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (relPath: string) => readFileSync(resolve(__dirname, relPath), "utf8");

function ruleBlock(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "m"));
  return match?.[1] ?? "";
}

describe("H261 CSS regression contracts (Items 1, 2, 3, 5c)", () => {
  it("Item 1: global.css no longer sets hanging-punctuation anywhere (WKWebView clipped right parens)", () => {
    const globalCss = read("../styles/global.css");
    expect(globalCss).not.toMatch(/hanging-punctuation\s*:/);
  });

  it("Item 2: voice.module.css gives .cardActions 16px top margin and 12px spacing between stacked form blocks", () => {
    const voiceCss = read("./voice.module.css");
    const cardActionsRule = ruleBlock(voiceCss, ".cardActions");
    expect(cardActionsRule).toContain("margin-top: 16px;");
    expect(voiceCss).toMatch(/\.card\s*>\s*\.field\s*\+\s*\.formGrid[\s\S]*?margin-top:\s*12px;/);
    expect(voiceCss).toMatch(/\.card\s*>\s*\.formGrid\s*\+\s*\.field[\s\S]*?margin-top:\s*12px;/);
  });

  it("Item 3: persona-catalog-panel.module.css removes scrollbar-width: thin and lifts .pillRail bottom padding to 12px", () => {
    const soulCatalogCss = read("../components/soul/persona-catalog-panel.module.css");
    expect(soulCatalogCss).not.toContain("scrollbar-width: thin");
    const pillRailRule = ruleBlock(soulCatalogCss, ".pillRail");
    expect(pillRailRule).toContain("padding-bottom: 12px;");
  });

  it("Item 5c: /models catalogScroll removes top-padding leak in both desktop & <=820px and seals sticky heading top edge", () => {
    const splitCss = read("./settings-models-split.module.css");
    const desktopCatalog = ruleBlock(splitCss, ".catalogScroll");
    expect(desktopCatalog).toContain("--catalog-sticky-bg: var(--h-bg-canvas);");
    expect(desktopCatalog).toMatch(/padding:\s*0\s+/);

    const narrowContainer = splitCss.split("@container section-body (max-width: 820px)")[2] ?? "";
    const narrowCatalog = ruleBlock(narrowContainer, ".catalogScroll");
    expect(narrowCatalog).toContain("--catalog-sticky-bg: var(--h-bg-soft);");
    expect(narrowCatalog).toMatch(/padding:\s*0\s+/);

    const settingsCss = read("./settings.module.css");
    const stickyHeading = ruleBlock(settingsCss, ".providerGroupHeading");
    expect(stickyHeading).toContain("background: var(--catalog-sticky-bg, var(--h-bg-canvas));");
    expect(stickyHeading).toContain("box-shadow:");
    expect(stickyHeading).toMatch(/padding:\s*8px\s+/);

    const localModal = ruleBlock(splitCss, ".localProviderModal.localProviderModal");
    expect(localModal).toContain("width: min(920px, calc(100vw - 48px));");
    expect(localModal).toContain("max-width: min(920px, calc(100vw - 48px));");
    expect(localModal).toContain("max-height: min(760px, calc(100vh - 48px));");
  });

  it("Item 7: uncategorized-divider.module.css uses an inline 12px flex-shrink-0 spinnerRing without position: absolute", () => {
    const dividerCss = read("../components/app-shell/uncategorized-divider.module.css");
    const spinnerRule = ruleBlock(dividerCss, ".spinnerRing");
    expect(spinnerRule).not.toContain("position: absolute");
    expect(spinnerRule).toContain("flex-shrink: 0;");
    expect(spinnerRule).toContain("width: 12px;");
    expect(spinnerRule).toContain("height: 12px;");
    expect(dividerCss).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.spinnerRing[\s\S]*?animation:\s*none;/);
  });

  it("Item 8: command-palette.module.css locks fixed dialog height so switching to empty tabs never shrinks or jumps", () => {
    const cpCss = read("../components/command-palette/command-palette.module.css");
    const contentRule = ruleBlock(cpCss, ".content");
    expect(contentRule).toContain("height: min(620px, calc(100vh - 120px));");
    expect(contentRule).toContain("display: flex;");
    expect(contentRule).toContain("flex-direction: column;");

    const commandRule = ruleBlock(cpCss, ".command");
    expect(commandRule).toContain("flex: 1;");
    expect(commandRule).toContain("height: 100%;");
    expect(commandRule).toContain("min-height: 0;");

    const listRule = ruleBlock(cpCss, ".list");
    expect(listRule).toContain("flex: 1;");
    expect(listRule).toContain("min-height: 0;");
    expect(listRule).not.toContain("min-height: 120px");
  });
});
