export const MAX_SKILL_CONTENT_CHARS = 100_000;

export interface SkillDraftValidation {
  /** Hard client-side guard (empty draft) that prevents sending an invalid empty write. */
  blockingError: string | null;
  /** Gentle authoring hints aligned with Core `_validate_frontmatter` / `_validate_content_size`. */
  warnings: string[];
}

export function validateSkillMarkdownDraft(content: string): SkillDraftValidation {
  if (!content.trim()) {
    return {
      blockingError: "SKILL.md 内容不能为空，请填写 YAML frontmatter 与说明正文。",
      warnings: [],
    };
  }

  const warnings: string[] = [];
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content;

  if (!/^---[ \t]*(?:\r?\n|$)/.test(normalized)) {
    warnings.push(
      "未检测到开头的 YAML frontmatter（以 --- 包裹），内核要求包含 name 和 description 字段。",
    );
  } else {
    const afterOpen = normalized.replace(/^---[ \t]*\r?\n?/, "");
    const closing = afterOpen.match(/(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/);
    if (!closing || closing.index === undefined) {
      warnings.push("YAML frontmatter 缺少闭合的 --- 分隔线，保存时内核会校验失败。");
    } else {
      const frontmatter = afterOpen.slice(0, closing.index);
      const body = afterOpen.slice(closing.index + closing[0].length);
      const missingFields: string[] = [];
      if (!/^[ \t]*name[ \t]*:/m.test(frontmatter)) missingFields.push("name");
      if (!/^[ \t]*description[ \t]*:/m.test(frontmatter)) missingFields.push("description");
      if (missingFields.length > 0) {
        warnings.push(
          `YAML frontmatter 缺少必需字段：${missingFields.join("、")}，保存时内核可能会拒绝。`,
        );
      }
      if (!body.trim()) {
        warnings.push("YAML frontmatter 下方还没有正文内容，内核要求正文不能为空。");
      }
    }
  }

  if (content.length > MAX_SKILL_CONTENT_CHARS) {
    warnings.push(
      `内容长度为 ${content.length.toLocaleString("en-US")} 字符，超过内核 ${MAX_SKILL_CONTENT_CHARS.toLocaleString("en-US")} 字符上限。`,
    );
  }

  return { blockingError: null, warnings };
}
