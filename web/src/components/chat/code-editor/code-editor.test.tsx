// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { DEFAULT_THEME_CONFIG, themeAtom, type ThemeVariant } from "@hermes/shared-ui";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import type { FilePreview } from "@/lib/runtime";
import {
  __resetLanguageCacheForTests,
  ALL_EDITOR_THEMES,
  canEditClassification,
  classifyFilePreview,
  classifyWrapCategory,
  CodeEditor,
  defaultWrapForFile,
  dominantLineEnding,
  editorLanguageLabel,
  extractCleanSelectionText,
  handleEditorCopyEvent,
  isDarkThemeVariant,
  keepLineEndings,
  LARGE_FILE_DISPLAY_MAX_CHARS,
  LARGE_FILE_READONLY_BYTES,
  loadEditorLanguage,
  readWrapPreference,
  resolveEditorLanguage,
  serializePlainCopyHtml,
  writeWrapPreference,
} from "./index";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  __resetUiStoreForTests();
  __resetLanguageCacheForTests();
});

beforeEach(() => {
  __resetUiStoreForTests();
  if (typeof Range !== "undefined" && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;
  }
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
});

// ── 1. Language mapping & lazy grammar loading ───────────────────────────────

describe("language mapping and lazy loading", () => {
  it("maps mainstream code, config, markup, query, and shell filenames", () => {
    const cases: Array<[string, string, string]> = [
      ["src/app.js", "javascript", "JavaScript"],
      ["src/app.mjs", "javascript", "JavaScript"],
      ["src/View.jsx", "jsx", "JSX"],
      ["src/app.ts", "typescript", "TypeScript"],
      ["src/View.tsx", "tsx", "TSX"],
      ["scripts/run.py", "python", "Python"],
      ["src/main.rs", "rust", "Rust"],
      ["package.json", "json", "JSON"],
      ["index.html", "html", "HTML"],
      ["styles/app.css", "css", "CSS"],
      ["README.md", "markdown", "Markdown"],
      ["docs/guide.mdx", "markdown", "Markdown"],
      ["config.yaml", "yaml", "YAML"],
      ["config.yml", "yaml", "YAML"],
      ["schema.sql", "sql", "SQL"],
      ["manifest.xml", "xml", "XML"],
      ["logo.svg", "xml", "XML"],
      ["scripts/deploy.sh", "shell", "Shell"],
      ["scripts/init.zsh", "shell", "Shell"],
      [".env.local", "shell", "Shell"],
      [".bashrc", "shell", "Shell"],
      ["Cargo.toml", "toml", "TOML"],
      ["Dockerfile", "dockerfile", "Dockerfile"],
      ["Dockerfile.prod", "dockerfile", "Dockerfile"],
      [".editorconfig", "properties", "INI"],
      ["main.go", "go", "Go"],
    ];

    for (const [path, expectedId, expectedLabel] of cases) {
      const spec = resolveEditorLanguage(path);
      expect(spec?.id, path).toBe(expectedId);
      expect(editorLanguageLabel(path), path).toBe(expectedLabel);
    }
  });

  it("returns null for unknown extensions and plain extensionless files", () => {
    expect(resolveEditorLanguage("notes.unknownext")).toBeNull();
    expect(resolveEditorLanguage("README")).toBeNull();
    expect(resolveEditorLanguage("")).toBeNull();
    expect(editorLanguageLabel("README")).toBeNull();
  });

  it("lazily loads real CodeMirror language extensions and caches by language id", async () => {
    const tsExt = await loadEditorLanguage("a.ts");
    const tsExtCached = await loadEditorLanguage("b.mts");
    expect(tsExt).toBe(tsExtCached);

    const loaded = await Promise.all([
      loadEditorLanguage("a.tsx"),
      loadEditorLanguage("a.py"),
      loadEditorLanguage("a.rs"),
      loadEditorLanguage("a.json"),
      loadEditorLanguage("a.html"),
      loadEditorLanguage("a.css"),
      loadEditorLanguage("a.md"),
      loadEditorLanguage("a.yaml"),
      loadEditorLanguage("a.sql"),
      loadEditorLanguage("a.xml"),
      loadEditorLanguage("a.sh"),
    ]);
    for (const ext of loaded) {
      expect(ext).toBeTruthy();
    }

    const plain = await loadEditorLanguage("plain.unknownext");
    expect(plain).toEqual([]);
  });
});

