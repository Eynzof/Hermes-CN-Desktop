import { StreamLanguage, type LanguageSupport } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import {
  editorLanguageLabel,
  resolveEditorLanguageMeta,
  type EditorLanguageMeta,
} from "./language-meta";

export { editorLanguageLabel, resolveEditorLanguageMeta, type EditorLanguageMeta };

export interface EditorLanguageSpec extends EditorLanguageMeta {
  /** Lazy dynamic loader so grammar chunks load strictly on demand. */
  load: () => Promise<Extension | LanguageSupport>;
}

const extensionCache = new Map<string, Promise<Extension>>();

const LOADERS_BY_ID: Record<string, (() => Promise<Extension | LanguageSupport>) | undefined> = {
  javascript: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript();
  },
  jsx: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ jsx: true });
  },
  typescript: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ typescript: true });
  },
  tsx: async () => {
    const { javascript } = await import("@codemirror/lang-javascript");
    return javascript({ typescript: true, jsx: true });
  },
  python: async () => {
    const { python } = await import("@codemirror/lang-python");
    return python();
  },
  rust: async () => {
    const { rust } = await import("@codemirror/lang-rust");
    return rust();
  },
  json: async () => {
    const { json } = await import("@codemirror/lang-json");
    return json();
  },
  html: async () => {
    const { html } = await import("@codemirror/lang-html");
    return html();
  },
  css: async () => {
    const { css } = await import("@codemirror/lang-css");
    return css();
  },
  markdown: async () => {
    const { markdown } = await import("@codemirror/lang-markdown");
    return markdown();
  },
  yaml: async () => {
    const { yaml } = await import("@codemirror/lang-yaml");
    return yaml();
  },
  sql: async () => {
    const { sql } = await import("@codemirror/lang-sql");
    return sql();
  },
  xml: async () => {
    const { xml } = await import("@codemirror/lang-xml");
    return xml();
  },
  shell: async () => {
    const { shell } = await import("@codemirror/legacy-modes/mode/shell");
    return StreamLanguage.define(shell);
  },
  toml: async () => {
    const { toml } = await import("@codemirror/legacy-modes/mode/toml");
    return StreamLanguage.define(toml);
  },
  dockerfile: async () => {
    const { dockerFile } = await import("@codemirror/legacy-modes/mode/dockerfile");
    return StreamLanguage.define(dockerFile);
  },
  properties: async () => {
    const { properties } = await import("@codemirror/legacy-modes/mode/properties");
    return StreamLanguage.define(properties);
  },
  diff: async () => {
    const { diff } = await import("@codemirror/legacy-modes/mode/diff");
    return StreamLanguage.define(diff);
  },
  go: async () => {
    const { go } = await import("@codemirror/legacy-modes/mode/go");
    return StreamLanguage.define(go);
  },
  c: async () => {
    const { c } = await import("@codemirror/legacy-modes/mode/clike");
    return StreamLanguage.define(c);
  },
  cpp: async () => {
    const { cpp } = await import("@codemirror/legacy-modes/mode/clike");
    return StreamLanguage.define(cpp);
  },
  java: async () => {
    const { java } = await import("@codemirror/legacy-modes/mode/clike");
    return StreamLanguage.define(java);
  },
  kotlin: async () => {
    const { kotlin } = await import("@codemirror/legacy-modes/mode/clike");
    return StreamLanguage.define(kotlin);
  },
  csharp: async () => {
    const { csharp } = await import("@codemirror/legacy-modes/mode/clike");
    return StreamLanguage.define(csharp);
  },
  ruby: async () => {
    const { ruby } = await import("@codemirror/legacy-modes/mode/ruby");
    return StreamLanguage.define(ruby);
  },
  swift: async () => {
    const { swift } = await import("@codemirror/legacy-modes/mode/swift");
    return StreamLanguage.define(swift);
  },
};

/**
 * Resolve a file path to its lazy CodeMirror language spec, or `null` for plain
 * text / unsupported extensions.
 */
export function resolveEditorLanguage(filePath: string): EditorLanguageSpec | null {
  const meta = resolveEditorLanguageMeta(filePath);
  if (!meta) return null;
  const load = LOADERS_BY_ID[meta.id];
  return load ? { ...meta, load } : null;
}

/**
 * Lazily load and cache the CodeMirror language extension for `filePath`.
 * Returns `[]` when no grammar matches.
 */
export async function loadEditorLanguage(filePath: string): Promise<Extension> {
  const spec = resolveEditorLanguage(filePath);
  if (!spec) return [];

  let cached = extensionCache.get(spec.id);
  if (!cached) {
    cached = spec.load().catch((err) => {
      extensionCache.delete(spec.id);
      throw err;
    });
    extensionCache.set(spec.id, cached);
  }
  return cached;
}

/** Reset cached language loader promises (tests only). */
export function __resetLanguageCacheForTests(): void {
  extensionCache.clear();
}
