// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  __resetOnboardingStateCacheForTests,
  readOnboardingState,
  setDefaultAgentSeed,
} from "@/lib/onboarding-state";
import { readPinnedSessionIds } from "@/lib/session-ui-state";
import { parseRoster, type RosterProfile } from "./roster";
import {
  CHIEF_OF_STAFF_DEFAULT_BLOB,
  CHIEF_OF_STAFF_DEFAULT_TITLE,
  CHIEF_OF_STAFF_DESCRIPTION,
  CHIEF_OF_STAFF_ICEBREAKERS,
  CHIEF_OF_STAFF_PROFILE,
  CHIEF_OF_STAFF_SOUL_MD,
  CHIEF_OF_STAFF_TEMPLATE,
  detachFollowDefaultModel,
  isSyncableProviderEnvKey,
  provisionDefaultChiefOfStaff,
  syncDefaultModelToFollowingAgents,
} from "./default-chief-of-staff";

beforeEach(() => {
  window.localStorage.clear();
  __resetUiStoreForTests();
  __resetOnboardingStateCacheForTests();
});

function rosterWith(profiles: Array<Record<string, unknown>>): RosterProfile[] {
  return parseRoster({ profiles });
}

describe("provisionDefaultChiefOfStaff", () => {
  it("skips without any writes when onboarding seed is already recorded or in replay mode", async () => {
    const listProfiles = vi.fn();
    const createProfile = vi.fn();

    const replayRes = await provisionDefaultChiefOfStaff({
      source: "onboarding",
      replay: true,
      deps: { listProfiles, createProfile },
    });
    expect(replayRes).toEqual({ status: "skipped_replay" });
    expect(listProfiles).not.toHaveBeenCalled();
    expect(createProfile).not.toHaveBeenCalled();

    setDefaultAgentSeed("created");
    const seededRes = await provisionDefaultChiefOfStaff({
      source: "onboarding",
      deps: { listProfiles, createProfile },
    });
    expect(seededRes).toEqual({ status: "already_seeded", seed: "created" });
    expect(listProfiles).not.toHaveBeenCalled();
    expect(createProfile).not.toHaveBeenCalled();
  });

  it("preserves an existing chief-of-staff profile without overwriting SOUL.md or ui_meta", async () => {
    const createProfile = vi.fn();
    const writeSoul = vi.fn();
    const writeBotMeta = vi.fn();
    const res = await provisionDefaultChiefOfStaff({
      source: "onboarding",
      deps: {
        listProfiles: async () => [{ name: "default" }, { name: "chief-of-staff" }],
        createProfile,
        writeSoul,
        writeBotMeta,
        fetchRoster: async () =>
          rosterWith([
            {
              name: "chief-of-staff",
              ui_meta: { "hermes-bots": { title: "自定义旧幕僚" } },
              canonical_session: { id: "s-old", resolved_id: "s-old", preview: "", last_active: 10 },
            },
          ]),
      },
    });

    expect(res).toEqual({
      status: "existing_preserved",
      profile: "chief-of-staff",
      sessionId: "s-old",
      route: "/tasks/s-old?profile=chief-of-staff",
    });
    expect(createProfile).not.toHaveBeenCalled();
    expect(writeSoul).not.toHaveBeenCalled();
    expect(writeBotMeta).not.toHaveBeenCalled();
    expect(readOnboardingState().defaultAgentSeed).toBe("existing_preserved");
  });

  it("creates profile with soul/mirror_credentials/share_auth, writes BotMeta, pre-creates and pins Bot Chat", async () => {
    const createProfile = vi.fn().mockResolvedValue({ ok: true });
    const writeSoul = vi.fn().mockResolvedValue(undefined);
    const writeBotMeta = vi.fn().mockResolvedValue(undefined);
    const createSession = vi.fn().mockResolvedValue("sess-cos-1");
    const setSessionTitle = vi.fn().mockResolvedValue(undefined);

    const res = await provisionDefaultChiefOfStaff({
      source: "onboarding",
      title: "大总管",
      sessionCreator: { createSession, setSessionTitle },
      deps: {
        listProfiles: async () => [{ name: "default" }],
        createProfile,
        readSoul: async () => ({ exists: true, content: CHIEF_OF_STAFF_SOUL_MD }),
        writeSoul,
        fetchRoster: async () =>
          rosterWith([{ name: "chief-of-staff", ui_meta_revisions: { "hermes-bots": 0 } }]),
        writeBotMeta,
        now: () => 1700000000000,
      },
    });

    expect(createProfile).toHaveBeenCalledWith({
      name: CHIEF_OF_STAFF_PROFILE,
      description: CHIEF_OF_STAFF_DESCRIPTION,
      soul: CHIEF_OF_STAFF_SOUL_MD,
      mirror_credentials: true,
      share_auth: true,
    });
    expect(writeSoul).not.toHaveBeenCalled();
    expect(writeBotMeta).toHaveBeenCalledWith(
      expect.objectContaining({ name: "chief-of-staff" }),
      {
        title: "大总管",
        blob: CHIEF_OF_STAFF_DEFAULT_BLOB,
        hidden: false,
        created: 1700000000000,
        builtinTemplate: CHIEF_OF_STAFF_TEMPLATE,
        followDefaultModel: true,
      },
    );
    expect(createSession).toHaveBeenCalledWith({
      profile: "chief-of-staff",
      title: "Bot Chat",
      hidden: true,
      followProfileConfig: true,
    });
    expect(setSessionTitle).toHaveBeenCalledWith("sess-cos-1", "Bot Chat");
    expect(readPinnedSessionIds().has("sess-cos-1")).toBe(true);
    expect(readOnboardingState().defaultAgentSeed).toBe("created");
    expect(res).toEqual({
      status: "created",
      profile: "chief-of-staff",
      title: "大总管",
      sessionId: "sess-cos-1",
      route: "/tasks/sess-cos-1?profile=chief-of-staff",
      soulFallbackWritten: false,
    });
  });

  it("falls back to PUT /api/profiles/chief-of-staff/soul when older kernel leaves SOUL.md empty", async () => {
    const writeSoul = vi.fn().mockResolvedValue(undefined);
    const res = await provisionDefaultChiefOfStaff({
      source: "manual",
      deps: {
        listProfiles: async () => [{ name: "default" }],
        createProfile: async () => ({ ok: true }),
        readSoul: async () => ({ exists: false, content: "" }),
        writeSoul,
        fetchRoster: async () => rosterWith([{ name: "chief-of-staff" }]),
        writeBotMeta: async () => undefined,
      },
    });

    expect(writeSoul).toHaveBeenCalledWith("chief-of-staff", CHIEF_OF_STAFF_SOUL_MD);
    expect(res.status).toBe("created");
    if (res.status === "created") {
      expect(res.title).toBe(CHIEF_OF_STAFF_DEFAULT_TITLE);
      expect(res.soulFallbackWritten).toBe(true);
    }
  });
});

