import { describe, expect, it } from "vitest";
import { truncateMiddle } from "./truncate-middle";

describe("truncateMiddle", () => {
  it("returns empty string for nullish input", () => {
    expect(truncateMiddle(null)).toBe("");
    expect(truncateMiddle(undefined)).toBe("");
    expect(truncateMiddle("")).toBe("");
  });

  it("returns input unchanged when within maxLength", () => {
    expect(truncateMiddle("short", 10)).toBe("short");
    expect(truncateMiddle("exactly10c", 10)).toBe("exactly10c");
  });

  it("preserves both ends with ellipsis in the middle", () => {
    const path = "/Users/claw/Documents/GithubProjects/hermes/hermes-agent-cn-ui-v2/apps/web/src/lib";
    const out = truncateMiddle(path, 30);
    expect(out.length).toBe(30);
    expect(out).toContain("…");
    expect(out.startsWith("/Users/claw/Doc")).toBe(true);
    expect(out.endsWith("/web/src/lib")).toBe(true);
  });

  it("keeps file basename visible at the tail", () => {
    const path = "/very/long/path/that/keeps/going/and/going/somefile.tsx";
    const out = truncateMiddle(path, 30);
    expect(out.endsWith("somefile.tsx")).toBe(true);
  });

  it("falls back to head slice when maxLength is too small for ellipsis", () => {
    expect(truncateMiddle("hello world", 2)).toBe("he");
  });

  it("preserves version suffix and file extension on tight budgets", () => {
    const out = truncateMiddle("design_spec_v12.pdf", 13);
    expect(out).toBe("desig…v12.pdf");
    expect(out.length).toBe(13);
  });

  it("preserves compound extensions and semver versions", () => {
    const tar = truncateMiddle("release_archive_v2.3.1.tar.gz", 20);
    expect(tar.length).toBe(20);
    expect(tar.endsWith("v2.3.1.tar.gz")).toBe(true);

    const dts = truncateMiddle("very_long_contract_types.d.ts", 14);
    expect(dts.length).toBe(14);
    expect(dts.endsWith(".d.ts")).toBe(true);

    const rev = truncateMiddle("architecture_review_r14.log", 14);
    expect(rev.length).toBe(14);
    expect(rev.endsWith("r14.log")).toBe(true);
  });

  it("falls back to preserving just the extension when version + extension is too long", () => {
    const out = truncateMiddle("super_long_name_v123456.pdf", 9);
    expect(out.length).toBe(9);
    expect(out.endsWith(".pdf")).toBe(true);
  });
});
