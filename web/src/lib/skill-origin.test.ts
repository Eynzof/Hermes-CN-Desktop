import { describe, expect, it } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import {
  detectSkillPathConflict,
  isSkillDeletable,
  isSkillEditable,
  isSkillLockable,
  isUserSkill,
  resolveSkillOrigin,
  skillDeleteBlockReason,
  skillDirectory,
  skillEditBlockReason,
} from "./skill-origin";

function skill(overrides: Partial<SkillInfo>): SkillInfo {
  return {
    name: "demo",
    description: "Demo skill.",
    category: "other",
    enabled: true,
    ...overrides,
  };
}

describe("skill origin", () => {
  it.each([
    ["bundled", "builtin"],
    ["agent", "user"],
    ["hub", "external"],
  ] as const)("maps Core provenance %s to %s", (provenance, expected) => {
    expect(resolveSkillOrigin(skill({ provenance }))).toBe(expected);
  });

  it("lets canonical provenance override a legacy origin", () => {
    const connectedCoreSkill = skill({ provenance: "agent", origin: "builtin" });
    expect(resolveSkillOrigin(connectedCoreSkill)).toBe("user");
    expect(isUserSkill(connectedCoreSkill)).toBe(true);
  });

  it("keeps the legacy name fallback for older runtimes", () => {
    expect(resolveSkillOrigin(skill({ name: "user/local-skill" }))).toBe("user");
  });

  it("derives source directories from POSIX and Windows markdown paths", () => {
    expect(skillDirectory("/home/hermes/demo/SKILL.md")).toBe("/home/hermes/demo");
    expect(skillDirectory("C:\\Users\\hermes\\demo\\SKILL.md")).toBe(
      "C:\\Users\\hermes\\demo",
    );
  });

  it("maps external provenance and gates deletion strictly to removable agent/hub skills", () => {
    expect(resolveSkillOrigin(skill({ provenance: "external" }))).toBe("external");
    expect(isUserSkill(skill({ provenance: "external" }))).toBe(true);

    expect(isSkillDeletable(skill({ provenance: "agent" }))).toBe(true);
    expect(isSkillDeletable(skill({ provenance: "hub" }))).toBe(true);
    expect(isSkillDeletable(skill({ provenance: "bundled" }))).toBe(false);
    expect(isSkillDeletable(skill({ provenance: "external" }))).toBe(false);
    expect(isSkillDeletable(skill({ provenance: "agent", required: true }))).toBe(false);
    expect(isSkillDeletable(skill({ provenance: "agent", locked: true }))).toBe(false);
    expect(isSkillDeletable(skill({ provenance: "hub", pinned: true }))).toBe(false);
    expect(isSkillDeletable(skill({ name: "hermes-agent", provenance: "agent" }))).toBe(false);
    expect(isSkillDeletable(skill({ origin: "user" }))).toBe(true);
    expect(isSkillDeletable(skill({ origin: "builtin" }))).toBe(false);
    expect(isSkillDeletable(skill({ origin: "external" }))).toBe(false);
  });

  it("blocks leading/trailing whitespace names and mismatched slash names while allowing exact path-disambiguated duplicates (P0-1)", () => {
    // Trailing/leading whitespace: Core strips query param and could delete sibling "dash"
    const trailingSpace = skill({
      name: "dash ",
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/custom/first",
    });
    const leadingSpace = skill({
      name: " dash",
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/custom/lead",
    });
    expect(isSkillDeletable(trailingSpace)).toBe(false);
    expect(isSkillDeletable(leadingSpace)).toBe(false);
    expect(skillDeleteBlockReason(trailingSpace)).toContain("首尾空格");

    // Standalone YAML name containing `/` that does not match directory path
    const mismatchedSlash = skill({
      name: "user/legacy",
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/custom/pretty",
      skill_file: "/tmp/.hermes/skills/custom/pretty/SKILL.md",
    });
    expect(isSkillDeletable(mismatchedSlash)).toBe(false);
    expect(skillDeleteBlockReason(mismatchedSlash)).toContain("路径不一致");

    // Nested suffix mismatch must also be rejected
    const nestedMismatch = skill({
      name: "a/one",
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/nested/a/one",
    });
    expect(isSkillDeletable(nestedMismatch)).toBe(false);

    // Same-tier duplicate whose relative path matches `a/one` stays deletable (POSIX + Windows)
    expect(
      isSkillDeletable(
        skill({
          name: "a/one",
          provenance: "agent",
          source_path: "/tmp/.hermes/skills/a/one",
        }),
      ),
    ).toBe(true);
    expect(
      isSkillDeletable(
        skill({
          name: "a/one",
          provenance: "agent",
          source_path: "C:\\Users\\enzo\\.hermes\\skills\\a\\one",
        }),
      ),
    ).toBe(true);
  });

  it("blocks Python str.strip()-only boundary whitespace (U+0085, U+001C..U+001F, U+FEFF) while preserving internal spaces (R3 P0-1)", () => {
    for (const badName of [
      "edge\u0085",
      "\u0085edge",
      "edge\u001c",
      "edge\u001d",
      "edge\u001e",
      "edge\u001f",
      "\u001cedge",
      "\ufeffedge",
      "edge\ufeff",
    ]) {
      const target = skill({
        name: badName,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/boundary/first",
      });
      expect(isSkillDeletable(target)).toBe(false);
      expect(skillDeleteBlockReason(target)).toContain("首尾空格");
    }

    // Internal space remains deletable
    expect(
      isSkillDeletable(
        skill({
          name: "My Display",
          provenance: "agent",
          source_path: "/tmp/.hermes/skills/custom/dir-x",
        }),
      ),
    ).toBe(true);
  });

  it("gates in-page editing to user/hub/external skills while keeping locked user skills manually editable", () => {
    expect(isSkillEditable(skill({ provenance: "agent" }))).toBe(true);
    expect(isSkillEditable(skill({ provenance: "hub" }))).toBe(true);
    expect(isSkillEditable(skill({ provenance: "external" }))).toBe(true);
    // Anti-agent-overwrite lock still allows manual user edits!
    expect(isSkillEditable(skill({ provenance: "agent", locked: true }))).toBe(true);
    expect(isSkillEditable(skill({ provenance: "agent", pinned: true }))).toBe(true);
    expect(isSkillEditable(skill({ origin: "user" }))).toBe(true);

    // Built-in & required core skills stay read-only in-page
    expect(isSkillEditable(skill({ provenance: "bundled" }))).toBe(false);
    expect(skillEditBlockReason(skill({ provenance: "bundled" }))).toContain("只读");
    expect(isSkillEditable(skill({ origin: "builtin" }))).toBe(false);
    expect(isSkillEditable(skill({ provenance: "agent", required: true }))).toBe(false);
    expect(isSkillEditable(skill({ name: "hermes-agent", provenance: "agent" }))).toBe(false);
  });

  it("allows lock toggle for skills matching Core PUT /api/skills/lock semantics", () => {
    expect(isSkillLockable(skill({ provenance: "agent" }))).toBe(true);
    expect(isSkillLockable(skill({ provenance: "hub" }))).toBe(true);
    expect(isSkillLockable(skill({ provenance: "external" }))).toBe(true);
    expect(isSkillLockable(skill({ provenance: "bundled" }))).toBe(true);
    expect(isSkillLockable(skill({ name: "   " }))).toBe(false);
  });

  it("detects path mismatch between list entry, GET /api/skills/content path, and captured path (R1 P0)", () => {
    const localSkill = skill({
      name: "review-alpha",
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/dir-a",
      skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });

    // Exact match (both POSIX and Windows separator variants)
    expect(
      detectSkillPathConflict(localSkill, "/home/u/.hermes/skills/dir-a/SKILL.md"),
    ).toBeNull();
    expect(
      detectSkillPathConflict(
        skill({
          name: "review-alpha",
          source_path: "C:\\Users\\u\\.hermes\\skills\\dir-a",
        }),
        "c:/Users/u/.hermes/skills/dir-a/SKILL.md",
      ),
    ).toBeNull();

    // Mounted external dir shadows local dir -> MUST detect conflict!
    const conflict = detectSkillPathConflict(
      localSkill,
      "/mnt/external/review-alpha/SKILL.md",
    );
    expect(conflict).toContain("路径不一致");

    // Captured path changed between open and save (TOCTOU) -> MUST detect conflict!
    const toctou = detectSkillPathConflict(
      localSkill,
      "/mnt/external/review-alpha/SKILL.md",
      "/home/u/.hermes/skills/dir-a/SKILL.md",
    );
    expect(toctou).toContain("路径不一致");
  });
});
