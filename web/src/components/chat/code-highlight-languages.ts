import type { Parser } from "@lezer/common";
import type { BundledLanguage } from "streamdown";

export type CanonicalHighlightLanguage =
  | "javascript"
  | "jsx"
  | "typescript"
  | "tsx"
  | "python"
  | "rust"
  | "json"
  | "css"
  | "html"
  | "xml"
  | "markdown"
  | "sql"
  | "yaml"
  | "shell"
  | "go"
  | "c"
  | "cpp"
  | "java"
  | "kotlin"
  | "csharp"
  | "ruby"
  | "swift"
  | "toml"
  | "diff"
  | "dockerfile"
  | "properties";

const LANGUAGE_ALIASES: Record<string, CanonicalHighlightLanguage> = {
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  py: "python",
  python: "python",
  python3: "python",
  py3: "python",
  pyi: "python",
  rs: "rust",
  rust: "rust",
  json: "json",
  jsonc: "json",
  json5: "json",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xhtml: "html",
  xml: "xml",
  svg: "xml",
  plist: "xml",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  sql: "sql",
  sqlite: "sql",
  postgres: "sql",
  postgresql: "sql",
  psql: "sql",
  mysql: "sql",
  yaml: "yaml",
  yml: "yaml",
  bash: "shell",
  sh: "shell",
  shell: "shell",
  shellscript: "shell",
  zsh: "shell",
  fish: "shell",
  ksh: "shell",
  console: "shell",
  env: "shell",
  dotenv: "shell",
  go: "go",
  golang: "go",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  java: "java",
  kt: "kotlin",
  kotlin: "kotlin",
  cs: "csharp",
  csharp: "csharp",
  "c#": "csharp",
  rb: "ruby",
  ruby: "ruby",
  swift: "swift",
  toml: "toml",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  ini: "properties",
  cfg: "properties",
  conf: "properties",
  properties: "properties",
};

export const SUPPORTED_LANGUAGE_LIST = Object.keys(LANGUAGE_ALIASES) as BundledLanguage[];

export const COMMON_HIGHLIGHT_LANGUAGES: readonly CanonicalHighlightLanguage[] = [
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "python",
  "rust",
  "shell",
  "json",
  "css",
  "html",
  "yaml",
  "sql",
  "go",
  "diff",
];

export function resolveHighlightLanguage(language?: string | null): CanonicalHighlightLanguage | null {
  if (!language) return null;
  const cleaned = language.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!cleaned) return null;
  return LANGUAGE_ALIASES[cleaned] ?? null;
}

export const PARSER_LOADERS: Record<CanonicalHighlightLanguage, () => Promise<Parser>> = {
  javascript: async () => {
    const { javascriptLanguage } = await import("@codemirror/lang-javascript");
    return javascriptLanguage.parser;
  },
  jsx: async () => {
    const { jsxLanguage } = await import("@codemirror/lang-javascript");
    return jsxLanguage.parser;
  },
  typescript: async () => {
    const { typescriptLanguage } = await import("@codemirror/lang-javascript");
    return typescriptLanguage.parser;
  },
  tsx: async () => {
    const { tsxLanguage } = await import("@codemirror/lang-javascript");
    return tsxLanguage.parser;
  },
  python: async () => {
    const { pythonLanguage } = await import("@codemirror/lang-python");
    return pythonLanguage.parser;
  },
  rust: async () => {
    const { rustLanguage } = await import("@codemirror/lang-rust");
    return rustLanguage.parser;
  },
  json: async () => {
    const { jsonLanguage } = await import("@codemirror/lang-json");
    return jsonLanguage.parser;
  },
  css: async () => {
    const { cssLanguage } = await import("@codemirror/lang-css");
    return cssLanguage.parser;
  },
  html: async () => {
    const { htmlLanguage } = await import("@codemirror/lang-html");
    return htmlLanguage.parser;
  },
  xml: async () => {
    const { xmlLanguage } = await import("@codemirror/lang-xml");
    return xmlLanguage.parser;
  },
  markdown: async () => {
    const { markdownLanguage } = await import("@codemirror/lang-markdown");
    return markdownLanguage.parser;
  },
  sql: async () => {
    const { sql } = await import("@codemirror/lang-sql");
    return sql().language.parser;
  },
  yaml: async () => {
    const { yamlLanguage } = await import("@codemirror/lang-yaml");
    return yamlLanguage.parser;
  },
  shell: async () => {
    const [{ StreamLanguage }, { shell }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/shell"),
    ]);
    return StreamLanguage.define(shell).parser;
  },
  go: async () => {
    const [{ StreamLanguage }, { go }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/go"),
    ]);
    return StreamLanguage.define(go).parser;
  },
  c: async () => {
    const [{ StreamLanguage }, { c }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(c).parser;
  },
  cpp: async () => {
    const [{ StreamLanguage }, { cpp }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(cpp).parser;
  },
  java: async () => {
    const [{ StreamLanguage }, { java }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(java).parser;
  },
  kotlin: async () => {
    const [{ StreamLanguage }, { kotlin }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(kotlin).parser;
  },
  csharp: async () => {
    const [{ StreamLanguage }, { csharp }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(csharp).parser;
  },
  ruby: async () => {
    const [{ StreamLanguage }, { ruby }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/ruby"),
    ]);
    return StreamLanguage.define(ruby).parser;
  },
  swift: async () => {
    const [{ StreamLanguage }, { swift }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/swift"),
    ]);
    return StreamLanguage.define(swift).parser;
  },
  toml: async () => {
    const [{ StreamLanguage }, { toml }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/toml"),
    ]);
    return StreamLanguage.define(toml).parser;
  },
  diff: async () => {
    const [{ StreamLanguage }, { diff }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/diff"),
    ]);
    return StreamLanguage.define(diff).parser;
  },
  dockerfile: async () => {
    const [{ StreamLanguage }, { dockerFile }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/dockerfile"),
    ]);
    return StreamLanguage.define(dockerFile).parser;
  },
  properties: async () => {
    const [{ StreamLanguage }, { properties }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/properties"),
    ]);
    return StreamLanguage.define(properties).parser;
  },
};
