import { describe, expect, it } from "vitest";
import { personaMarketItems } from "@/lib/persona-market";
import { hashSoul, type SoulPresetMeta, type SoulVersionMeta } from "@/lib/soul-store";
import {
  PERSONA_OVERWRITE_DIALOG_DESCRIPTION,
  PERSONA_OVERWRITE_DIALOG_TITLE,
  extractPersonaHeading,
  extractPersonaSummary,
  resolveActivePersona,
  resolveSoulStatusBadge,
  sanitizeSoulCopy,
  shouldConfirmPersonaOverwrite,
} from "./soul-persona-identity";

describe("soul-persona-identity", () => {
  it("resolves overwrite confirmation and clean consumer copy", () => {
    expect(shouldConfirmPersonaOverwrite("已有内容", false)).toBe(true);
    expect(shouldConfirmPersonaOverwrite("", true)).toBe(true);
    expect(shouldConfirmPersonaOverwrite("   ", false)).toBe(false);
    expect(PERSONA_OVERWRITE_DIALOG_TITLE).toBe("替换为新的人格？");
    expect(PERSONA_OVERWRITE_DIALOG_DESCRIPTION).not.toContain("SOUL.md");
  });

  it("sanitizes raw SOUL.md notices into consumer Chinese copy", () => {
    expect(sanitizeSoulCopy("SOUL.md 在桌面端之外被改过，改动后的内容已记入历史版本。")).toBe(
      "人格内容在外部被更新，已自动载入并记入历史。",
    );
    expect(sanitizeSoulCopy("SOUL.md 在外部被更新，已载入最新内容。之前的内容可以在历史版本里找回。")).toBe(
      "人格内容在外部被更新，已自动载入并记入历史。",
    );
    expect(sanitizeSoulCopy("写入 SOUL.md 失败：permission denied")).toBe("保存失败：permission denied");
  });

  it("recognizes the exact desktop and upstream defaults, including the pre-cn suffix variant", () => {
    const upstream = `You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of the ask — a one-line question gets a one-line answer, and finished work gets a short report of what changed, what's verified, and what's left, never a replay of the process. No filler ("Great question," "I'd be happy to"), no restating the request back, no re-summarizing what you already said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or the stakes demand it, not by default. Always respond in Simplified Chinese unless the user requests another language.`;
    const desktop = upstream.replace("built by Nous Research.", "running inside the Hermes Agent Chinese Community Desktop app.");
    const identity = (content: string) =>
      resolveActivePersona({ content, currentHash: hashSoul(content), presets: [], versions: [], marketItems: [] });

    for (const content of [desktop, upstream, upstream.split(" Always respond")[0]!]) {
      expect(identity(` \r\n${content}\r\n`)).toMatchObject({
        source: "default", title: "默认人格", badgeLabel: null,
      });
    }
    for (const content of [desktop.replace("direct", "brief"), upstream.replace("Be direct", "Be  direct"), upstream + "！"]) {
      expect(identity(content)).toMatchObject({ source: "custom", title: "自定义人格" });
    }
  });

  it("extracts headings cleanly while skipping frontmatter, HTML comments, and edge emojis", () => {
    const content = [
      "---",
      "name: demo",
      "---",
      "<!-- comment -->",
      "",
      "# 🛡️ 资深代码审阅专家 🚀",
      "专注边界条件和并发安全审查。",
    ].join("\n");
    expect(extractPersonaHeading(content)).toBe("资深代码审阅专家");
    expect(extractPersonaSummary(content)).toBe("专注边界条件和并发安全审查。");
  });

  it("truncates long custom headings cleanly at 24 characters", () => {
    const longHeading = "这是一个非常非常非常非常非常非常非常长的人格标题超过二十四个字符";
    expect(extractPersonaHeading(`# ${longHeading}`)).toHaveLength(25);
    expect(extractPersonaHeading(`# ${longHeading}`)?.endsWith("…")).toBe(true);
  });

  it("prioritizes preset, then market version, then custom heading, then plain text, then empty", () => {
    const marketItem = personaMarketItems.find((item) => item.id === "security-architect")!;
    const content = "# 安全架构师\n威胁建模与纵深防御。";
    const hash = hashSoul(content);

    const preset: SoulPresetMeta = {
      id: "preset-1",
      name: "我的安全预设",
      createdAt: 1,
      updatedAt: 2,
      hash,
      chars: content.length,
      origin: { kind: "market", personaId: marketItem.id, personaName: marketItem.name },
    };
    const version: SoulVersionMeta = {
      id: "ver-1",
      createdAt: 2,
      source: "market",
      note: marketItem.name,
      hash,
      chars: content.length,
    };

    expect(
      resolveActivePersona({
        content,
        currentHash: hash,
        presets: [preset],
        versions: [version],
        marketItems: personaMarketItems,
      }),
    ).toMatchObject({
      source: "preset",
      title: "我的安全预设",
      badgeLabel: "预设",
      category: marketItem.category,
      marketPersonaId: marketItem.id,
      presetId: preset.id,
    });

    expect(
      resolveActivePersona({
        content,
        currentHash: hash,
        presets: [],
        versions: [version],
        marketItems: personaMarketItems,
      }),
    ).toMatchObject({
      source: "market",
      title: marketItem.name,
      badgeLabel: marketItem.categoryLabel,
      category: marketItem.category,
      marketPersonaId: marketItem.id,
    });

    expect(
      resolveActivePersona({
        content,
        currentHash: hash,
        presets: [],
        versions: [],
        marketItems: personaMarketItems,
      }),
    ).toMatchObject({
      source: "custom",
      title: "安全架构师",
      badgeLabel: "自定义",
    });

    expect(
      resolveActivePersona({
        content: "直接、务实、先给结论。",
        currentHash: hashSoul("直接、务实、先给结论。"),
        presets: [],
        versions: [],
        marketItems: personaMarketItems,
      }),
    ).toMatchObject({
      source: "custom",
      title: "自定义人格",
      badgeLabel: "自定义",
    });

    expect(
      resolveActivePersona({
        content: "   ",
        currentHash: null,
        presets: [],
        versions: [],
        marketItems: personaMarketItems,
      }),
    ).toMatchObject({
      source: "empty",
      title: "未设置人格",
      badgeLabel: null,
      chars: 0,
    });
  });

  it("returns null status badge when idle and non-idle badges only when attention is needed", () => {
    const clean = { pendingDraft: null, conflict: null, dirty: false, busy: null };
    expect(resolveSoulStatusBadge(clean, false)).toBeNull();
    expect(resolveSoulStatusBadge({ ...clean, dirty: true }, false)).toEqual({
      tone: "warning",
      label: "未保存",
    });
    expect(resolveSoulStatusBadge({ ...clean, pendingDraft: { content: "x" } }, false)).toEqual({
      tone: "info",
      label: "有草稿",
    });
    expect(resolveSoulStatusBadge({ ...clean, conflict: { exists: true, content: "x" } }, false)).toEqual({
      tone: "warning",
      label: "外部有修改",
    });
    expect(resolveSoulStatusBadge({ ...clean, busy: "save" }, false)).toEqual({
      tone: "info",
      label: "保存中…",
    });
    expect(resolveSoulStatusBadge(clean, true)).toEqual({
      tone: "danger",
      label: "读取失败",
    });
  });
});
