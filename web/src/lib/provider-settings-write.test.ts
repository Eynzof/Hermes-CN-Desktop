import { describe, expect, it, vi } from "vitest";
import { BUILTIN_PROVIDER_CATALOG, stepfunPaygRepairUpdate, type ProviderPreset } from "./provider-catalog";
import { planProviderWrite, writeProviderEnv } from "./provider-settings-write";

const catalog = BUILTIN_PROVIDER_CATALOG.providers;
const url = "https://example.test/v1";
const preset: ProviderPreset = {
  ...catalog[0], id: "custom:relay", name: "My Relay", isCustom: true,
  baseUrl: url, apiKeyLabel: "API Key", defaultModel: "m", models: [{ id: "m" }],
};
const entry = { base_url: url, model: "m" };
const input = { apiKey: "replacement", baseUrl: url, model: "m" };
const key = "HERMES_CUSTOM_RELAY_API_KEY";
const env = { [key]: { is_set: true, custom: true } };

describe("the provider config write boundary", () => {
  it("keeps a legacy alias on blank input, reuses the same variable on rotation and activates with key_env", () => {
    const config = {
      model: { provider: "other", api_key: "do-not-copy", key_env: "OTHER" },
      custom_providers: [{ ...entry, name: "My Relay", provider_key: "relay", api_key_env: key }],
    };
    for (const apiKey of ["", "new-key"]) {
      const plan = planProviderWrite(config, catalog, env, {
        changes: [{ preset, input: { ...input, apiKey }, current: true }],
      });
      expect(plan.envUpdates).toEqual(apiKey ? [{ key, value: apiKey }] : []);
      expect(plan.patch.custom_providers).toEqual([expect.objectContaining({ key_env: key, name: "My Relay" })]);
      expect(plan.patch.custom_providers[0]).not.toHaveProperty("api_key_env");
      expect(plan.patch.model).toMatchObject({ provider: "custom:relay", api_key: null, api_key_env: null, key_env: key });
      expect(JSON.stringify(plan.patch)).not.toMatch(/do-not-copy|new-key/);
    }
  });

  it("does not overwrite a configured built-in .env credential with an old inline mirror", () => {
    const deepseek = catalog.find(p => p.id === "deepseek")!;
    const config = { providers: { deepseek: { api_key: "stale" } }, model: { provider: "deepseek", api_key: "old" } };
    const plan = planProviderWrite(config, catalog, { DEEPSEEK_API_KEY: { is_set: true } }, {
      changes: [{ preset: deepseek, input: { ...input, apiKey: "", baseUrl: deepseek.baseUrl }, current: true }],
    });
    expect(plan.envUpdates).toEqual([]);
    expect(plan.patch.model.api_key).toBeNull();
    expect(plan.patch.providers.deepseek.key_env).toBe("DEEPSEEK_API_KEY");
    expect(JSON.stringify(plan.patch)).not.toMatch(/"old"|"stale"/);
  });

  it.each(["DEEPSEEK_API_KEY", "GOOGLE_API_KEY", "PATH", key])("never overwrites or deletes a shared or reserved %s", shared => {
    const config = {
      providers: { relay: { ...entry, key_env: shared } },
      ...(shared === key ? { custom_providers: [{ name: "other", api_key_env: shared }] } : {}),
    };
    const vars = { [shared]: { is_set: true, custom: true } };
    const save = planProviderWrite(config, catalog, vars, { changes: [{ preset, input, current: false }] });
    expect(save.envUpdates).toHaveLength(1);
    expect(save.envUpdates[0].key).not.toBe(shared);
    expect(save.patch.providers.relay.key_env).toBe(save.envUpdates[0].key);
    expect(save.patch.model).toBeUndefined();
    for (const remove of ["key", "provider"] as const) {
      const plan = planProviderWrite(config, catalog, vars, { preset, current: false, remove });
      expect(plan.deleteEnv).toBeUndefined();
      expect(plan.patch.custom_providers).toBeUndefined();
    }
  });

  it("deletes only the named provider, keeps an unrelated built-in and prunes an exclusive variable", () => {
    const config = { providers: { "custom:gemini": { ...entry, key_env: key }, gemini: { key_env: "GEMINI_API_KEY" } } };
    const plan = planProviderWrite(config, catalog, env, {
      preset: { ...preset, id: "custom:gemini" }, current: false, remove: "provider",
    });
    expect(plan.patch.providers).toEqual({ gemini: config.providers.gemini });
    expect(plan.deleteEnv).toBe(key);
  });

  it("keeps each same-slug sibling distinct and leaves an untouched block out of the request", () => {
    const config = {
      providers: {
        "custom:relay": entry,
        "custom:relay.two": { ...entry, api_key: "one" },
        "custom:relay-two": { ...entry, api_key: "two" },
        deepseek: { api_key: "three" },
      },
      custom_providers: [{ name: "other", api_key: "not-submitted" }],
    };
    const plan = planProviderWrite(config, catalog, {}, { changes: [{ preset, input, current: false }] });
    expect(new Set(plan.envUpdates.map(item => item.key)).size).toBe(4);
    expect(plan.envUpdates).toContainEqual({ key: "DEEPSEEK_API_KEY", value: "three" });
    expect(Object.keys(plan.patch)).toEqual(["providers"]);
    expect(JSON.stringify(plan.patch)).not.toMatch(/"api_key"|replacement|not-submitted/);
    expect(config.providers["custom:relay.two"].api_key).toBe("one");
  });

  it("aborts the write on a negative .env acknowledgement or a profile switch", async () => {
    const plan = { envUpdates: [{ key, value: "one" }, { key: "OTHER", value: "two" }] };
    const write = vi.fn().mockResolvedValue({ ok: false });
    await expect(writeProviderEnv(plan, write, () => true)).rejects.toThrow();
    expect(write).toHaveBeenCalledOnce();
    write.mockReset().mockResolvedValue({ ok: true });
    expect(await writeProviderEnv(plan, write, () => write.mock.calls.length === 0)).toBe(false);
    expect(write).toHaveBeenCalledOnce();
  });
});