describe("syncDefaultModelToFollowingAgents & detachFollowDefaultModel", () => {
  it("strictly blocks IM channel env keys while allowing provider API keys", () => {
    expect(isSyncableProviderEnvKey("DEEPSEEK_API_KEY")).toBe(true);
    expect(isSyncableProviderEnvKey("DASHSCOPE_API_KEY")).toBe(true);
    expect(isSyncableProviderEnvKey("OPENAI_API_KEY")).toBe(true);

    expect(isSyncableProviderEnvKey("FEISHU_APP_SECRET")).toBe(false);
    expect(isSyncableProviderEnvKey("FEISHU_APP_ID")).toBe(false);
    expect(isSyncableProviderEnvKey("DINGTALK_CLIENT_SECRET")).toBe(false);
    expect(isSyncableProviderEnvKey("WEIXIN_BOT_TOKEN")).toBe(false);
    expect(isSyncableProviderEnvKey("TELEGRAM_BOT_TOKEN")).toBe(false);
    expect(isSyncableProviderEnvKey("SLACK_APP_TOKEN")).toBe(false);
    expect(isSyncableProviderEnvKey("GATEWAY_ALLOW_ALL_USERS")).toBe(false);
    expect(isSyncableProviderEnvKey("CUSTOM_BOT_TOKEN")).toBe(false);
  });

  it("syncs model and non-IM provider env keys only to agents with followDefaultModel=true and preserves existing providers", async () => {
    const putProfileEnv = vi.fn().mockResolvedValue(undefined);
    const putProfileConfig = vi.fn().mockResolvedValue(undefined);

    const result = await syncDefaultModelToFollowingAgents(
      {
        envUpdates: [
          { key: "DEEPSEEK_API_KEY", value: "sk-live-demo" },
          { key: "FEISHU_APP_SECRET", value: "fs-secret-must-not-sync" },
          { key: "DINGTALK_CLIENT_SECRET", value: "dt-secret-must-not-sync" },
          { key: "WEIXIN_TOKEN", value: "wx-token-must-not-sync" },
        ],
        providerId: "deepseek",
        modelChanged: true,
        config: {
          model: { provider: "deepseek", default: "deepseek-v4-flash", base_url: "https://api.deepseek.com/v1" },
          model_context_length: 131072,
          providers: {
            deepseek: { name: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-v4-flash" },
          },
        },
      },
      {
        fetchRoster: async () =>
          rosterWith([
            { name: "default", is_default: true, ui_meta: { "hermes-bots": { followDefaultModel: true } } },
            { name: "chief-of-staff", ui_meta: { "hermes-bots": { title: "幕僚长", followDefaultModel: true } } },
            { name: "independent", ui_meta: { "hermes-bots": { title: "独立专家", followDefaultModel: false } } },
            { name: "legacy", ui_meta: { "hermes-bots": { title: "旧智能体" } } },
          ]),
        fetchProfileEnv: async () => ({}),
        fetchProfileConfig: async () => ({
          providers: {
            other: { name: "Keep Me", base_url: "https://keep.example/v1" },
          },
        }),
        putProfileEnv,
        putProfileConfig,
      },
    );

    expect(result.syncedProfiles).toEqual(["chief-of-staff"]);
    expect(result.skippedEnvKeys).toEqual(["FEISHU_APP_SECRET", "DINGTALK_CLIENT_SECRET", "WEIXIN_TOKEN"]);
    expect(putProfileEnv).toHaveBeenCalledTimes(1);
    expect(putProfileEnv).toHaveBeenCalledWith("chief-of-staff", {
      key: "DEEPSEEK_API_KEY",
      value: "sk-live-demo",
    });
    expect(putProfileConfig).toHaveBeenCalledTimes(1);
    expect(putProfileConfig).toHaveBeenCalledWith("chief-of-staff", {
      model: { provider: "deepseek", default: "deepseek-v4-flash", base_url: "https://api.deepseek.com/v1" },
      model_context_length: 131072,
      providers: {
        other: { name: "Keep Me", base_url: "https://keep.example/v1" },
        deepseek: { name: "DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-v4-flash" },
      },
    });
  });

  it("detaches followDefaultModel when user manually edits an agent model", async () => {
    const writeBotMeta = vi.fn().mockResolvedValue(undefined);
    const detached = await detachFollowDefaultModel("chief-of-staff", {
      deps: {
        fetchRoster: async () =>
          rosterWith([
            {
              name: "chief-of-staff",
              ui_meta: {
                "hermes-bots": {
                  title: "幕僚长",
                  blob: "blob-20",
                  builtinTemplate: "chief-of-staff",
                  followDefaultModel: true,
                },
              },
              ui_meta_revisions: { "hermes-bots": 2 },
            },
          ]),
        writeBotMeta,
      },
    });

    expect(detached).toBe(true);
    expect(writeBotMeta).toHaveBeenCalledWith(
      expect.objectContaining({ name: "chief-of-staff" }),
      {
        title: "幕僚长",
        blob: "blob-20",
        builtinTemplate: "chief-of-staff",
        followDefaultModel: false,
      },
    );
  });

  it("ships 4 Chinese icebreakers and concise Chinese SOUL.md without hardcoded provider names", () => {
    expect(CHIEF_OF_STAFF_ICEBREAKERS).toHaveLength(4);
    expect(CHIEF_OF_STAFF_SOUL_MD).toContain("# 幕僚长（长期个人助理）");
    expect(CHIEF_OF_STAFF_SOUL_MD).toContain("`memory`");
    expect(CHIEF_OF_STAFF_SOUL_MD).toContain("`publish_artifact`");
    expect(CHIEF_OF_STAFF_SOUL_MD).toContain("不得擅自创建、修改或开启后台定时任务");
  });
});

describe("profile-local credential migration when following the default model", () => {
  const key = "HERMES_CUSTOM_RELAY_API_KEY";
  const roster = async () => rosterWith(["alice", "bob"].map(name => ({
    name, ui_meta: { "hermes-bots": { followDefaultModel: true } },
  })));
  const selected = {
    providerId: "custom:relay", modelChanged: true,
    config: {
      model: { provider: "custom:relay", default: "m", key_env: key, api_key: null },
      custom_providers: [
        { name: "relay", base_url: "https://relay.test", key_env: key },
        { name: "unselected", api_key: "source-only" },
      ],
    },
    envUpdates: [{ key, value: "selected-key" }],
  };
  const fetchProfileEnv = async () => ({ [key]: { is_set: true, custom: true } });

  it("retains each target's own legacy list and never overwrites an unrelated variable", async () => {
    const putProfileConfig = vi.fn();
    const putProfileEnv = vi.fn();
    const result = await syncDefaultModelToFollowingAgents(selected, {
      fetchRoster: roster, fetchProfileEnv, putProfileConfig, putProfileEnv,
      fetchProfileConfig: async name => ({
        custom_providers: [{ name: "local", api_key: name + "-own" }, { name: "shared", key_env: key }],
        providers: { untouched: { api_key: "not-submitted" } },
      }),
    });
    expect(result.syncedProfiles).toEqual(["alice", "bob"]);
    for (const [name, config] of putProfileConfig.mock.calls) {
      expect(config.providers).toBeUndefined();
      expect(config.custom_providers.map((p: { name: string }) => p.name)).toEqual(["local", "shared", "relay"]);
      const [local, shared, relay] = config.custom_providers;
      expect(shared.key_env).toBe(key);
      expect(relay.key_env).not.toBe(key);
      expect(config.model.key_env).toBe(relay.key_env);
      expect(putProfileEnv).toHaveBeenCalledWith(name, { key: relay.key_env, value: "selected-key" });
      expect(putProfileEnv).toHaveBeenCalledWith(name, { key: local.key_env, value: name + "-own" });
      expect(JSON.stringify(config)).not.toMatch(/-own|selected-key|source-only|not-submitted/);
    }
    expect(putProfileEnv).toHaveBeenCalledTimes(4);
  });

  it("skips failed reads and rejects the config commit on a target's .env failure", async () => {
    const putProfileConfig = vi.fn();
    const putProfileEnv = vi.fn(async (_name: string, update: { key: string; value: string }) => {
      if (update.value === "old-local") throw new Error("write failed");
    });
    const result = await syncDefaultModelToFollowingAgents({
      providerId: "deepseek", config: { providers: { deepseek: { key_env: "DEEPSEEK_API_KEY" } } },
      envUpdates: [{ key: "DEEPSEEK_API_KEY", value: "selected" }],
    }, {
      fetchRoster: roster, fetchProfileEnv, putProfileConfig, putProfileEnv, warn: vi.fn(),
      fetchProfileConfig: async name => {
        if (name === "alice") throw new Error("read failed");
        return { providers: { relay: { api_key: "old-local" } } };
      },
    });
    expect(putProfileConfig).not.toHaveBeenCalled();
    expect(putProfileEnv.mock.calls.every(([name]) => name === "bob")).toBe(true);
    expect(putProfileEnv).toHaveBeenCalledWith("bob", expect.objectContaining({ value: "old-local" }));
    expect(result.syncedProfiles).toEqual([]);
  });
});
