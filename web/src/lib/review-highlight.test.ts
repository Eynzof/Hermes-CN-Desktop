import { describe, expect, it } from "vitest";
import {
  __resetReviewHighlightCacheForTests,
  detectReviewLanguage,
  highlightReviewLinesAsync,
  highlightReviewLinesSync,
  MAX_REVIEW_HIGHLIGHT_CHARS,
  reviewLanguageLabel,
} from "./review-highlight";

describe("review-highlight", () => {
  it("maps required extensions and falls back to plain text for unknown files", () => {
    expect(detectReviewLanguage("src/app.ts")).toBe("typescript");
    expect(detectReviewLanguage("src/App.tsx")).toBe("tsx");
    expect(detectReviewLanguage("src/index.js")).toBe("javascript");
    expect(detectReviewLanguage("scripts/run.py")).toBe("python");
    expect(detectReviewLanguage("src/main.rs")).toBe("rust");
    expect(detectReviewLanguage("package.json")).toBe("json");
    expect(detectReviewLanguage("pnpm-lock.yaml")).toBe("yaml");
    expect(detectReviewLanguage("styles/app.css")).toBe("css");
    expect(detectReviewLanguage("index.html")).toBe("html");
    expect(detectReviewLanguage("README.md")).toBe("markdown");
    expect(detectReviewLanguage("schema.sql")).toBe("sql");
    expect(detectReviewLanguage("manifest.xml")).toBe("xml");
    expect(detectReviewLanguage("notes.unknown")).toBeNull();
    expect(reviewLanguageLabel("src/main.rs")).toBe("Rust");
    expect(reviewLanguageLabel("notes.unknown")).toBeNull();
  });

  it("lazily highlights code lines with exact text round-trip across supported languages", async () => {
    __resetReviewHighlightCacheForTests();
    const tsLines = [
      "export function formatTimeout(ms: number): string {",
      '  return `已超时 ${ms}ms`; // comment',
      "}",
    ];
    expect(highlightReviewLinesSync(tsLines, "timeout.ts")).toBeNull();

    const highlighted = await highlightReviewLinesAsync(tsLines, "timeout.ts");
    expect(highlighted).toHaveLength(tsLines.length);
    expect(highlighted.map((line) => line.map((seg) => seg.text).join(""))).toEqual(tsLines);
    expect(highlighted[0]!.some((seg) => seg.role === "keyword" && seg.text === "export")).toBe(true);
    expect(highlighted[1]!.some((seg) => seg.role === "comment")).toBe(true);

    // Subsequent call uses cached parser synchronously.
    const cached = highlightReviewLinesSync(tsLines, "timeout.ts");
    expect(cached).not.toBeNull();

    const samples: Array<[string, string[]]> = [
      ["main.rs", ['pub fn hello() { let x = 42; println!("ok"); }']],
      ["app.py", ["def run(x: int) -> int:", "    return x + 1"]],
      ["cfg.json", ['{"name": "hermes", "count": 3}']],
      ["cfg.yaml", ["host: 127.0.0.1", "port: 9120"]],
      ["query.sql", ["SELECT id FROM sessions WHERE active = 1;"]],
    ];

    for (const [file, lines] of samples) {
      const result = await highlightReviewLinesAsync(lines, file);
      expect(result.map((l) => l.map((seg) => seg.text).join(""))).toEqual(lines);
      expect(result.some((l) => l.some((seg) => seg.role !== null))).toBe(true);
    }
  });

  it("returns plain text immediately for unknown extensions and oversized input", async () => {
    const plain = await highlightReviewLinesAsync(["hello world"], "README.unknown");
    expect(plain).toEqual([[{ text: "hello world", role: null }]]);

    const hugeLine = "x".repeat(MAX_REVIEW_HIGHLIGHT_CHARS + 10);
    const huge = highlightReviewLinesSync([hugeLine], "big.ts");
    expect(huge).toEqual([[{ text: hugeLine, role: null }]]);
  });
});
