import { isMap, isScalar, parseDocument } from "yaml";

export const MAX_SKILL_CONTENT_CHARS = 100_000;

export interface SkillDraftValidation {
  /** Hard client-side guard (empty draft or invalid YAML 1.1 `name`) that blocks saving. */
  blockingError: string | null;
  /** Gentle authoring hints aligned with Core `_validate_frontmatter` / `_validate_content_size`. */
  warnings: string[];
}

export function countUnicodeCodePoints(text: string): number {
  return Array.from(text).length;
}

interface FrontmatterSplit {
  hasFrontmatter: boolean;
  closed: boolean;
  frontmatterText: string;
  body: string;
}

// Exact 29 Unicode code points where Python 3 `str.isspace()` (and Unicode `\s`) is True.
// Explicitly excludes U+FEFF (BOM), which JS `\s` / `String.prototype.trim()` strips but
// Python `str.strip()` and Core `_FRONTMATTER_END_RE = re.compile(r'\n---\s*\n')` do NOT.
const PY_STRIP_EDGE_RE =
  /^[\u0009-\u000D\u001C-\u001F\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\u0009-\u000D\u001C-\u001F\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/gu;

export function stripPythonWhitespace(text: string): string {
  return text.replace(PY_STRIP_EDGE_RE, "");
}

/**
 * Aligns with Core `tools/skill_manager_tool.py::_validate_frontmatter`:
 * strips all leading UTF-8 BOMs (`content.lstrip("\ufeff")`), checks leading `---`
 * (preserving inline comments like `--- # frontmatter`), and locates the closing
 * `---` line matching Python `strip()` / `\s*` Unicode whitespace semantics
 * (explicitly NOT treating `\uFEFF` as whitespace).
 */
function splitFrontmatter(content: string): FrontmatterSplit {
  const normalized = content.replace(/^\uFEFF+/, "");
  if (!normalized.startsWith("---")) {
    return { hasFrontmatter: false, closed: false, frontmatterText: "", body: normalized };
  }
  const afterOpen = normalized.slice(3);
  const firstNewline = afterOpen.indexOf("\n");
  if (firstNewline === -1) {
    return { hasFrontmatter: true, closed: false, frontmatterText: afterOpen, body: "" };
  }

  const rawFirstLine = afterOpen.slice(0, firstNewline);
  const cleanFirstLine = stripPythonWhitespace(rawFirstLine) === "" ? "" : rawFirstLine;

  let cursor = firstNewline + 1;
  while (cursor <= afterOpen.length) {
    const nextNewline = afterOpen.indexOf("\n", cursor);
    const lineEnd = nextNewline === -1 ? afterOpen.length : nextNewline;
    const rawLine = afterOpen.slice(cursor, lineEnd);
    const lineNoCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (lineNoCr.startsWith("---") && stripPythonWhitespace(lineNoCr.slice(3)) === "") {
      const middle = afterOpen.slice(firstNewline, cursor);
      const frontmatterText = `${cleanFirstLine}${middle}`;
      const body = nextNewline === -1 ? "" : afterOpen.slice(nextNewline + 1);
      return {
        hasFrontmatter: true,
        closed: true,
        frontmatterText,
        body,
      };
    }
    if (nextNewline === -1) break;
    cursor = nextNewline + 1;
  }

  return { hasFrontmatter: true, closed: false, frontmatterText: afterOpen, body: "" };
}

// In PyYAML 1.1, plain leading-zero digit tokens containing 8 or 9 (e.g. `08`, `09`, `089`, `-08`)
// fail the octal int regex (`^[-+]?0[0-7_]+$`) and therefore resolve as legal strings, whereas
// JS `yaml`'s `yaml-1.1` schema parses them as base-10 numbers.
const PYYAML_NON_OCTAL_LEADING_ZERO_RE = /^[+-]?0[0-9_]*[89][0-9_]*$/;

type NameScalarResult =
  | { ok: true; value: string }
  | { ok: false; reason: "not_string" | "blank" };

function resolvePyYaml11NameScalar(node: unknown): NameScalarResult {
  if (!isScalar(node)) return { ok: false, reason: "not_string" };
  let raw: string | null = null;
  if (typeof node.value === "string") {
    raw = node.value;
  } else if (
    typeof node.value === "number" &&
    node.type === "PLAIN" &&
    typeof node.source === "string" &&
    PYYAML_NON_OCTAL_LEADING_ZERO_RE.test(node.source)
  ) {
    raw = node.source;
  }
  if (raw === null) return { ok: false, reason: "not_string" };
  if (raw.trim().length === 0 || stripPythonWhitespace(raw).length === 0) {
    return { ok: false, reason: "blank" };
  }
  // Preserve exact raw string (without `.trim()`) so trailing-space renames are detected.
  return { ok: true, value: raw };
}

/**
 * Parses `name` from YAML frontmatter using PyYAML 1.1 scalar rules.
 * Returns the exact raw non-blank string or `null` when missing/invalid.
 */
export function extractYamlFrontmatterName(content: string): string | null {
  const split = splitFrontmatter(content);
  if (!split.hasFrontmatter || !split.closed) return null;
  try {
    const doc = parseDocument(split.frontmatterText, { schema: "yaml-1.1" });
    if (doc.errors.length > 0 || !isMap(doc.contents)) return null;
    const namePair = doc.contents.items.find(
      (pair) => isScalar(pair.key) && String(pair.key.value) === "name",
    );
    if (!namePair) return null;
    const resolved = resolvePyYaml11NameScalar(namePair.value);
    return resolved.ok ? resolved.value : null;
  } catch {
    return null;
  }
}

export function validateSkillMarkdownDraft(
  content: string,
  originalContent?: string,
): SkillDraftValidation {
  if (!stripPythonWhitespace(content) || !stripPythonWhitespace(content.replace(/^\uFEFF+/, ""))) {
    return {
      blockingError: "SKILL.md 内容不能为空，请填写 YAML frontmatter 与说明正文。",
      warnings: [],
    };
  }

  let blockingError: string | null = null;
  const warnings: string[] = [];
  const split = splitFrontmatter(content);

  if (!split.hasFrontmatter) {
    warnings.push(
      "未检测到开头的 YAML frontmatter（以 --- 包裹），内核要求包含 name 和 description 字段。",
    );
  } else if (!split.closed) {
    warnings.push("YAML frontmatter 缺少闭合的 --- 分隔线，保存时内核会校验失败。");
  } else {
    const doc = parseDocument(split.frontmatterText, { schema: "yaml-1.1" });
    if (doc.errors.length > 0) {
      const msg = doc.errors[0]!.message.split("\n")[0];
      blockingError = `YAML frontmatter 解析失败：${msg}`;
    } else if (!isMap(doc.contents)) {
      blockingError = "YAML frontmatter 必须是键值对映射（key: value）。";
    } else {
      const namePair = doc.contents.items.find(
        (pair) => isScalar(pair.key) && String(pair.key.value) === "name",
      );
      if (!namePair) {
        blockingError =
          "YAML frontmatter 缺少必需的 name 字段（非空字符串），否则内核将拒绝保存或跳过该技能。";
      } else {
        const resolvedName = resolvePyYaml11NameScalar(namePair.value);
        if (!resolvedName.ok) {
          blockingError =
            resolvedName.reason === "blank"
              ? "YAML frontmatter 中的 name 不能为空字符串，否则内核下次扫描会跳过该技能。"
              : "YAML frontmatter 中的 name 必须是非空字符串（数字或 on/off/yes/no/true/false/null 等 YAML 1.1 关键字请加引号），否则内核下次扫描会跳过该技能。";
        } else if (originalContent) {
          const originalYamlName = extractYamlFrontmatterName(originalContent);
          if (originalYamlName !== null && resolvedName.value !== originalYamlName) {
            warnings.push(
              `你修改了 frontmatter 中的 name（从「${originalYamlName}」改为「${resolvedName.value}」），保存后技能名称与引用标识可能变化。`,
            );
          }
        }
      }

      const descPair = doc.contents.items.find(
        (pair) => isScalar(pair.key) && String(pair.key.value) === "description",
      );
      const rawDesc = descPair && isScalar(descPair.value) ? descPair.value.value : descPair?.value;
      if (
        !descPair ||
        rawDesc === null ||
        rawDesc === undefined ||
        String(rawDesc).trim() === ""
      ) {
        warnings.push("YAML frontmatter 缺少必需字段：description，保存时内核可能会拒绝。");
      }

      if (!stripPythonWhitespace(split.body)) {
        warnings.push("YAML frontmatter 下方还没有正文内容，内核要求正文不能为空。");
      }
    }
  }

  const codePointCount = countUnicodeCodePoints(content);
  if (codePointCount > MAX_SKILL_CONTENT_CHARS) {
    warnings.push(
      `内容长度为 ${codePointCount.toLocaleString("en-US")} 字符，超过内核 ${MAX_SKILL_CONTENT_CHARS.toLocaleString("en-US")} 字符上限。`,
    );
  }

  return { blockingError, warnings };
}
