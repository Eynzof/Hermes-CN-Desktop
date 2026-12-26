export interface EditorLanguageMeta {
  /** Stable identifier for caching and tests. */
  id: string;
  /** Short human-readable label for the file toolbar badge. */
  label: string;
}

const META_BY_ID: Record<string, EditorLanguageMeta> = {
  javascript: { id: "javascript", label: "JavaScript" },
  jsx: { id: "jsx", label: "JSX" },
  typescript: { id: "typescript", label: "TypeScript" },
  tsx: { id: "tsx", label: "TSX" },
  python: { id: "python", label: "Python" },
  rust: { id: "rust", label: "Rust" },
  json: { id: "json", label: "JSON" },
  html: { id: "html", label: "HTML" },
  css: { id: "css", label: "CSS" },
  markdown: { id: "markdown", label: "Markdown" },
  yaml: { id: "yaml", label: "YAML" },
  sql: { id: "sql", label: "SQL" },
  xml: { id: "xml", label: "XML" },
  shell: { id: "shell", label: "Shell" },
  toml: { id: "toml", label: "TOML" },
  dockerfile: { id: "dockerfile", label: "Dockerfile" },
  properties: { id: "properties", label: "INI" },
  diff: { id: "diff", label: "Diff" },
  go: { id: "go", label: "Go" },
  c: { id: "c", label: "C" },
  cpp: { id: "cpp", label: "C++" },
  java: { id: "java", label: "Java" },
  kotlin: { id: "kotlin", label: "Kotlin" },
  csharp: { id: "csharp", label: "C#" },
  ruby: { id: "ruby", label: "Ruby" },
  swift: { id: "swift", label: "Swift" },
};

const EXT_TO_LANGUAGE_ID: Record<string, string> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  py: "python",
  pyi: "python",
  pyw: "python",
  rs: "rust",
  json: "json",
  jsonc: "json",
  json5: "json",
  html: "html",
  htm: "html",
  xhtml: "html",
  css: "css",
  scss: "css",
  less: "css",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  mdc: "markdown",
  yaml: "yaml",
  yml: "yaml",
  sql: "sql",
  psql: "sql",
  sqlite: "sql",
  xml: "xml",
  svg: "xml",
  plist: "xml",
  xsl: "xml",
  xsd: "xml",
  csproj: "xml",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ksh: "shell",
  command: "shell",
  toml: "toml",
  ini: "properties",
  cfg: "properties",
  conf: "properties",
  properties: "properties",
  env: "shell",
  diff: "diff",
  patch: "diff",
  go: "go",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  cs: "csharp",
  rb: "ruby",
  swift: "swift",
  dockerfile: "dockerfile",
};

const BASENAME_TO_LANGUAGE_ID: Record<string, string> = {
  dockerfile: "dockerfile",
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".zshrc": "shell",
  ".zprofile": "shell",
  ".profile": "shell",
  ".env": "shell",
  ".editorconfig": "properties",
  ".gitconfig": "properties",
  "cargo.lock": "toml",
};

function extractBasename(filePath: string): string {
  const cleaned = (filePath || "").replace(/[\\/]+$/, "");
  return (cleaned.split(/[\\/]/).pop() ?? "").toLowerCase();
}

/**
 * Resolve a file path to its language metadata without importing CodeMirror.
 * Kept dependency-free so callers (e.g. file preview toolbar) don't pull
 * CodeMirror into route chunks before a file is opened.
 */
export function resolveEditorLanguageMeta(filePath: string): EditorLanguageMeta | null {
  const base = extractBasename(filePath);
  if (!base) return null;

  const exactId = BASENAME_TO_LANGUAGE_ID[base];
  if (exactId) return META_BY_ID[exactId] ?? null;

  if (base.startsWith(".env.")) return META_BY_ID.shell;
  if (base.startsWith("dockerfile.")) return META_BY_ID.dockerfile;

  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1);
  const id = EXT_TO_LANGUAGE_ID[ext];
  return id ? (META_BY_ID[id] ?? null) : null;
}

/** Short label for display in the preview toolbar (e.g. "TypeScript", "Rust"). */
export function editorLanguageLabel(filePath: string): string | null {
  return resolveEditorLanguageMeta(filePath)?.label ?? null;
}
