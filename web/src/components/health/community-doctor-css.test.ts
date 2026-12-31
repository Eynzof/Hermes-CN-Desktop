import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const HEALTH_DIR = path.resolve(__dirname);

function readAllHealthSources(): Array<{ name: string; content: string }> {
  const dirs = [
    HEALTH_DIR,
    path.resolve(HEALTH_DIR, "../../lib"),
    path.resolve(HEALTH_DIR, "../../hooks"),
    path.resolve(HEALTH_DIR, "../../routes"),
  ];
  const files: Array<{ name: string; content: string }> = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (
        (dir === HEALTH_DIR ||
          entry.startsWith("community-doctor") ||
          entry.startsWith("use-community-doctor") ||
          entry === "health.tsx") &&
        /\.(tsx?|css)$/.test(entry) &&
        !/\.test\./.test(entry)
      ) {
        files.push({
          name: path.relative(path.resolve(HEALTH_DIR, "../.."), path.join(dir, entry)),
          content: fs.readFileSync(path.join(dir, entry), "utf8"),
        });
      }
    }
  }
  return files;
}

describe("H303-web community doctor visual & product redline contracts", () => {
  it("uses zero hardcoded colors, zero box-shadow, and zero :focus-visible outline in CSS", () => {
    const cssFiles = fs
      .readdirSync(HEALTH_DIR)
      .filter((name) => name.endsWith(".css"))
      .map((name) => ({ name, content: fs.readFileSync(path.join(HEALTH_DIR, name), "utf8") }));
    expect(cssFiles.length).toBeGreaterThanOrEqual(3);
    for (const file of cssFiles) {
      const css = file.content.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(css, `${file.name} has hex color`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(css, `${file.name} has rgb/rgba color`).not.toMatch(/\brgba?\s*\(/i);
      const shadows = css.match(/\bbox-shadow\s*:[^;]+;/gi) ?? [];
      for (const decl of shadows) {
        expect(decl, `${file.name} has non-none shadow`).toMatch(/^box-shadow\s*:\s*none\s*;$/i);
      }
      expect(css, `${file.name} has focus outline`).not.toMatch(
        /:focus(?:-visible)?[^{]*\{[^}]*\boutline\s*:\s*(?!none|0)/i,
      );
    }
  });

  it("never introduces any security audit tab/card or bare IM abbreviation in source copy", () => {
    const sources = readAllHealthSources();
    expect(sources.length).toBeGreaterThan(0);
    for (const file of sources) {
      expect(file.content, `${file.name} must not contain 安全审计`).not.toContain("安全审计");
      // Strip comments and import/identifier lines when checking user-facing Chinese strings for bare "IM"
      const stringLiterals = file.content.match(/["'`]([^"'`\n]*[\u4e00-\u9fff][^"'`\n]*)["'`]/g) ?? [];
      for (const literal of stringLiterals) {
        expect(literal, `${file.name} contains bare IM in user-facing copy: ${literal}`).not.toMatch(
          /(?<![A-Za-z])IM(?![A-Za-z])/,
        );
      }
    }
  });
});