it("isolates a legacy custom provider named after a registered built-in", () => {
  const config = {
    providers: { gemini: { base_url: "https://builtin.test", key_env: "GEMINI_API_KEY" } },
    custom_providers: [{ ...entry, name: "gemini", key_env: key }],
  };
  const plan = planProviderWrite(config, catalog, env, {
    preset: { ...preset, id: "custom:gemini" }, current: false, remove: "provider",
  });
  expect(plan.patch.providers).toBeUndefined();
  expect(plan.patch.custom_providers).toEqual([]);
  expect(plan.deleteEnv).toBe(key);
});

it("never returns plaintext from the StepFun repair or picker when a sibling still has an inline key", async () => {
  const { buildPickerDefaultUpdate } = await import("./provider-catalog");
  const config = { providers: {
    stepfun: { base_url: "https://api.stepfun.com/v1", key_env: "STEPFUN_API_KEY" },
    relay: { api_key: "local-inline" },
  } };
  for (const update of [stepfunPaygRepairUpdate(config), buildPickerDefaultUpdate(config, { provider: "custom:stepfun", model: "m" })]) {
    expect(JSON.stringify(update)).not.toContain("local-inline");
    const plan = planProviderWrite(config, catalog, {}, { update });
    expect(plan.patch.providers.stepfun.key_env).toBe("STEP_API_KEY");
    expect(plan.patch.providers.relay.key_env).toBeTruthy();
    expect(plan.envUpdates).toContainEqual({ key: plan.patch.providers.relay.key_env, value: "local-inline" });
    expect(JSON.stringify(plan.patch)).not.toContain("local-inline");
    expect(plan.patch.model).toMatchObject({ key_env: "STEP_API_KEY", api_key: null });
  }
});