// ── 2. CRLF / LF / CR line-ending preservation ───────────────────────────────

describe("keepLineEndings", () => {
  it("detects dominant line endings accurately", () => {
    expect(dominantLineEnding("a\nb\nc")).toBe("\n");
    expect(dominantLineEnding("a\r\nb\r\nc")).toBe("\r\n");
    expect(dominantLineEnding("a\rb\rc")).toBe("\r");
    expect(dominantLineEnding("a\r\nb\n")).toBe("\n");
    expect(dominantLineEnding("single")).toBe("\n");
  });

  it("preserves CRLF across edits, new lines, undo, and redo", () => {
    const original = "line1\r\nline2\r\nline3\r\n";
    const { extension, read } = keepLineEndings(original);
    const parent = document.createElement("div");
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: original,
        extensions: [history(), extension],
      }),
    });

    expect(read(view.state)).toBe(original);

    // Edit line 2 and insert a brand new line — newly inserted line must inherit CRLF.
    const line2 = view.state.doc.line(2);
    view.dispatch({
      changes: { from: line2.from, to: line2.to, insert: "edited\ninserted" },
    });
    expect(read(view.state)).toBe("line1\r\nedited\r\ninserted\r\nline3\r\n");

    // Undo restores the exact original CRLF buffer.
    undo(view);
    expect(read(view.state)).toBe(original);

    // Redo restores the edited CRLF buffer.
    redo(view);
    expect(read(view.state)).toBe("line1\r\nedited\r\ninserted\r\nline3\r\n");

    view.destroy();
  });

  it("preserves untouched mixed line endings on non-edited lines", () => {
    const mixed = "first\r\nsecond\nthird\r\n";
    const { extension, read } = keepLineEndings(mixed);
    const parent = document.createElement("div");
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: mixed,
        extensions: [history(), extension],
      }),
    });

    view.dispatch({ changes: { from: 0, to: 5, insert: "FIRST" } });
    expect(read(view.state)).toBe("FIRST\r\nsecond\nthird\r\n");
    view.destroy();
  });
});

// ── 3. Wrap defaults & preference persistence ────────────────────────────────

describe("wrap preference", () => {
  it("defaults Markdown and prose/text files to wrap=true and code files to wrap=false", () => {
    expect(classifyWrapCategory("README.md")).toBe("prose");
    expect(defaultWrapForFile("README.md")).toBe(true);
    expect(defaultWrapForFile("notes.txt")).toBe(true);
    expect(defaultWrapForFile("app.log")).toBe(true);
    expect(defaultWrapForFile("LICENSE")).toBe(true);

    expect(classifyWrapCategory("src/index.ts")).toBe("code");
    expect(defaultWrapForFile("src/index.ts")).toBe(false);
    expect(defaultWrapForFile("src/main.rs")).toBe(false);
    expect(defaultWrapForFile("config.json")).toBe(false);
  });

  it("remembers user preference independently for code vs prose categories", () => {
    expect(readWrapPreference("a.ts")).toBe(false);
    expect(readWrapPreference("a.md")).toBe(true);

    writeWrapPreference("a.ts", true);
    expect(readWrapPreference("a.ts")).toBe(true);
    expect(readWrapPreference("b.rs")).toBe(true);
    // Prose default stays unaffected.
    expect(readWrapPreference("a.md")).toBe(true);

    writeWrapPreference("a.md", false);
    expect(readWrapPreference("notes.txt")).toBe(false);
    expect(readWrapPreference("b.rs")).toBe(true);
  });
});

// ── 4. Non-UTF-8 / Binary / Large file safety guards ─────────────────────────

