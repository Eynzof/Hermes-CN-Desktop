import { describe, expect, it } from "vitest";
import {
  countUnicodeCodePoints,
  extractYamlFrontmatterName,
  MAX_SKILL_CONTENT_CHARS,
  validateSkillMarkdownDraft,
} from "./skill-editor-validation";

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

  it("blocks invalid YAML 1.1 name scalars (numbers, booleans on/off/yes/no/y/n, null, empty) while accepting quoted strings (R1 P1-4)", () => {
    for (const rawName of ["123", "off", "on", "yes", "no", "y", "n", "true", "false", "null", "~", ""]) {
      const doc = `---\nname: ${rawName}\ndescription: Valid desc.\n---\n# Body\n`;
      const result = validateSkillMarkdownDraft(doc);
      expect(result.blockingError, `Expected blocking error for name: ${rawName}`).toBeTruthy();
      expect(result.blockingError).toContain("name");
    }

    // Quoted YAML 1.1 keywords and normal strings are valid strings
    const quotedOff = '---\nname: "off"\ndescription: Valid desc.\n---\n# Body\n';
    expect(validateSkillMarkdownDraft(quotedOff).blockingError).toBeNull();
    expect(extractYamlFrontmatterName(quotedOff)).toBe("off");
  });

  it("compares rename warning against original YAML name rather than list load alias (R1 P1-4)", () => {
    const original = "---\nname: demo\ndescription: Original.\n---\n# Body\n";
    const sameNameEditedBody = "---\nname: demo\ndescription: Updated desc.\n---\n# New body\n";
    const renamed = "---\nname: demo-v2\ndescription: Updated desc.\n---\n# New body\n";

    // Editing body without changing YAML name produces no rename warning
    expect(validateSkillMarkdownDraft(sameNameEditedBody, original).warnings).toEqual([]);
    // Changing YAML name produces a gentle rename notice referencing original YAML name
    const renamedRes = validateSkillMarkdownDraft(renamed, original);
    expect(renamedRes.blockingError).toBeNull();
    expect(renamedRes.warnings.some((w) => w.includes("demo") && w.includes("demo-v2"))).toBe(true);
  });

  it("warns gently on missing frontmatter, unclosed frontmatter, missing description, empty body, and oversize Unicode code points (R1 P2-4)", () => {
    expect(validateSkillMarkdownDraft("# Missing frontmatter").warnings[0]).toContain("YAML frontmatter");
    expect(validateSkillMarkdownDraft("---\nname: demo\ndescription: x\n# Unclosed").warnings[0]).toContain("闭合");
    expect(validateSkillMarkdownDraft("---\nname: demo\n---\nBody").warnings[0]).toContain("description");
    expect(validateSkillMarkdownDraft("---\nname: demo\ndescription: x\n---\n   ").warnings[0]).toContain("正文");

    // 60,000 emoji = 120,000 UTF-16 code units, but only 60,000 Unicode code points (< 100,000 limit!)
    const emojiUnderLimit = `---\nname: demo\ndescription: x\n---\n${"😀".repeat(60_000)}`;
    expect(countUnicodeCodePoints("😀😀")).toBe(2);
    expect(validateSkillMarkdownDraft(emojiUnderLimit).warnings.some((w) => w.includes("上限"))).toBe(false);

    // 100,001 code points DOES exceed the limit
    const emojiOverLimit = `---\nname: demo\ndescription: x\n---\n${"😀".repeat(MAX_SKILL_CONTENT_CHARS)}`;
    expect(validateSkillMarkdownDraft(emojiOverLimit).warnings.some((w) => w.includes("上限"))).toBe(true);
  });
});
