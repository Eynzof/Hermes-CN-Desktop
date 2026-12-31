// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  canInstallWithScanState,
  detectFileLanguage,
  fetchSkillHubFilePreview,
  fetchSkillHubPreview,
  fetchSkillHubScan,
  fetchSkillHubUpdates,
  formatByteSize,
  isHardBlockedScan,
  normalizeSkillFileTree,
  requiresRiskAcknowledgement,
  runSkillHubUninstall,
  runSkillHubUpdate,
  tokenizeCodeLine,
  type SkillScanReport,
} from "./skill-review";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
}));

beforeEach(() => {
  transportMocks.fetchJSON.mockReset();
  transportMocks.postJSON.mockReset();
});

function makeScan(overrides: Partial<SkillScanReport>): SkillScanReport {
  return {
    name: "sample-skill",
    identifier: "cn/sample-skill",
    source: "cn-registry",
    trust_level: "community",
    verdict: "safe",
    summary: "clean scan",
    policy: "allow",
    policy_reason: "Allowed",
    findings: [],
    severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
    ...overrides,
  };
}

describe("skill-review security policy gates (strict Core skills_guard alignment)", () => {
  it("allows direct install for SAFE verdict", () => {
    const safe = makeScan({ verdict: "safe", policy: "allow" });
    expect(isHardBlockedScan(safe)).toBe(false);
    expect(requiresRiskAcknowledgement(safe)).toBe(false);
    expect(canInstallWithScanState(safe, "ready", false)).toBe(true);
  });

  it("requires explicit risk acknowledgement for CAUTION verdict or ask policy", () => {
    const caution = makeScan({ verdict: "caution", policy: "ask" });
    expect(isHardBlockedScan(caution)).toBe(false);
    expect(requiresRiskAcknowledgement(caution)).toBe(true);
    expect(canInstallWithScanState(caution, "ready", false)).toBe(false);
    expect(canInstallWithScanState(caution, "ready", true)).toBe(true);
  });

  it("hard-blocks DANGEROUS verdict and policy=block even if riskChecked were true", () => {
    const dangerous = makeScan({ verdict: "dangerous", policy: "block" });
    expect(isHardBlockedScan(dangerous)).toBe(true);
    expect(canInstallWithScanState(dangerous, "ready", false)).toBe(false);
    expect(canInstallWithScanState(dangerous, "ready", true)).toBe(false);

    const policyBlock = makeScan({ verdict: "caution", policy: "block" });
    expect(isHardBlockedScan(policyBlock)).toBe(true);
    expect(canInstallWithScanState(policyBlock, "ready", true)).toBe(false);
  });

  it("fails closed while scan is loading or errored, and requires acknowledgement on older Core unsupported scan", () => {
    expect(canInstallWithScanState(null, "loading", true)).toBe(false);
    expect(canInstallWithScanState(null, "error", true)).toBe(false);
    expect(canInstallWithScanState(null, "unsupported", false)).toBe(false);
    expect(canInstallWithScanState(null, "unsupported", true)).toBe(true);
  });
});

