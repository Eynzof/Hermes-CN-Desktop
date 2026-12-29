import { describe, expect, it } from "vitest";
import { MAX_SKILL_CONTENT_CHARS, validateSkillMarkdownDraft } from "./skill-editor-validation";

describe("validateSkillMarkdownDraft", () => {
  it("blocks empty or whitespace-only drafts", () => {
    expect(validateSkillMarkdownDraft("").blockingError).toContain("不能为空");
    expect(validateSkillMarkdownDraft("  \n\t  ").blockingError).toContain("不能为空");
  });

  it("accepts valid SKILL.md with optional UTF-8 BOM and CRLF", () => {
    const valid = "\uFEFF---\r\nname: demo\r\ndescription: Use demo safely.\r\n---\r\n\r\n# Demo\r\nBody text.\r\n";
    expect(validateSkillMarkdownDraft(valid)).toEqual({
      blockingError: null,
      warnings: [],
    });
  });

  it("warns gently on missing frontmatter, unclosed frontmatter, missing required fields, empty body, and oversize content", () => {
    expect(validateSkillMarkdownDraft("# Missing frontmatter").warnings[0]).toContain("YAML frontmatter");
    expect(validateSkillMarkdownDraft("---\nname: demo\ndescription: x\n# Unclosed").warnings[0]).toContain("闭合");
    expect(validateSkillMarkdownDraft("---\nname: demo\n---\nBody").warnings[0]).toContain("description");
    expect(validateSkillMarkdownDraft("---\nname: demo\ndescription: x\n---\n   ").warnings[0]).toContain("正文");

    const huge = `---\nname: demo\ndescription: x\n---\n${"a".repeat(MAX_SKILL_CONTENT_CHARS)}`;
    expect(validateSkillMarkdownDraft(huge).warnings.some((w) => w.includes("上限"))).toBe(true);
  });
});