it("keeps an existing builtin separate when importing a same-named custom entry for the first time", () => {
  const builtin = { base_url: "https://builtin.test", key_env: "GEMINI_API_KEY" };
  const plan = planProviderWrite({ providers: { gemini: builtin } }, catalog, {}, {
    follow: {
      providerId: "custom:gemini", modelChanged: false, envUpdates: [{ key, value: "replacement" }],
      source: { providers: { "custom:gemini": { ...entry, key_env: key } } },
    },
  });
  expect(plan.patch.providers.gemini).toEqual(builtin);
  expect(plan.patch.providers["custom:gemini"].base_url).toBe(url);
});

describe("credential migration across replaced provider blocks", () => {
  const deepseek = catalog.find(p => p.id === "deepseek")!;
  const change = { preset, input, current: false };
  const rotated = {
    DEEPSEEK_API_KEY: { is_set: true },
    MY_CORP_TOKEN: { is_set: true, custom: true },
  };

  it.each(["save", "follow"] as const)("keeps rotated builtin and custom sibling keys on %s", mode => {
    const config = { providers: {
      deepseek: { api_key: "old-builtin" },
      corp: { api_key: "old-corp", key_env: "MY_CORP_TOKEN" },
    } };
    const plan = planProviderWrite(config, catalog, rotated, mode === "save" ? { changes: [change] } : {
      follow: {
        source: { providers: { "custom:relay": { ...entry, key_env: key } } },
        providerId: preset.id, modelChanged: false, envUpdates: [{ key, value: input.apiKey }],
      },
    });
    expect(plan.envUpdates).toEqual([{ key, value: input.apiKey }]);
    expect(plan.patch.providers.deepseek).toEqual({ key_env: "DEEPSEEK_API_KEY" });
    expect(plan.patch.providers.corp).toEqual({ key_env: "MY_CORP_TOKEN" });
  });

  it("never treats a missing environment snapshot as empty for a selected builtin", () => {
    const config = { providers: { deepseek: { api_key: "old" } } };
    expect(() => planProviderWrite(config, catalog, undefined, {
      changes: [{ preset: deepseek, current: true, input: { ...input, baseUrl: deepseek.baseUrl, apiKey: "" } }],
    })).toThrow(/环境变量/);
  });

  it("requires env metadata for StepFun repair but not a model-only picker update", () => {
    const config = { providers: { stepfun: { base_url: "https://api.stepfun.com/v1", api_key: "old" } } };
    const update = stepfunPaygRepairUpdate(config);
    expect(() => planProviderWrite(config, catalog, undefined, { update })).toThrow(/环境变量/);
    expect(planProviderWrite(config, catalog, undefined, { update: { model: { default: "m" } } }).patch)
      .toEqual({ model: { default: "m" } });
    expect(planProviderWrite(config, catalog, { STEP_API_KEY: { is_set: true } }, { update }).envUpdates).toEqual([]);
  });

  it("strips camelCase and whitespace aliases without losing a nonempty key", () => {
    const config = { providers: {
      corp: { apiKey: "stale", keyEnv: "MY_CORP_TOKEN" },
      alpha: { apiKey: "  migrate-me  " },
      beta: { api_key: "   ", apiKey: "   ", api_key_env: "KEEP_ME" },
      blank: { api_key: "  ", name: "empty" },
    } };
    const plan = planProviderWrite(config, catalog, rotated, { changes: [change] });
    expect(plan.envUpdates).toEqual([
      { key, value: input.apiKey },
      { key: "HERMES_CUSTOM_ALPHA_API_KEY", value: "migrate-me" },
    ]);
    expect(plan.patch.providers.corp).toEqual({ key_env: "MY_CORP_TOKEN" });
    expect(plan.patch.providers.alpha).toEqual({ key_env: "HERMES_CUSTOM_ALPHA_API_KEY" });
    expect(plan.patch.providers.beta).toEqual({ key_env: "KEEP_ME" });
    expect(plan.patch.providers.blank).toEqual({ name: "empty" });
  });

  it("preserves a camelCase credential while rebuilding the StepFun row", () => {
    const config = { providers: { stepfun: {
      base_url: "https://api.stepfun.com/v1", key_env: "STEP_API_KEY", apiKey: "payg",
    } } };
    const update = stepfunPaygRepairUpdate(config);
    const plan = planProviderWrite(config, catalog, {}, { update });
    expect(plan.envUpdates).toEqual([{ key: "STEP_API_KEY", value: "payg" }]);
    expect(plan.patch.providers.stepfun).toEqual({ base_url: config.providers.stepfun.base_url, key_env: "STEP_API_KEY" });
  });

  it.each(["api_key", "apiKey"])("unwraps a follower's existing %s reference on the same endpoint", field => {
    const config = { providers: { relay: { ...entry, [field]: " ${EXISTING_KEY} " } } };
    const plan = planProviderWrite(config, catalog, { EXISTING_KEY: { is_set: true } }, {
      follow: {
        source: { providers: { relay: { ...entry, key_env: key } }, model: { provider: preset.id, key_env: key } },
        providerId: preset.id, modelChanged: true, envUpdates: [],
      },
    });
    expect(plan.envUpdates).toEqual([]);
    expect(plan.patch.providers.relay).toEqual({ ...entry, key_env: "EXISTING_KEY" });
    expect(plan.patch.model.key_env).toBe("EXISTING_KEY");
  });

  it("reuses and clears the exclusive key when the active model names the bare route", () => {
    const config = { providers: { relay: { ...entry, key_env: key } }, model: { provider: "relay", key_env: key } };
    const saved = planProviderWrite(config, catalog, env, { changes: [{ ...change, current: true }] });
    expect(saved.envUpdates).toEqual([{ key, value: input.apiKey }]);
    expect(saved.patch.model.key_env).toBe(key);
    const cleared = planProviderWrite(config, catalog, env, { remove: "key", preset, current: false });
    expect(cleared.patch.model).toMatchObject({ api_key: null, key_env: null, api_key_env: null });
    expect(cleared.deleteEnv).toBe(key);
    expect(() => planProviderWrite(config, catalog, env, { remove: "provider", preset, current: false })).toThrow();
  });
});