describe("file preview safety guard classification", () => {
  function preview(overrides: Partial<FilePreview> = {}): FilePreview {
    return { text: "hello", byteSize: 5, binary: false, truncated: false, ...overrides };
  }

  it("classifies images, binaries, and NUL-byte payloads as non-editable", () => {
    const img = classifyFilePreview(
      preview({ dataUrl: "data:image/png;base64,AA", binary: true, text: undefined }),
      "pic.png",
    );
    expect(img?.kind).toBe("image");
    expect(canEditClassification(img, true)).toBe(false);

    const bin = classifyFilePreview(
      preview({ binary: true, text: undefined, byteSize: 4096 }),
      "archive.bin",
    );
    expect(bin?.kind).toBe("binary");
    expect(canEditClassification(bin, true)).toBe(false);

    const nulText = classifyFilePreview(
      preview({ binary: false, text: "abc\u0000def" }),
      "weird.dat",
    );
    expect(nulText?.kind).toBe("binary");
    expect(canEditClassification(nulText, true)).toBe(false);
  });

  it("classifies non-UTF-8 files as non-utf8 read-only protection", () => {
    const gbk = classifyFilePreview(
      preview({ lossyUtf8: true, text: "hi\uFFFD\uFFFD", byteSize: 120 }),
      "gbk.txt",
    );
    expect(gbk?.kind).toBe("non-utf8");
    expect(canEditClassification(gbk, true)).toBe(false);
  });

  it("automatically switches > 2MB files to large-readonly protection and slices huge payloads", () => {
    const hugeMeta = classifyFilePreview(
      preview({ byteSize: LARGE_FILE_READONLY_BYTES + 1, text: "partial", truncated: true }),
      "giant.log",
    );
    expect(hugeMeta?.kind).toBe("large-readonly");
    expect(canEditClassification(hugeMeta, true)).toBe(false);

    const hugeUnclipped = classifyFilePreview(
      preview({
        byteSize: LARGE_FILE_READONLY_BYTES + 1024,
        text: "x".repeat(LARGE_FILE_DISPLAY_MAX_CHARS + 500),
        truncated: false,
      }),
      "huge.json",
    );
    expect(hugeUnclipped?.kind).toBe("large-readonly");
    if (hugeUnclipped?.kind === "large-readonly") {
      expect(hugeUnclipped.textSliced).toBe(true);
      expect(hugeUnclipped.text.length).toBe(LARGE_FILE_DISPLAY_MAX_CHARS);
    }
    expect(canEditClassification(hugeUnclipped, true)).toBe(false);
  });

  it("blocks editing on truncated <= 2MB files while allowing whole UTF-8 text and empty files", () => {
    const trunc = classifyFilePreview(
      preview({ byteSize: 700 * 1024, truncated: true, text: "head" }),
      "mid.ts",
    );
    expect(trunc?.kind).toBe("truncated-readonly");
    expect(canEditClassification(trunc, true)).toBe(false);

    const empty = classifyFilePreview(preview({ byteSize: 0, text: "" }), "new.ts");
    expect(empty?.kind).toBe("empty");
    expect(canEditClassification(empty, true)).toBe(true);
    expect(canEditClassification(empty, false)).toBe(false);

    const md = classifyFilePreview(preview({ text: "# Title" }), "doc.md");
    expect(md?.kind).toBe("text");
    if (md?.kind === "text") expect(md.isMarkdown).toBe(true);
    expect(canEditClassification(md, true)).toBe(true);
  });
});

// ── 5. 6-theme token integration & opaque gutter guarantee ───────────────────

