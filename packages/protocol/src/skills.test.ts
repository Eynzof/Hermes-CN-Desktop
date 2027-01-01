import { describe, expect, it } from "vitest";
import {
  OfficialSkillInstallResponse,
  OfficialSkillsCatalogResponse,
  SkillContentResponse,
  SkillContentUpdateRequest,
  SkillDeleteResponse,
  SkillHubInstallResponse,
  SkillInfo,
  SkillLockRequest,
  SkillLockResponse,
  SkillSyncResponse,
  SkillWriteResponse,
  SkillsHubSearchResponse,
  SkillsHubSourcesResponse,
  SkillsResponse,
  SkillsWithMetaResponse,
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

  it("parses PUT /api/skills/lock and PUT /api/skills/content contracts (Core cn.16)", () => {
    expect(
      SkillLockRequest.parse({
        name: "my-agent",
        locked: true,
        profile: "work",
      }),
    ).toEqual({
      name: "my-agent",
      locked: true,
      profile: "work",
    });

    expect(
      SkillLockResponse.parse({
        ok: true,
        name: "my-agent",
        locked: true,
      }),
    ).toEqual({
      ok: true,
      name: "my-agent",
      locked: true,
    });

    expect(
      SkillContentUpdateRequest.parse({
        name: "my-agent",
        content: "---\nname: my-agent\ndescription: Updated.\n---\n# Body\n",
      }),
    ).toMatchObject({
      name: "my-agent",
    });

    expect(
      SkillContentResponse.parse({
        name: "my-agent",
        content: "---\nname: my-agent\ndescription: Demo.\n---\n# Demo\n",
        path: "/Users/test/.hermes/skills/my-agent/SKILL.md",
      }),
    ).toMatchObject({
      name: "my-agent",
      path: "/Users/test/.hermes/skills/my-agent/SKILL.md",
    });

    const writeResult = SkillWriteResponse.parse({
      success: true,
      message: "Skill 'my-agent' updated (full rewrite).",
      path: "/Users/test/.hermes/skills/my-agent",
      _change: { description: "Updated." },
      system_prompt_preview: 'System prompt will show: "Updated."',
    });
    expect(writeResult.success).toBe(true);
    expect(writeResult.system_prompt_preview).toContain("Updated.");
  });

  it("parses D6 cn-registry hub sources, localized search results, and hub install responses", () => {
    const sources = SkillsHubSourcesResponse.parse({
      sources: [
        {
          id: "cn-registry",
          label: "中文社区技能库",
          available: true,
          searchable: true,
          count: 12,
          stale_expired: false,
          revoked: [
            {
              identifier: "cn/bad-skill",
              name: "bad-skill",
              action: "disable",
              reason_zh: "存在安全风险，已撤回",
              issued_at: "2026-12-31T00:00:00Z",
            },
          ],
        },
      ],
      index_available: false,
      featured: [],
      installed: { "cn/daily-digest": { name: "daily-digest" } },
    });
    expect(sources.sources[0]).toMatchObject({
      id: "cn-registry",
      available: true,
      count: 12,
      stale_expired: false,
    });
    expect(sources.sources[0]?.revoked[0]?.reason_zh).toBe("存在安全风险，已撤回");

    const search = SkillsHubSearchResponse.parse({
      results: [
        {
          name: "daily-digest",
          description: "Daily news digest",
          source: "cn-registry",
          identifier: "cn/daily-digest",
          trust_level: "trusted",
          tags: ["news", "cn"],
          title_zh: "每日资讯速览",
          summary_zh: "自动汇总关注领域的中文日报",
          category: "productivity",
          bundled: false,
          version: "1.2.0",
          license: "MIT",
          stale_expired: false,
        },
      ],
      source_counts: { "cn-registry": 1 },
      timed_out: [],
      installed: {},
    });
    expect(search.results[0]).toMatchObject({
      title_zh: "每日资讯速览",
      summary_zh: "自动汇总关注领域的中文日报",
      version: "1.2.0",
      license: "MIT",
      bundled: false,
      stale_expired: false,
    });

    const installRes = SkillHubInstallResponse.parse({
      ok: true,
      pid: 42100,
      name: "skills-install-cn-daily-digest-1234abcd",
    });
    expect(installRes.ok).toBe(true);
    expect(installRes.name).toBe("skills-install-cn-daily-digest-1234abcd");
  });

  it("parses GET /api/skills?include_meta=true, legacy array, and POST /api/skills/sync contracts", () => {
    const withMeta = SkillsWithMetaResponse.parse({
      skills: [
        {
          name: "hermes-agent",
          description: "Self guide",
          category: "autonomous-ai-agents",
          enabled: true,
          provenance: "bundled",
          opt_out_bundled_skills: true,
        },
      ],
      opt_out_bundled_skills: true,
    });
    expect(Array.isArray(withMeta)).toBe(false);
    if (!Array.isArray(withMeta)) {
      expect(withMeta.opt_out_bundled_skills).toBe(true);
      expect(withMeta.skills).toHaveLength(1);
    }

    const emptyOptOut = SkillsWithMetaResponse.parse({
      skills: [],
      opt_out_bundled_skills: true,
    });
    expect(Array.isArray(emptyOptOut)).toBe(false);
    if (!Array.isArray(emptyOptOut)) {
      expect(emptyOptOut.opt_out_bundled_skills).toBe(true);
      expect(emptyOptOut.skills).toEqual([]);
    }

    const legacyArray = SkillsWithMetaResponse.parse([
      {
        name: "maps",
        description: "Maps",
        category: "productivity",
        enabled: true,
      },
    ]);
    expect(Array.isArray(legacyArray)).toBe(true);

    const syncArrays = SkillSyncResponse.parse({
      ok: true,
      profile: "researcher",
      copied: ["artifacts", "maps"],
      updated: [],
      skipped: 1,
      opt_out_bundled_skills: false,
    });
    expect(syncArrays.copied).toEqual(["artifacts", "maps"]);
    expect(syncArrays.opt_out_bundled_skills).toBe(false);

    const syncCounts = SkillSyncResponse.parse({
      ok: true,
      profile: "researcher",
      copied: 2,
      updated: 1,
      skipped: 0,
      opt_out_bundled_skills: false,
    });
    expect(syncCounts.copied).toBe(2);
    expect(syncCounts.updated).toBe(1);
  });
});
