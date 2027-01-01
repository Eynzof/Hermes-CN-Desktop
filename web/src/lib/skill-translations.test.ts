import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  categoryTranslations,
  resolveSkillCategory,
  skillTranslations,
  translateCategory,
  translateSkill,
} from "./skill-translations";

interface ManifestSkillEntry {
  name: string;
  category: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const manifestPath = resolve(here, "../../../curated-skills/manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  skills: ManifestSkillEntry[];
};

describe("curated skill translations", () => {
  it("provides Chinese displayName, description, and exact manifest category fallback for all curated skills", () => {
    expect(manifest.skills.length).toBe(26);

    for (const skill of manifest.skills) {
      expect(skillTranslations[skill.name], `missing translation for ${skill.name}`).toBeDefined();
      const translated = translateSkill(skill.name, "fallback");
      expect(translated.displayName).not.toBe(skill.name);
      expect(/[\u4e00-\u9fff]/.test(translated.displayName)).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(translated.description)).toBe(true);

      // When Core omits category (null or "other"), fallback must match manifest.json category verbatim
      expect(resolveSkillCategory(skill.name, null)).toBe(skill.category);
      expect(resolveSkillCategory(skill.name, "other")).toBe(skill.category);

      // When Core supplies an explicit category (e.g. isolated "curated" or semantic category), preserve it
      expect(resolveSkillCategory(skill.name, "curated")).toBe("curated");
      expect(resolveSkillCategory(skill.name, skill.category)).toBe(skill.category);

      expect(
        categoryTranslations[skill.category],
        `missing category translation for ${skill.category}`,
      ).toBeDefined();
      expect(translateCategory(skill.category)).toBe(categoryTranslations[skill.category]);
    }
  });

  it("translates curated, databases, and general categories", () => {
    expect(translateCategory("curated")).toBe("精选技能");
    expect(translateCategory("databases")).toBe("数据库");
    expect(translateCategory("general")).toBe("通用");
  });

  it("provides Chinese display names and descriptions for all 15 built-in coding agent delegation skills", () => {
    const codingAgentSkills = [
      "dsh",
      "codex",
      "antigravity-cli",
      "claude-code",
      "gemini-cli",
      "opencode",
      "pi",
      "zcode",
      "qwen-code",
      "kimi-code",
      "qoder",
      "codebuddy",
      "traecli",
      "mcode",
      "cursor-agent",
    ];
    for (const name of codingAgentSkills) {
      const tr = translateSkill(name, "fallback");
      expect(tr.displayName, `missing translation for ${name}`).not.toBe(name);
      expect(/[\u4e00-\u9fff]/.test(tr.displayName), `${name} displayName`).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(tr.description), `${name} description`).toBe(true);
    }
  });

  it("covers swarm-it and all 106 Core v1.0-stable optional skills with Chinese copy", () => {
    const expectedSkills = [
      "swarm-it",
      "agent-merge-conflict-arbiter",
      "blackbox",
      "dynamic-workflow",
      "grok",
      "openhands",
      "evm",
      "hyperliquid",
      "solana",
      "one-three-one-rule",
      "ai-presenter-video",
      "anatomy",
      "archify",
      "auteur",
      "baoyu-article-illustrator",
      "brag-slim",
      "brag",
      "concept-diagrams",
      "creative-ideation",
      "draw-your-font",
      "dream-loop",
      "hyperframes",
      "impeccable",
      "ip-as-logo",
      "kanban-video-orchestrator",
      "meme-generation",
      "mono-color",
      "simple-english",
      "social-media-content-calendar",
      "system-atlas",
      "tldraw-offline",
      "unreal-mcp",
      "jupyter-notebook",
      "actual-setup",
      "docker-management",
      "hermes-s6-container-supervision",
      "inference-sh-cli",
      "pinggy-tunnel",
      "setup-wizard-generator",
      "watchers",
      "adversarial-ux-test",
      "agentmail",
      "3-statement-model",
      "comps-analysis",
      "dcf-model",
      "excel-author",
      "lbo-model",
      "merger-model",
      "pptx-author",
      "stocks",
      "fitness-nutrition",
      "neuroskill-bci",
      "fastmcp",
      "mcp-oauth-remote-gateway",
      "accelerate",
      "chroma",
      "faiss",
      "flash-attention",
      "lambda-labs",
      "modal",
      "nemo-curator",
      "peft",
      "pytorch-lightning",
      "saelens",
      "simpo",
      "slime",
      "tensorrt-llm",
      "torchtitan",
      "stripe-link-cli",
      "stripe-projects",
      "box",
      "canvas",
      "decision-questionnaire",
      "here-now",
      "live-dashboard",
      "memento-flashcards",
      "property-listings",
      "shop",
      "siyuan",
      "telephony",
      "bioinformatics",
      "darwinian-evolver",
      "domain-intel",
      "drug-discovery",
      "gitnexus-explorer",
      "osint-investigation",
      "parallel-cli",
      "qmd",
      "rss-feeds",
      "scrapling",
      "1password",
      "oss-forensics",
      "sherlock",
      "unbroker",
      "web-pentest",
      "reddit-reading",
      "ast-grep",
      "code-wiki",
      "grill-me",
      "inspecting-hermes-desktop-dom",
      "pr-lens",
      "rest-graphql-debug",
      "cloudflare-temporary-deploy",
      "har-derived-api-client",
      "page-agent",
      "publish-site",
      "scrollcraft",
    ];
    expect(expectedSkills).toHaveLength(107);
    const banned = ["词元", "受管内核", "首版", "执行进程", "分诊", "ui_store", "子代理", "子会话"];
    for (const name of expectedSkills) {
      const tr = translateSkill(name, "fallback");
      expect(tr.displayName, `missing ${name}`).not.toBe(name);
      expect(/[\u4e00-\u9fff]/.test(tr.displayName), `${name} displayName`).toBe(true);
      expect(/[\u4e00-\u9fff]/.test(tr.description), `${name} description`).toBe(true);
      for (const term of banned) {
        expect(`${tr.displayName} ${tr.description}`).not.toContain(term);
      }
    }
  });
});