it("never overwrites the builtin canonical variable when an old custom alias is no longer set", () => {
  const config = { providers: { deepseek: { api_key: "old", key_env: "OLD_ALIAS" } } };
  const plan = planProviderWrite(config, catalog, { DEEPSEEK_API_KEY: { is_set: true } }, {
    changes: [{ preset, input, current: false }],
  });
  expect(plan.envUpdates).toEqual([{ key, value: input.apiKey }]);
  expect(plan.patch.providers.deepseek).toEqual({ key_env: "DEEPSEEK_API_KEY" });
});

it("preserves a rotated legacy list sibling and unwraps a camelCase reference", () => {
  const config = { custom_providers: [
    { ...entry, name: "relay" },
    { name: "owned", api_key: "stale", api_key_env: "MY_CORP_TOKEN" },
    { name: "ref", apiKey: "${LIVE_TOKEN}" },
  ] };
  const plan = planProviderWrite(config, catalog, { MY_CORP_TOKEN: { is_set: true } }, {
    changes: [{ preset, input, current: false }],
  });
  expect(plan.envUpdates).toEqual([{ key, value: input.apiKey }]);
  expect(plan.patch.custom_providers.slice(1)).toEqual([
    { name: "owned", key_env: "MY_CORP_TOKEN" }, { name: "ref", key_env: "LIVE_TOKEN" },
  ]);
});

it("retains a live canonical binding even when a sibling's inline mirror contains only spaces", () => {
  const config = { providers: { deepseek: { api_key: "  ", apiKey: " " } } };
  const plan = planProviderWrite(config, catalog, { DEEPSEEK_API_KEY: { is_set: true } }, {
    changes: [{ preset, input, current: false }],
  });
  expect(plan.patch.providers.deepseek).toEqual({ key_env: "DEEPSEEK_API_KEY" });
  expect(plan.envUpdates).toEqual([{ key, value: input.apiKey }]);
});
