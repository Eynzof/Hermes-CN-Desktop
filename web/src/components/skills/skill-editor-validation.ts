import { parse as parseYaml } from "yaml";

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

function splitFrontmatter(content: string): FrontmatterSplit {
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content;
  if (!/^---[ \t]*(?:\r?\n|$)/.test(normalized)) {
    return { hasFrontmatter: false, closed: false, frontmatterText: "", body: normalized };
  }
  const afterOpen = normalized.replace(/^---[ \t]*\r?\n?/, "");
  const closing = afterOpen.match(/(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/);
  if (!closing || closing.index === undefined) {
    return { hasFrontmatter: true, closed: false, frontmatterText: afterOpen, body: "" };
  }
  return {
    hasFrontmatter: true,
    closed: true,
    frontmatterText: afterOpen.slice(0, closing.index),
    body: afterOpen.slice(closing.index + closing[0].length),
  };
}

/**
 * Parses `name` from YAML frontmatter using YAML 1.1 rules (matching Python PyYAML
 * `yaml.safe_load`, where unquoted `on`/`off`/`yes`/`no`/`y`/`n`/`123`/`null` are
 * NOT strings). Returns the trimmed string or `null` when missing/invalid.
 */
export function extractYamlFrontmatterName(content: string): string | null {
  const split = splitFrontmatter(content);
  if (!split.hasFrontmatter || !split.closed) return null;
  try {
    const parsed: unknown = parseYaml(split.frontmatterText, { schema: "yaml-1.1" });
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rawName = (parsed as Record<string, unknown>).name;
    if (typeof rawName !== "string") return null;
    const trimmed = rawName.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function validateSkillMarkdownDraft(
  content: string,
  originalContent?: string,
): SkillDraftValidation {
  if (!content.trim()) {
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
    let parsed: unknown;
    try {
      parsed = parseYaml(split.frontmatterText, { schema: "yaml-1.1" });
    } catch (err) {
      const msg = err instanceof Error ? err.message.split("\n")[0] : "语法错误";
      blockingError = `YAML frontmatter 解析失败：${msg}`;
    }

    if (!blockingError) {
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        blockingError = "YAML frontmatter 必须是键值对映射（key: value）。";
      } else {
        const map = parsed as Record<string, unknown>;
        if (!("name" in map)) {
          blockingError =
            "YAML frontmatter 缺少必需的 name 字段（非空字符串），否则内核将拒绝保存或跳过该技能。";
        } else if (typeof map.name !== "string") {
          blockingError =
            "YAML frontmatter 中的 name 必须是非空字符串（数字或 on/off/yes/no/true/false/null 等 YAML 1.1 关键字请加引号），否则内核下次扫描会跳过该技能。";
        } else if (!map.name.trim()) {
          blockingError =
            "YAML frontmatter 中的 name 不能为空字符串，否则内核下次扫描会跳过该技能。";
        } else if (originalContent) {
          const originalYamlName = extractYamlFrontmatterName(originalContent);
          const currentYamlName = map.name.trim();
          if (originalYamlName && currentYamlName !== originalYamlName) {
            warnings.push(
              `你修改了 frontmatter 中的 name（从「${originalYamlName}」改为「${currentYamlName}」），保存后技能名称与引用标识可能变化。`,
            );
          }
        }

        const rawDesc = map.description;
        if (
          !("description" in map) ||
          rawDesc === null ||
          rawDesc === undefined ||
          String(rawDesc).trim() === ""
        ) {
          warnings.push("YAML frontmatter 缺少必需字段：description，保存时内核可能会拒绝。");
        }

        if (!split.body.trim()) {
          warnings.push("YAML frontmatter 下方还没有正文内容，内核要求正文不能为空。");
        }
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