describe("6-theme adaptation and opaque line-number gutter", () => {
  it("classifies all 2 light + 4 dark themes and avoids hardcoded hex colors", () => {
    expect(ALL_EDITOR_THEMES).toEqual([
      "light",
      "light-modern",
      "dark",
      "dark-modern",
      "dracula",
      "catppuccin-mocha",
    ]);
    expect(isDarkThemeVariant("light")).toBe(false);
    expect(isDarkThemeVariant("light-modern")).toBe(false);
    expect(isDarkThemeVariant("dark")).toBe(true);
    expect(isDarkThemeVariant("dark-modern")).toBe(true);
    expect(isDarkThemeVariant("dracula")).toBe(true);
    expect(isDarkThemeVariant("catppuccin-mocha")).toBe(true);

    const css = readFileSync(resolve(__dirname, "code-editor.module.css"), "utf8");
    const themeTs = readFileSync(resolve(__dirname, "theme.ts"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(themeTs).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    // Opaque sticky gutter rules must be present to prevent horizontal scroll bleed-through.
    expect(css).toContain("--cm-gutter-bg: var(--h-bg-app)");
    expect(css).toContain("position: sticky");
    expect(css).toContain("z-index: 2");
    expect(css).toContain(':global([data-theme="dracula"]) .host');
    expect(css).toContain(':global([data-theme="catppuccin-mocha"]) .host');
  });

  it("reactively switches across all 6 themes without unmounting or losing edits", async () => {
    const store = createStore();
    store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: "light-modern" });

    const { getByTestId } = render(
      <Provider store={store}>
        <CodeEditor value="const answer = 42;" filePath="demo.ts" />
      </Provider>,
    );

    const host = getByTestId("codemirror-editor");
    const cmEditor = host.querySelector(".cm-editor")!;
    expect(host.getAttribute("data-editor-theme")).toBe("light-modern");
    expect(cmEditor.textContent).toContain("const answer = 42;");

    for (const variant of [
      "light",
      "dark",
      "dark-modern",
      "dracula",
      "catppuccin-mocha",
    ] as ThemeVariant[]) {
      store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: variant });
      await waitFor(() => {
        expect(host.getAttribute("data-editor-theme")).toBe(variant);
      });
      // Same mounted DOM node: switching theme never remounts the editor.
      expect(host.querySelector(".cm-editor")).toBe(cmEditor);
    }
  });
});

// ── 6. Copy without line numbers ─────────────────────────────────────────────