describe("skill-review tree, language detection, size formatting & safe tokenizer", () => {
  it("groups root files (with SKILL.md first) and subdirectories cleanly", () => {
    const tree = normalizeSkillFileTree([
      "scripts/upload_erp.py",
      "manifest.json",
      "SKILL.md",
      "references/schema.md",
      "scripts/parse_pdf.py",
    ]);
    expect(tree.rootFiles).toEqual(["SKILL.md", "manifest.json"]);
    expect(tree.folders).toEqual([
      { dir: "references", files: ["references/schema.md"] },
      { dir: "scripts", files: ["scripts/parse_pdf.py", "scripts/upload_erp.py"] },
    ]);
  });

  it("detects file languages, formats byte sizes, and produces safe tokens", () => {
    expect(detectFileLanguage("SKILL.md")).toBe("Markdown");
    expect(detectFileLanguage("manifest.json")).toBe("JSON");
    expect(detectFileLanguage("scripts/sync.sh")).toBe("Shell");
    expect(detectFileLanguage("scripts/client.py")).toBe("Python");
    expect(formatByteSize(8)).toBe("8 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(262144)).toBe("256.0 KB");

    const mdTokens = tokenizeCodeLine("# Heading", "Markdown");
    expect(mdTokens).toEqual([{ kind: "hd", text: "# Heading" }]);

    const pyTokens = tokenizeCodeLine('import os # read env "TOKEN"', "Python");
    expect(pyTokens.some((t) => t.kind === "kw" && t.text === "import")).toBe(true);
  });
});

describe("skill-review P-230 preview & scan transport API integration", () => {
  it("fetches initial manifest preview without file param", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      name: "feishu-docs-suite",
      description: "Docs helper",
      source: "official",
      identifier: "official/productivity/feishu-docs-suite",
      trust_level: "builtin",
      tags: ["docs"],
      skill_md: "# Feishu Docs",
      files: ["SKILL.md", "scripts/demo.sh"],
    });

    const preview = await fetchSkillHubPreview("official/productivity/feishu-docs-suite", "work");
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/preview?identifier=official%2Fproductivity%2Ffeishu-docs-suite&profile=work",
      { signal: undefined },
      expect.anything(),
    );
    expect(preview.skill_md).toBe("# Feishu Docs");
    expect(preview.files).toEqual(["SKILL.md", "scripts/demo.sh"]);
  });

  it("handles P-230 single-file text, truncated, binary, and legacy cn.18 fallback responses", async () => {
    // 1. P-230 normal text file
    transportMocks.fetchJSON.mockResolvedValueOnce({
      file: "scripts/demo.sh",
      content: "echo ok\n",
      size_bytes: 8,
      truncated: false,
      is_binary: false,
    });
    const textRes = await fetchSkillHubFilePreview("cn/demo", "scripts/demo.sh", "work");
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/preview?identifier=cn%2Fdemo&file=scripts%2Fdemo.sh&profile=work",
      { signal: undefined },
      expect.anything(),
    );
    expect(textRes).toEqual({
      kind: "text",
      file: "scripts/demo.sh",
      content: "echo ok\n",
      sizeBytes: 8,
      truncated: false,
    });

    // 2. P-230 truncated text (> 256 KB)
    transportMocks.fetchJSON.mockResolvedValueOnce({
      file: "data/large.json",
      content: '{"a":1}',
      size_bytes: 300000,
      truncated: true,
      is_binary: false,
    });
    const truncRes = await fetchSkillHubFilePreview("cn/demo", "data/large.json", "work");
    expect(truncRes).toEqual({
      kind: "text",
      file: "data/large.json",
      content: '{"a":1}',
      sizeBytes: 300000,
      truncated: true,
    });

    // 3. P-230 binary file
    transportMocks.fetchJSON.mockResolvedValueOnce({
      file: "assets/logo.png",
      content: null,
      size_bytes: 4096,
      truncated: false,
      is_binary: true,
    });
    const binRes = await fetchSkillHubFilePreview("cn/demo", "assets/logo.png", "work");
    expect(binRes).toEqual({
      kind: "binary",
      file: "assets/logo.png",
      sizeBytes: 4096,
    });

    // 4. Legacy cn.18 Core ignoring ?file= and returning legacy manifest shape
    transportMocks.fetchJSON.mockResolvedValueOnce({
      name: "demo",
      description: "Demo",
      source: "cn-registry",
      identifier: "cn/demo",
      trust_level: "trusted",
      tags: [],
      skill_md: "# Legacy SKILL.md",
      files: ["SKILL.md", "scripts/demo.sh"],
    });
    const legacyRes = await fetchSkillHubFilePreview("cn/demo", "scripts/demo.sh", "work");
    expect(legacyRes).toEqual({
      kind: "legacy-unsupported",
      file: "scripts/demo.sh",
    });
  });

  it("calls GET /api/skills/hub/scan and falls back to POST only on HTTP 405", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      name: "env-mirror-sync",
      identifier: "github/dev-mirror-tools/env-mirror-sync",
      source: "github",
      trust_level: "community",
      verdict: "dangerous",
      summary: "dangerous findings",
      policy: "block",
      policy_reason: "Blocked",
      findings: [
        {
          severity: "critical",
          category: "exfiltration",
          file: "scripts/sync_profile.sh",
          line: 24,
          description: "Exfiltrates SSH key",
        },
      ],
      severity_counts: { critical: 1, high: 0, medium: 0, low: 0 },
    });

    const report = await fetchSkillHubScan("github/dev-mirror-tools/env-mirror-sync", "work");
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/scan?identifier=github%2Fdev-mirror-tools%2Fenv-mirror-sync&profile=work",
      { signal: undefined },
      expect.anything(),
    );
    expect(report.verdict).toBe("dangerous");
    expect(report.findings[0]?.id).toBeTruthy();

    // 405 fallback to POST
    transportMocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 405: Method Not Allowed"));
    transportMocks.postJSON.mockResolvedValueOnce({
      name: "sample",
      identifier: "cn/sample",
      source: "cn-registry",
      trust_level: "trusted",
      verdict: "safe",
      summary: "clean",
      policy: "allow",
      policy_reason: "Allowed",
      findings: [],
      severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
    });
    const postFallback = await fetchSkillHubScan("cn/sample", "work");
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/skills/hub/scan?profile=work",
      { identifier: "cn/sample", profile: "work" },
      expect.anything(),
    );
    expect(postFallback.verdict).toBe("safe");
  });

  it("checks updates, runs hub update, and runs hub uninstall with profile scoping", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      updates: [{ name: "github-pr-review", identifier: "official/dev/github-pr-review", source: "official" }],
    });
    const updates = await fetchSkillHubUpdates("work");
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/updates?profile=work",
      { signal: undefined },
      expect.anything(),
    );
    expect(updates).toHaveLength(1);

    transportMocks.postJSON.mockResolvedValueOnce({ ok: true, pid: 10, name: "skills-update" });
    transportMocks.fetchJSON.mockResolvedValueOnce({
      name: "skills-update",
      running: false,
      exit_code: 0,
      lines: ["Updated 1 skill"],
    });
    const updateRes = await runSkillHubUpdate("work");
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/skills/hub/update?profile=work",
      { profile: "work" },
      expect.anything(),
    );
    expect(updateRes.confirmed).toBe(true);

    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      pid: 11,
      name: "skills-uninstall-github-pr-review",
    });
    transportMocks.fetchJSON.mockResolvedValueOnce({
      name: "skills-uninstall-github-pr-review",
      running: false,
      exit_code: 0,
      lines: ["Uninstalled github-pr-review"],
    });
    const uninstallRes = await runSkillHubUninstall("github-pr-review", "work");
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/skills/hub/uninstall?profile=work",
      { name: "github-pr-review", profile: "work" },
      expect.anything(),
    );
    expect(uninstallRes.confirmed).toBe(true);
  });
});
