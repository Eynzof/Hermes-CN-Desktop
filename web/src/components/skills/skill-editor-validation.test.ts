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

  it("extracts frontmatter with inline trailing comment on opening fence and still blocks invalid YAML 1.1 name (R2 P1-4)", () => {
    const commentedOff = "--- # frontmatter\nname: off\ndescription: Valid.\n---\n# Body\n";
    const result = validateSkillMarkdownDraft(commentedOff);
    expect(result.blockingError).toBeTruthy();
    expect(result.blockingError).toContain("name");

    const commentedValid = "--- # frontmatter\nname: my-skill\ndescription: Valid.\n---\n# Body\n";
    expect(validateSkillMarkdownDraft(commentedValid)).toEqual({
      blockingError: null,
      warnings: [],
    });
  });

  it("handles Unicode whitespace (NBSP \\u00A0 / ideographic \\u3000) on opening/closing fences just like Core Python strip() (R3 P1-2)", () => {
    const nbspCloseOff = "--- # frontmatter\nname: off\ndescription: x\n---\u00A0\nbody";
    const res1 = validateSkillMarkdownDraft(nbspCloseOff);
    expect(res1.blockingError).toBeTruthy();
    expect(res1.blockingError).toContain("name");

    const nbspBothOff = "---\u00A0\nname: off\ndescription: x\n---\u3000\nbody";
    const res2 = validateSkillMarkdownDraft(nbspBothOff);
    expect(res2.blockingError).toBeTruthy();
    expect(res2.blockingError).toContain("name");

    const nbspValid = "---\u00A0\nname: my-skill\ndescription: Valid.\n---\u00A0\n# Body\n";
    expect(validateSkillMarkdownDraft(nbspValid)).toEqual({
      blockingError: null,
      warnings: [],
    });
  });

  it("strips multiple leading UTF-8 BOMs and excludes \\uFEFF from closing-fence whitespace like Core Python lstrip/strip (R4 P1-2)", () => {
    const doubleBomOff = "\uFEFF\uFEFF--- # frontmatter\nname: off\ndescription: x\n---\u00A0\nbody";
    const res1 = validateSkillMarkdownDraft(doubleBomOff);
    expect(res1.blockingError).toBeTruthy();
    expect(res1.blockingError).toContain("name");

    const doubleBomValid = "\uFEFF\uFEFF---\nname: my-skill\ndescription: Valid.\n---\n# Body\n";
    expect(validateSkillMarkdownDraft(doubleBomValid)).toEqual({
      blockingError: null,
      warnings: [],
    });

    // Python str.strip() and \n---\s*\n do NOT treat U+FEFF as whitespace, so `---\uFEFF` does NOT close frontmatter.
    const bomOnClosingFence = "---\nname: my-skill\ndescription: Valid.\n---\uFEFF\n# Body\n";
    const res3 = validateSkillMarkdownDraft(bomOnClosingFence);
    expect(res3.warnings.some((w) => w.includes("闭合"))).toBe(true);
  });

  it("treats PyYAML 1.1 non-octal 08/09 scalars as valid strings and compares exact raw names without trimming trailing spaces (R2 P2-2)", () => {
    for (const validPyYamlStr of ["08", "09", "089", "-08", "+09"]) {
      const doc = `---\nname: ${validPyYamlStr}\ndescription: Valid.\n---\n# Body\n`;
      expect(validateSkillMarkdownDraft(doc).blockingError).toBeNull();
      expect(extractYamlFrontmatterName(doc)).toBe(validPyYamlStr);
    }
    // True octal / decimal ints are still blocked
    for (const badInt of ["07", "010", "123"]) {
      const doc = `---\nname: ${badInt}\ndescription: Valid.\n---\n# Body\n`;
      expect(validateSkillMarkdownDraft(doc).blockingError).toBeTruthy();
    }

    // Trailing space rename ("foo" -> "foo ") must still emit rename warning
    const orig = '---\nname: "foo"\ndescription: Original.\n---\n# Body\n';
    const trailingRenamed = '---\nname: "foo "\ndescription: Original.\n---\n# Body\n';
    const res = validateSkillMarkdownDraft(trailingRenamed, orig);
    expect(res.blockingError).toBeNull();
    expect(res.warnings.some((w) => w.includes("修改了 frontmatter 中的 name"))).toBe(true);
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
