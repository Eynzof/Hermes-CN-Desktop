// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { ASSISTANT_AVATAR_KEY, ASSISTANT_DISPLAY_NAME_KEY } from "@/stores/ui";
import type { RosterProfile } from "@/lib/bots/roster";
import {
  DEFAULT_PROFILE_LABEL,
  PROFILE_SLUG_RE,
  __resetProfileCustomLabelsForTests,
  formatProfileDisplay,
  readProfileCustomLabels,
  removeProfileCustomLabel,
  renameProfileCustomLabel,
  resolveProfileDisplay,
  setProfileCustomLabel,
  slugifyProfileName,
} from "./profile-display";

describe("profile-display localization", () => {
  afterEach(() => {
    __resetUiStoreForTests();
    __resetProfileCustomLabelsForTests();
  });

  it("maps default profile to 默认档案 with default as secondary slug", () => {
    const info = resolveProfileDisplay("default");
    expect(info.slug).toBe("default");
    expect(info.label).toBe(DEFAULT_PROFILE_LABEL);
    expect(info.secondarySlug).toBe("default");
    expect(info.source).toBe("default");
    expect(formatProfileDisplay("default")).toBe("默认档案 (default)");
  });

  it("resolves linked bots/agents by profile or name and attaches avatar metadata", () => {
    const bots = [
      { profile: "archivist", title: "档案官", hasAvatar: false, blob: "blob-03" },
      { name: "cfo", label: "财务官", hasAvatar: true, blob: "blob-05" },
      { name: "chief", label: "幕僚长", hasAvatar: false },
      { name: "memo", title: "备忘官" },
      { name: "researcher", displayName: "调研专家" },
    ];

    const archivist = resolveProfileDisplay("archivist", { bots });
    expect(archivist.label).toBe("档案官");
    expect(archivist.secondarySlug).toBe("archivist");
    expect(archivist.source).toBe("agent");
    expect(archivist.avatarAgent).toEqual({
      name: "archivist",
      label: "档案官",
      hasAvatar: false,
      blob: "blob-03",
    });

    expect(resolveProfileDisplay("cfo", { bots }).label).toBe("财务官");
    expect(resolveProfileDisplay("chief", { bots }).label).toBe("幕僚长");
    expect(resolveProfileDisplay("memo", { bots }).label).toBe("备忘官");
    expect(resolveProfileDisplay("researcher", { bots }).label).toBe("调研专家");
    expect(formatProfileDisplay("cfo", { bots })).toBe("财务官 (cfo)");
  });

  it("prefers custom user labels over bot titles and default, and persists across store resets", () => {
    setProfileCustomLabel("cfo", "我的财务总管");
    setProfileCustomLabel("default", "主力工作台");
    expect(readProfileCustomLabels()).toEqual({
      cfo: "我的财务总管",
      default: "主力工作台",
    });

    const info = resolveProfileDisplay("cfo", {
      bots: [{ name: "cfo", label: "财务官" }],
    });
    expect(info.label).toBe("我的财务总管");
    expect(info.secondarySlug).toBe("cfo");
    expect(info.source).toBe("custom");
    expect(resolveProfileDisplay("default").label).toBe("主力工作台");

    // Resetting custom label back to 默认档案 cleans the override cleanly.
    setProfileCustomLabel("default", "默认档案");
    expect(readProfileCustomLabels().default).toBeUndefined();
    expect(resolveProfileDisplay("default").source).toBe("default");

    renameProfileCustomLabel("cfo", "finance-v2");
    expect(readProfileCustomLabels()["finance-v2"]).toBe("我的财务总管");
    expect(readProfileCustomLabels().cfo).toBeUndefined();

    removeProfileCustomLabel("finance-v2");
    expect(readProfileCustomLabels()["finance-v2"]).toBeUndefined();
  });

  it("falls back cleanly to raw slug when no bot or custom label exists", () => {
    const info = resolveProfileDisplay("work");
    expect(info).toEqual({
      slug: "work",
      label: "work",
      secondarySlug: null,
      source: "slug",
      avatarAgent: undefined,
    });
    expect(formatProfileDisplay("work")).toBe("work");
  });

  it("converts Chinese names to safe ASCII Core slugs and deduplicates collisions", () => {
    const workAssistant = slugifyProfileName("我的工作助手");
    expect(workAssistant).toBe("work-assistant");
    expect(PROFILE_SLUG_RE.test(workAssistant)).toBe(true);

    const codeReview = slugifyProfileName("代码审查专员");
    expect(codeReview).toBe("code-review-specialist");
    expect(PROFILE_SLUG_RE.test(codeReview)).toBe(true);

    const deduped = slugifyProfileName("我的工作助手", [
      "work-assistant",
      "work-assistant-2",
    ]);
    expect(deduped).toBe("work-assistant-3");
    expect(PROFILE_SLUG_RE.test(deduped)).toBe(true);

    // Arbitrary Chinese without dictionary matches still produces a valid deterministic slug.
    const rare1 = slugifyProfileName("星河漫游计划");
    const rare2 = slugifyProfileName("星河漫游计划");
    expect(rare1).toBe(rare2);
    expect(rare1.startsWith("profile-")).toBe(true);
    expect(PROFILE_SLUG_RE.test(rare1)).toBe(true);

    // Never outputs reserved "default" for Chinese input like "默认".
    const defLike = slugifyProfileName("默认");
    expect(defLike).not.toBe("default");
    expect(PROFILE_SLUG_RE.test(defLike)).toBe(true);

    // Preserves valid ASCII slugs directly.
    expect(slugifyProfileName("sandbox-01")).toBe("sandbox-01");
  });

  it("resolves default profile with custom assistant name/avatar priority and keeps fallback when unset", () => {
    const customAvatar = "data:image/png;base64,iVBORw0KGgo=";

    // Unset or default "Hermes" stays 默认档案 with no avatarAgent fallback icon.
    const unset = resolveProfileDisplay("default", {
      assistantDisplayName: "Hermes",
      assistantAvatarDataUrl: "",
    });
    expect(unset.label).toBe("默认档案");
    expect(unset.secondarySlug).toBe("default");
    expect(unset.source).toBe("default");
    expect(unset.avatarAgent).toBeUndefined();

    // Custom assistant name & avatar Data URL apply to default (and never leak to non-default).
    const claudia = resolveProfileDisplay("default", {
      assistantDisplayName: "Claudia",
      assistantAvatarDataUrl: customAvatar,
    });
    expect(claudia.label).toBe("Claudia");
    expect(claudia.secondarySlug).toBe("default");
    expect(claudia.source).toBe("assistant");
    expect(claudia.avatarAgent).toEqual({
      name: "default",
      label: "Claudia",
      hasAvatar: true,
      avatarDataUrl: customAvatar,
    });
    expect(formatProfileDisplay("default", { assistantDisplayName: "Claudia" })).toBe("Claudia (default)");

    const work = resolveProfileDisplay("work", {
      assistantDisplayName: "Claudia",
      assistantAvatarDataUrl: customAvatar,
    });
    expect(work.label).toBe("work");
    expect(work.avatarAgent).toBeUndefined();

    // Bound agent display name and avatar/blob beat assistantDisplayName & assistantAvatarDataUrl.
    const withAgent = resolveProfileDisplay("default", {
      bots: [{ name: "default", title: "总控助理", hasAvatar: false, blob: "blob-07" }],
      assistantDisplayName: "Claudia",
      assistantAvatarDataUrl: customAvatar,
    });
    expect(withAgent.label).toBe("总控助理");
    expect(withAgent.source).toBe("agent");
    expect(withAgent.avatarAgent).toEqual({
      name: "default",
      label: "总控助理",
      hasAvatar: false,
      blob: "blob-07",
    });

    // Explicit per-profile custom label beats bound agent & assistantDisplayName,
    // while keeping assistantAvatarDataUrl when no bound agent exists.
    const withCustom = resolveProfileDisplay("default", {
      customLabels: { default: "主工作台" },
      assistantDisplayName: "Claudia",
      assistantAvatarDataUrl: customAvatar,
    });
    expect(withCustom.label).toBe("主工作台");
    expect(withCustom.source).toBe("custom");
    expect(withCustom.avatarAgent).toEqual({
      name: "default",
      label: "主工作台",
      hasAvatar: true,
      avatarDataUrl: customAvatar,
    });

    // Reads ui-store values automatically when options omit assistant fields, and keeps
    // explicit "默认档案" override instead of reverting to Claudia.
    writeUiValue(ASSISTANT_DISPLAY_NAME_KEY, "Claudia");
    writeUiValue(ASSISTANT_AVATAR_KEY, customAvatar);
    const fromStore = resolveProfileDisplay("default");
    expect(fromStore.label).toBe("Claudia");
    expect(fromStore.avatarAgent?.avatarDataUrl).toBe(customAvatar);

    setProfileCustomLabel("default", "默认档案");
    expect(readProfileCustomLabels().default).toBe("默认档案");
    expect(resolveProfileDisplay("default").label).toBe("默认档案");
    expect(resolveProfileDisplay("default").source).toBe("custom");
  });

  it("preserves hasAvatar on non-bot RosterProfile rows instead of dropping avatarAgent", () => {
    const nonBotWork: RosterProfile = {
      name: "work",
      isDefault: false,
      displayName: "",
      description: "",
      model: "",
      provider: "",
      hasAvatar: true,
      uiMeta: null,
      revisions: {},
      canonical: null,
    };
    const nonBotDefault: RosterProfile = {
      name: "default",
      isDefault: true,
      displayName: "",
      description: "",
      model: "",
      provider: "",
      hasAvatar: true,
      uiMeta: null,
      revisions: {},
      canonical: null,
    };

    const workInfo = resolveProfileDisplay("work", { bots: [nonBotWork] });
    expect(workInfo.avatarAgent).toEqual({
      name: "work",
      label: "work",
      hasAvatar: true,
      blob: undefined,
    });

    const defaultInfo = resolveProfileDisplay("default", {
      bots: [nonBotDefault],
      assistantDisplayName: "Claudia",
      assistantAvatarDataUrl: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(defaultInfo.label).toBe("Claudia");
    expect(defaultInfo.avatarAgent).toEqual({
      name: "default",
      label: "Claudia",
      hasAvatar: true,
      blob: undefined,
    });
  });

  it("rejects unsafe assistantAvatarDataUrl payloads (svg+xml, https, file, javascript, html, control chars)", () => {
    const unsafePayloads = [
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
      "https://evil.test/avatar.png",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=",
      "data:image/png;base64,QUFB\nQQ==",
    ];

    for (const payload of unsafePayloads) {
      const fromOpt = resolveProfileDisplay("default", {
        assistantDisplayName: "Claudia",
        assistantAvatarDataUrl: payload,
      });
      expect(fromOpt.avatarAgent).toBeUndefined();

      writeUiValue(ASSISTANT_AVATAR_KEY, payload);
      const fromStore = resolveProfileDisplay("default", {
        assistantDisplayName: "Claudia",
      });
      expect(fromStore.avatarAgent).toBeUndefined();
    }
  });

  it("ignores default 'Hermes' displayName on a default bot when label is also 'Hermes'", () => {
    const defaultBot = {
      name: "default",
      label: "Hermes",
      displayName: "Hermes",
      hasAvatar: false,
    };

    const withCustomAssistant = resolveProfileDisplay("default", {
      bots: [defaultBot],
      assistantDisplayName: "Claudia",
    });
    expect(withCustomAssistant.label).toBe("Claudia");
    expect(withCustomAssistant.source).toBe("assistant");

    const withoutCustomAssistant = resolveProfileDisplay("default", {
      bots: [defaultBot],
      assistantDisplayName: "Hermes",
    });
    expect(withoutCustomAssistant.label).toBe("默认档案");
    expect(withoutCustomAssistant.source).toBe("default");
  });
});
