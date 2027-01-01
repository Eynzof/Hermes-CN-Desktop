import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOUR_ANCHORS } from "@/demo/tour-anchors";

function collectTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "__tests__") {
        continue;
      }
      collectTsxFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("TOUR_ANCHORS registry & TSX presence contract", () => {
  const repoRoot = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

  it("contains 35-45 unique, non-empty kebab-case semantic anchor keys", () => {
    expect(TOUR_ANCHORS.length).toBeGreaterThanOrEqual(35);
    expect(TOUR_ANCHORS.length).toBeLessThanOrEqual(45);

    const seen = new Set<string>();
    for (const anchor of TOUR_ANCHORS) {
      expect(anchor.trim().length).toBeGreaterThan(0);
      expect(anchor).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/);
      expect(seen.has(anchor)).toBe(false);
      seen.add(anchor);
    }
  });

  it("verifies every anchor in TOUR_ANCHORS is literally referenced as data-tour=\"<key>\" in TSX source", () => {
    const tsxFiles = [
      ...collectTsxFiles(join(repoRoot, "web", "src")),
      ...collectTsxFiles(join(repoRoot, "packages", "wiki-ui", "src")),
    ];
    expect(tsxFiles.length).toBeGreaterThan(0);

    const foundAnchors = new Set<string>();
    const attrRe = /data-tour="([^"]+)"/g;
    for (const file of tsxFiles) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(attrRe)) {
        if (match[1]) foundAnchors.add(match[1]);
      }
    }

    const missing = TOUR_ANCHORS.filter((anchor) => !foundAnchors.has(anchor));
    expect(missing).toEqual([]);
  });
});