describe("copy selection excludes line numbers", () => {
  it("strips gutter line numbers even when a DOM range spans gutters and multiple lines", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div class="cm-editor">
        <div class="cm-scroller">
          <div class="cm-gutters">
            <div class="cm-gutter cm-lineNumbers">
              <div class="cm-gutterElement">1</div>
              <div class="cm-gutterElement">2</div>
              <div class="cm-gutterElement">3</div>
            </div>
          </div>
          <div class="cm-content">
            <div class="cm-line">const a = 1;</div>
            <div class="cm-line">const b = 2;</div>
            <div class="cm-line">const c = 3;</div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(root);

    const editorRoot = root.querySelector(".cm-editor")!;
    const contentRoot = root.querySelector(".cm-content")!;
    const range = document.createRange();
    // Deliberately select the entire scroller INCLUDING `.cm-gutters`!
    range.selectNodeContents(root.querySelector(".cm-scroller")!);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const extracted = extractCleanSelectionText(sel, editorRoot, contentRoot);
    expect(extracted).toBe("const a = 1;\nconst b = 2;\nconst c = 3;");
    expect(extracted).not.toMatch(/^\s*1\b/m);

    const html = serializePlainCopyHtml(extracted!, document);
    const parsed = document.createElement("div");
    parsed.innerHTML = html;
    expect(parsed.children).toHaveLength(1);
    expect(parsed.children[0].tagName).toBe("PRE");
    expect(parsed.textContent).toBe("const a = 1;\nconst b = 2;\nconst c = 3;");

    // Selecting strictly inside gutters copies nothing.
    const gutterRange = document.createRange();
    gutterRange.selectNodeContents(root.querySelector(".cm-gutters")!);
    sel.removeAllRanges();
    sel.addRange(gutterRange);
    expect(extractCleanSelectionText(sel, editorRoot, contentRoot)).toBeNull();

    sel.removeAllRanges();
    root.remove();
  });

  it("writes line-number-free plain and HTML clipboard data on copy in both read-only and edit modes", () => {
    const store = createStore();
    const docText = "alpha()\nbeta()\ngamma()";
    const { getByTestId, rerender } = render(
      <Provider store={store}>
        <CodeEditor value={docText} filePath="sample.ts" readOnly wrap />
      </Provider>,
    );

    const host = getByTestId("codemirror-editor");
    const content = host.querySelector(".cm-content")!;
    const gutter = host.querySelector(".cm-gutters");
    expect(gutter?.getAttribute("aria-hidden")).toBe("true");

    // Select all inside read-only editor via DOM selection spanning scroller.
    const range = document.createRange();
    range.selectNodeContents(host.querySelector(".cm-scroller")!);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const written = new Map<string, string>();
    const copyEvent = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(copyEvent, "clipboardData", {
      value: {
        setData: (type: string, data: string) => written.set(type, data),
      },
    });

    content.dispatchEvent(copyEvent);
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(written.get("text/plain")).toBe(docText);
    expect(written.get("text/html")).toContain("<pre");
    expect(written.get("text/html")).not.toContain("cm-gutter");
    expect(written.get("text/plain")).not.toContain("1alpha");

    // Even if the copy event originates on `.cm-gutters` / `.cm-scroller`, host
    // fallback strips every line number cleanly.
    const gutterCopyWritten = new Map<string, string>();
    const gutterCopyEvent = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(gutterCopyEvent, "clipboardData", {
      value: {
        setData: (type: string, data: string) => gutterCopyWritten.set(type, data),
      },
    });
    gutter!.dispatchEvent(gutterCopyEvent);
    expect(gutterCopyEvent.defaultPrevented).toBe(true);
    expect(gutterCopyWritten.get("text/plain")).toBe(docText);
    expect(gutterCopyWritten.get("text/plain")).not.toContain("1");

    // Also verify editable mode via direct EditorView selection copy handler.
    const editParent = document.createElement("div");
    document.body.appendChild(editParent);
    const view = new EditorView({
      parent: editParent,
      state: EditorState.create({
        doc: docText,
        selection: { anchor: 0, head: docText.length },
      }),
    });
    const editWritten = new Map<string, string>();
    const editCopy = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(editCopy, "clipboardData", {
      value: { setData: (type: string, data: string) => editWritten.set(type, data) },
    });
    expect(handleEditorCopyEvent(editCopy, view, false)).toBe(true);
    expect(editWritten.get("text/plain")).toBe(docText);
    view.destroy();
    editParent.remove();
    sel.removeAllRanges();

    // Toggling wrap updates `.cm-lineWrapping` dynamically without unmounting.
    expect(content.classList.contains("cm-lineWrapping")).toBe(true);
    rerender(
      <Provider store={store}>
        <CodeEditor value={docText} filePath="sample.ts" readOnly wrap={false} />
      </Provider>,
    );
    expect(content.classList.contains("cm-lineWrapping")).toBe(false);
  });

  it("handles Mod-s save and Escape cancel callbacks in edit mode", () => {
    const store = createStore();
    const onSave = vi.fn();
    const onCancel = vi.fn();
    const { getByTestId } = render(
      <Provider store={store}>
        <CodeEditor
          value="hello"
          filePath="a.ts"
          onSave={onSave}
          onCancel={onCancel}
        />
      </Provider>,
    );

    const content = getByTestId("codemirror-editor").querySelector(".cm-content")!;
    // In jsdom (non-Mac navigator.platform), CodeMirror maps `Mod` to Ctrl.
    fireEvent.keyDown(content, { key: "s", ctrlKey: true });
    expect(onSave).toHaveBeenCalledTimes(1);

    // When search panel is open, Escape closes search first without cancelling edit.
    fireEvent.keyDown(content, { key: "f", ctrlKey: true });
    expect(getByTestId("codemirror-editor").querySelector(".cm-search")).not.toBeNull();
    fireEvent.keyDown(content, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();

    // Once search is closed, Escape triggers onCancel.
    fireEvent.keyDown(content, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
