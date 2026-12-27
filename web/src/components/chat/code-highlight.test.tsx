// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetCodeHighlightCacheForTests,
  COMMON_HIGHLIGHT_LANGUAGES,
  detectEmbeddedHeredoc,
  highlightCodeLinesAsync,
  highlightCodeLinesSync,
  highlightShellCommandSync,
  lezerCodeHighlighterPlugin,
  loadShellCommandParsers,
  MAX_HIGHLIGHT_CHARS,
  prewarmCommonHighlightParsers,
  resolveHighlightLanguage,
} from "./code-highlight";
import { MarkdownText } from "./markdown-renderer";

afterEach(() => {
  cleanup();
});

describe("code-highlight — Lezer/CodeMirror syntax highlighter", () => {
  it("resolves common languages and aliases cleanly", () => {
    expect(resolveHighlightLanguage("ts")).toBe("typescript");
    expect(resolveHighlightLanguage("TSX")).toBe("tsx");
    expect(resolveHighlightLanguage("py")).toBe("python");
    expect(resolveHighlightLanguage("rs")).toBe("rust");
    expect(resolveHighlightLanguage("yml")).toBe("yaml");
    expect(resolveHighlightLanguage("zsh")).toBe("shell");
    expect(resolveHighlightLanguage("bash")).toBe("shell");
    expect(resolveHighlightLanguage("jsonc")).toBe("json");
    expect(resolveHighlightLanguage("unknownlang")).toBeNull();
    expect(resolveHighlightLanguage("")).toBeNull();
  });

  it("emits real highlighted token spans in MarkdownText for ts, python, rust, json, and bash", async () => {
    const markdown = [
      "```ts",
      "export async function greet(name: string): Promise<number> {",
      "  // greeting length",
      '  return name.length + 42;',
      "}",
      "```",
      "",
      "```python",
      "def fib(n: int) -> int:",
      "    # recursive demo",
      "    return n if n < 2 else fib(n - 1) + fib(n - 2)",
      "```",
      "",
      "```rust",
      "pub fn main() {",
      '    let msg = "hello";',
      "    println!(\"{}\", msg);",
      "}",
      "```",
      "",
      "```json",
      '{"name": "hermes", "port": 9120, "enabled": true}',
      "```",
      "",
      "```bash",
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'echo "ready $USER"',
      "```",
    ].join("\n");

    const { container } = render(<MarkdownText text={markdown} />);

    await waitFor(() => {
      const blocks = container.querySelectorAll('[data-streamdown="code-block-body"]');
      expect(blocks.length).toBe(5);
      for (const block of blocks) {
        expect(block.querySelectorAll("span[data-syn]").length).toBeGreaterThan(0);
      }
    });

    const bodyByLang = (lang: string) =>
      container.querySelector(`[data-streamdown="code-block-body"][data-language="${lang}"]`);

    // TypeScript: keyword, type, comment, number
    const tsBody = bodyByLang("ts")!;
    expect(tsBody.querySelector('span[data-syn="keyword"]')?.textContent).toBe("export");
    expect(tsBody.querySelector('span[data-syn="comment"]')?.textContent).toContain("greeting length");
    expect(tsBody.querySelector('span[data-syn="number"]')?.textContent).toBe("42");
    expect(
      (tsBody.querySelector('span[data-syn="keyword"]') as HTMLElement).style.getPropertyValue("--sdm-c"),
    ).toBe("var(--cm-syn-keyword)");

    // Python: keyword, function, comment
    const pyBody = bodyByLang("python")!;
    expect(pyBody.querySelector('span[data-syn="keyword"]')?.textContent).toBe("def");
    expect(pyBody.querySelector('span[data-syn="comment"]')?.textContent).toContain("recursive demo");

    // Rust: keyword, string
    const rsBody = bodyByLang("rust")!;
    expect(rsBody.querySelector('span[data-syn="keyword"]')?.textContent).toBe("pub");
    expect(rsBody.querySelector('span[data-syn="string"]')?.textContent).toContain("hello");

    // JSON: attr, string, number
    const jsonBody = bodyByLang("json")!;
    expect(jsonBody.querySelector('span[data-syn="attr"]')?.textContent).toBe('"name"');
    expect(jsonBody.querySelector('span[data-syn="string"]')?.textContent).toBe('"hermes"');
    expect(jsonBody.querySelector('span[data-syn="number"]')?.textContent).toBe("9120");

    // Bash: comment/meta, keyword, string
    const bashBody = bodyByLang("bash")!;
    expect(bashBody.querySelector('span[data-syn="comment"]')?.textContent).toContain("#!/usr/bin/env bash");
    expect(bashBody.querySelector('span[data-syn="keyword"]')?.textContent).toBe("set");
    expect(bashBody.querySelector('span[data-syn="string"]')?.textContent).toContain("ready");
  });

  it("preserves exact text round-trip fidelity across multiline tokens, blank lines, and CJK text", async () => {
    const samples: Array<[string, string]> = [
      [
        "ts",
        "/*\n * 第一行注释\n * 第二行注释\n */\n\nconst greeting = `你好\n世界`;\n",
      ],
      [
        "yaml",
        "server:\n  host: 127.0.0.1\n  port: 9120\n\n# 注释\nenabled: true",
      ],
      [
        "diff",
        "@@ -1,2 +1,2 @@\n-old line\n+new line",
      ],
      [
        "sql",
        "SELECT id, title\nFROM sessions\nWHERE active = 1;",
      ],
      [
        "toml",
        '[package]\nname = "hermes"\nversion = "1.0.6"',
      ],
      [
        "go",
        'package main\n\nfunc main() {\n\tprintln("ok")\n}',
      ],
    ];

    for (const [lang, source] of samples) {
      const lines = await highlightCodeLinesAsync(source, lang);
      const reconstructed = lines.map((line) => line.map((seg) => seg.content).join("")).join("\n");
      expect(reconstructed, `round-trip for ${lang}`).toBe(source);
      const hasAnyHighlight = lines.some((line) => line.some((seg) => seg.role !== null));
      expect(hasAnyHighlight, `highlighted tokens for ${lang}`).toBe(true);
    }
  });

  it("degrades gracefully without throwing for plain/unknown languages and >50KB blocks", async () => {
    const unknownMd = "```mysterylang\nalpha beta 123\n```\n\n```\nplain fence\n```";
    const { container } = render(<MarkdownText text={unknownMd} />);

    await waitFor(() => {
      const bodies = container.querySelectorAll('[data-streamdown="code-block-body"]');
      expect(bodies.length).toBe(2);
    });
    expect(container.querySelectorAll("span[data-syn]").length).toBe(0);

    // > 50KB block must return synchronously as plain text without throwing or invoking Lezer.
    const hugeCode = `const line = "x";\n`.repeat(Math.ceil((MAX_HIGHLIGHT_CHARS + 500) / 18));
    expect(hugeCode.length).toBeGreaterThan(MAX_HIGHLIGHT_CHARS);

    const syncHuge = highlightCodeLinesSync(hugeCode, "ts");
    expect(syncHuge).not.toBeNull();
    expect(syncHuge!.every((line) => line.every((seg) => seg.role === null))).toBe(true);

    const pluginResult = lezerCodeHighlighterPlugin.highlight({
      code: hugeCode,
      language: "ts" as never,
      themes: ["github-light", "github-dark"],
    });
    expect(pluginResult).not.toBeNull();
    const hasSynAttr = pluginResult!.tokens.some((line) =>
      line.some((tok) => Boolean(tok.htmlAttrs?.["data-syn"])),
    );
    expect(hasSynAttr).toBe(false);
  });

  it("highlights Python heredoc bodies in shell commands with Python tokens", async () => {
    __resetCodeHighlightCacheForTests();
    const cmd = [
      "python3 - <<'EOF'",
      "import json",
      "def count_items(items):",
      '    return len(items) # total',
      "EOF",
    ].join("\n");

    const heredoc = detectEmbeddedHeredoc(cmd);
    expect(heredoc?.bodyLanguage).toBe("python");

    await loadShellCommandParsers(cmd);
    const lines = highlightShellCommandSync(cmd);
    expect(lines).not.toBeNull();
    expect(lines!.map((l) => l.map((s) => s.content).join("")).join("\n")).toBe(cmd);

    // Line 1 ("import json") and line 2 ("def count_items...") must emit Python keyword tokens.
    expect(lines![1].some((seg) => seg.role === "keyword" && seg.content === "import")).toBe(true);
    expect(lines![2].some((seg) => seg.role === "keyword" && seg.content === "def")).toBe(true);
    expect(lines![3].some((seg) => seg.role === "comment")).toBe(true);
  });

  it("prewarms common language parsers for synchronous frame-1 highlighting", async () => {
    __resetCodeHighlightCacheForTests();
    expect(highlightCodeLinesSync("const x = 1;", "tsx")).toBeNull();
    expect(highlightCodeLinesSync("def f(): pass", "python")).toBeNull();
    expect(highlightCodeLinesSync("fn main() {}", "rust")).toBeNull();

    await prewarmCommonHighlightParsers();

    const samples: Record<string, string> = {
      typescript: "export const n: number = 1;",
      tsx: "export const App = () => <div>ok</div>;",
      javascript: "const x = 42;",
      jsx: "const el = <span>hi</span>;",
      python: "def f(x):\n    return x + 1",
      rust: 'pub fn main() { let s = "hi"; }',
      shell: 'set -e\necho "ok"',
      json: '{"ok": true, "n": 1}',
      css: ".card { color: red; }",
      html: "<!DOCTYPE html><html><body><p>hi</p></body></html>",
      yaml: "host: 127.0.0.1\nport: 9120",
      sql: "SELECT id FROM items WHERE active = 1;",
      go: 'package main\nfunc main() { println("ok") }',
      diff: "@@ -1 +1 @@\n-old\n+new",
    };

    for (const lang of COMMON_HIGHLIGHT_LANGUAGES) {
      const sample = samples[lang];
      expect(sample, `missing sample for ${lang}`).toBeTruthy();
      const lines = highlightCodeLinesSync(sample, lang);
      expect(lines, `sync highlight for ${lang}`).not.toBeNull();
      expect(
        lines!.some((line) => line.some((seg) => seg.role !== null)),
        `highlighted tokens for ${lang}`,
      ).toBe(true);

      const pluginResult = lezerCodeHighlighterPlugin.highlight({
        code: sample,
        language: lang as never,
        themes: ["github-light", "github-dark"],
      });
      expect(pluginResult, `sync plugin highlight for ${lang}`).not.toBeNull();
    }
  });
});
