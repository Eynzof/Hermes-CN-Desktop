import { describe, expect, it } from "vitest";
import {
  OfficialSkillInstallResponse,
  OfficialSkillsCatalogResponse,
  SkillDeleteResponse,
  SkillInfo,
  SkillsResponse,
} from "./skills";

describe("Skills protocol schemas (Core P-215 / #334)", () => {
  it("parses external provenance and locked/pinned flags on SkillInfo", () => {
    const parsed = SkillsResponse.parse([
      {
        name: "mounted-ext",
        description: "Mounted from external_dirs",
        category: "devops",
        enabled: true,
        provenance: "external",
        locked: false,
        pinned: false,
      },
      {
        name: "locked-agent",
        description: "Locked user skill",
        category: "productivity",
        enabled: true,
        provenance: "agent",
        locked: true,
        pinned: true,
        required: false,
      },
    ]);

    expect(parsed[0]?.provenance).toBe("external");
    expect(parsed[1]?.locked).toBe(true);
    expect(parsed[1]?.pinned).toBe(true);
    expect(SkillInfo.parse(parsed[0]).provenance).toBe("external");
  });

  it("parses GET /api/skills/hub/official catalog items with offline_available", () => {
    const parsed = OfficialSkillsCatalogResponse.parse({
      skills: [
        {
          name: "k8s-debug",
          description: "Debug Kubernetes pods",
          source: "official",
          identifier: "official/devops/k8s-debug",
          trust_level: "builtin",
          repo: "NousResearch/hermes-agent",
          tags: ["kubernetes", "ops"],
          category: "devops",
          installed: false,
          offline_available: true,
        },
        {
          name: "remote-stub",
          description: "Online stub",
          source: "official",
          identifier: "official/web/remote-stub",
          trust_level: "trusted",
          repo: "other/repo",
          tags: [],
          category: "web",
          installed: false,
          offline_available: false,
        },
      ],
    });

    expect(parsed.skills).toHaveLength(2);
    expect(parsed.skills[0]).toMatchObject({
      name: "k8s-debug",
      identifier: "official/devops/k8s-debug",
      category: "devops",
      installed: false,
      offline_available: true,
    });
    expect(parsed.skills[1]?.offline_available).toBe(false);
  });

  it("parses POST /api/skills/hub/official/install and DELETE /api/skills responses", () => {
    const installed = OfficialSkillInstallResponse.parse({
      ok: true,
      name: "k8s-debug",
      identifier: "official/devops/k8s-debug",
      install_path: "devops/k8s-debug",
      already_installed: false,
      message: "Installed official skill 'k8s-debug' to devops/k8s-debug.",
    });
    expect(installed.ok).toBe(true);
    expect(installed.install_path).toBe("devops/k8s-debug");
    expect(installed.already_installed).toBe(false);

    const deleted = SkillDeleteResponse.parse({
      ok: true,
      name: "k8s-debug",
      provenance: "hub",
      message: "Uninstalled skill 'k8s-debug'.",
    });
    expect(deleted.ok).toBe(true);
    expect(deleted.provenance).toBe("hub");
  });
});
