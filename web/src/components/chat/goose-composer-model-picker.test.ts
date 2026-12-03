import { describe, expect, it } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { buildCandidates, modelPickerHost, groupPickerRows } from "./goose-composer-model-picker";

describe("buildCandidates", () => {
  it("uses the advertised catalog and order even when an older desktop catalog is available", () => {
    const result = buildCandidates({ providers: [{ slug: "xiaomi", models: ["mimo-new", "mimo-next"] }] }, []);
    expect(result.all.map(c => c.model)).toEqual(["mimo-new", "mimo-next"]);
  });

  it("omits providers that Core explicitly marks as unconfigured", () => {
    const options = {
      providers: [
        {
          slug: "minimax-cn",
          name: "MiniMax",
          models: ["MiniMax-M3", "MiniMax-M2.7"],
          authenticated: false,
        },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, []);

    expect(buckets.all).toHaveLength(0);
    expect(buckets.configured).toHaveLength(0);
  });

  it("treats a provider with advertised models as available on older Core responses", () => {
    const options = {
      providers: [
        {
          slug: "deepseek",
          name: "DeepSeek",
          models: ["deepseek-chat"],
        },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, []);

    expect(buckets.configured.map((candidate) => candidate.key)).toContain("deepseek:deepseek-chat");
  });

  it("uses Core models.dev metadata before the desktop catalog for capability tags", () => {
    const options = {
      providers: [
        {
          slug: "deepseek",
          name: "DeepSeek",
          models: ["deepseek-v4-flash"],
          authenticated: true,
          capabilities: {
            "deepseek-v4-flash": {
              supports_tools: false,
              supports_vision: true,
              supports_pdf: true,
              supports_audio: true,
              supports_video: true,
              supports_reasoning: true,
              supports_reasoning_control: true,
              open_weights: true,
              context_window: 1_000_000,
              max_output_tokens: 65_536,
              model_family: "deepseek",
            },
          },
        },
      ],
    } as ModelOptionsResult;

    const candidate = buildCandidates(options, []).configured[0];

    expect(candidate.caps).toMatchObject({
      id: "deepseek-v4-flash",
      contextWindow: 1_000_000,
      supportsVision: true,
      supportsPdf: true,
      supportsAudio: true,
      supportsVideo: true,
      supportsTools: false,
      supportsReasoning: true,
      supportsReasoningControl: true,
      openWeights: true,
    });
  });

  it("reuses the canonical DeepSeek icon for custom:deepseek rows", () => {
    const options = {
      providers: [
        {
          slug: "deepseek",
          name: "DeepSeek",
          models: ["deepseek-chat"],
          authenticated: true,
        },
        {
          slug: "custom:deepseek",
          name: "DeepSeek",
          models: ["deepseek-v4-pro"],
          authenticated: true,
          is_user_defined: true,
        },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, []);
    const canonical = buckets.all.find((candidate) => candidate.providerSlug === "deepseek");
    const custom = buckets.all.find((candidate) => candidate.providerSlug === "custom:deepseek");

    expect(custom).toMatchObject({ catalogId: "deepseek" });
    expect(custom?.iconUrl).toBeTruthy();
    expect(custom?.iconUrl).toBe(canonical?.iconUrl);
  });

  it("limits the preview while preserving every advertised model for search and expansion", () => {
    const models = Array.from({ length: 19 }, (_, i) => `model-${i + 1}`);
    const options = { providers: [{ slug: "example", models }] };
    const { configured } = buildCandidates(options, []);
    expect(configured.map(c => c.model)).toEqual(models);
    expect(groupPickerRows(configured, new Set(), false)[0].rows).toHaveLength(5);
    expect(groupPickerRows(configured, new Set(["example"]), false)[0].rows).toHaveLength(19);
    expect(groupPickerRows(configured, new Set(), true)[0].rows.at(-1)?.model).toBe("model-19");
  });

  it("pins the current model ahead of advertised recent choices without restoring retired ones", () => {
    const options = { provider: "example", model: "current", providers: [{ slug: "example", models: ["a", "b", "c"] }] };
    const usage = ["retired", "c"].map(model => ({ key: `example:${model}`, provider: "example", model, count: 1, lastUsedAt: Date.now() }));
    const result = buildCandidates(options, usage);
    expect(result.configured.map(c => c.model)).toEqual(["current", "c", "a", "b"]);
    expect(result.configured[0].unlistedCurrent).toBe(true);
    expect(result.recent.map(c => c.model)).toEqual(["c"]);
  });

  it("lists only account-advertised Nous models after sign-out or a catalog change", () => {
    const selected = { provider: "nous", model: "old" };
    for (const providers of [[], [{ slug: "nous", authenticated: true, models: [] }]]) {
      expect(buildCandidates({ providers }, [], selected).configured).toEqual([]);
    }
    const providers = [{ slug: "nous", authenticated: true, models: ["new"] }];
    expect(buildCandidates({ providers }, [], selected).configured.map(c => c.model)).toEqual(["new"]);
  });

  it("retains the active route and marks a built-in fallback when options are unavailable", () => {
    for (const response of [null, { provider: "xiaomi", model: "active", providers: [{ slug: "xiaomi", authenticated: true, models: [] }] }]) {
      const result = buildCandidates(response, [], { provider: "xiaomi", model: "active" });
      expect(result.configured[0].model).toBe("active");
      expect(result.configured.length).toBeGreaterThan(1);
      expect(result.unavailable.map(p => p.slug)).toEqual(["xiaomi"]);
    }
  });

  it("preserves separately addressable routes with the same display name and model", () => {
    const providers = ["a", "b"].map((id, i) => ({ slug: `custom:twin-${id}`, name: "Twin", api_url: `http://127.0.0.1:${19318 + i}/v1`, models: ["shared"] }));
    const { configured } = buildCandidates({ providers }, []);
    expect(configured.map(c => [c.providerSlug, c.baseUrl])).toEqual(providers.map(p => [p.slug, p.api_url]));
    expect(groupPickerRows(configured, new Set(), false)).toHaveLength(2);
  });

  it("keeps ambiguous backend rows visible but unavailable for selection", () => {
    const providers = ["http://127.0.0.1:9911/v1", "http://127.0.0.1:9912/v1"].map(api_url => ({
      slug: "custom:twin", name: "Twin", api_url, models: ["shared"],
    }));
    const result = buildCandidates({ provider: "custom:twin", model: "shared", providers }, []);
    expect(result.conflicting.has("custom:twin")).toBe(true);
    expect(result.configured.map(c => c.baseUrl)).toEqual(providers.map(p => p.api_url));
    expect(result.configured.every(c => c.routeConflict && !c.active)).toBe(true);
    expect(groupPickerRows(result.configured, new Set(), false)).toHaveLength(2);
  });

  it("keeps a saved route current when Core blocks selecting its ambiguous name", () => {
    const options = { provider: "custom:twin", model: "shared", providers: [
      { slug: "custom:twin", models: ["shared"], route_conflict: true, is_current: true },
      { slug: "map", models: ["shared"] },
    ] };
    const { configured, conflicting } = buildCandidates(options, []);
    expect([...conflicting]).toEqual(["custom:twin"]);
    expect(configured.find(c => c.providerSlug === "custom:twin")).toMatchObject({ routeConflict: true, active: true });
    expect(configured.find(c => c.providerSlug === "map")).toMatchObject({ routeConflict: false, active: false });
  });

  it("does not add a duplicate static provider when Core returns an aliased provider slug", () => {
    const options = {
      providers: [
        {
          slug: "kimi-coding",
          name: "Kimi Coding Plan",
          models: ["kimi-k3"],
          authenticated: true,
        },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, []);

    expect(buckets.all.some((candidate) => candidate.providerSlug === "kimi-for-coding")).toBe(false);
    expect(buckets.all.some((candidate) => candidate.providerSlug === "kimi-coding")).toBe(true);
  });

  it("keeps recently used models in the complete available-model bucket", () => {
    const options = {
      providers: [
        {
          slug: "deepseek",
          name: "DeepSeek",
          models: ["deepseek-chat"],
          authenticated: true,
        },
      ],
    } as ModelOptionsResult;
    const usage = [
      {
        key: "deepseek:deepseek-chat",
        provider: "deepseek",
        model: "deepseek-chat",
        count: 2,
        lastUsedAt: Date.now(),
      },
    ];

    const buckets = buildCandidates(options, usage);

    expect(buckets.recent.map((candidate) => candidate.key)).toContain("deepseek:deepseek-chat");
    expect(buckets.configured.map((candidate) => candidate.key)).toContain("deepseek:deepseek-chat");
  });

  it("splits the virtual moa provider into its own bucket instead of the regular groups", () => {
    const options = {
      providers: [
        {
          slug: "minimax-cn",
          name: "MiniMax",
          models: ["MiniMax-M3"],
          authenticated: true,
        },
        {
          slug: "moa",
          name: "Mixture of Agents",
          models: ["default", "review"],
          authenticated: true,
          source: "virtual",
        },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, []);

    // MoA 预设进独立分组，key 形如 moa:<preset>，点击即 "<preset> --provider moa"。
    expect(buckets.moa.map((candidate) => candidate.key)).toEqual(["moa:default", "moa:review"]);
    expect(buckets.moa[0]).toMatchObject({
      providerSlug: "moa",
      providerName: "Mixture of Agents",
      model: "default",
      configured: true,
    });
    // 不允许再混入常规分桶造成重复卡片。
    const regularKeys = [
      ...buckets.all,
      ...buckets.recent,
      ...buckets.configured,
    ].map((candidate) => candidate.key);
    expect(regularKeys.filter((key) => key.startsWith("moa:"))).toHaveLength(0);
  });

  it("keeps the moa bucket out of recent even when usage log has a moa entry", () => {
    const options = {
      providers: [
        {
          slug: "moa",
          name: "Mixture of Agents",
          models: ["default"],
          authenticated: true,
        },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, [
      { key: "moa:default", provider: "moa", model: "default", count: 3, lastUsedAt: Date.now() },
    ]);

    expect(buckets.recent).toHaveLength(0);
    expect(buckets.moa.map((candidate) => candidate.key)).toEqual(["moa:default"]);
  });

  it("keeps every backend model as a candidate and lists backend models first (#585, #632)", () => {
    const backendModels = Array.from({ length: 19 }, (_, i) => `gw-model-${i + 1}`);
    const options = {
      provider: "custom:gateway",
      model: "gw-model-1",
      providers: [
        { slug: "custom:gateway", name: "集团AI", models: backendModels, authenticated: true },
        { slug: "xiaomi", name: "Xiaomi", models: ["mimo-v2.6-flash"], authenticated: true },
      ],
    } as ModelOptionsResult;

    const buckets = buildCandidates(options, []);
    const gateway = buckets.configured.filter((c) => c.providerSlug === "custom:gateway");
    expect(gateway.map((c) => c.model)).toEqual(backendModels);
    expect(gateway.filter((c) => c.featured).map((c) => c.model)).toEqual(backendModels.slice(0, 5));

    const xiaomi = buckets.configured.filter((c) => c.providerSlug === "xiaomi");
    expect(xiaomi[0]?.model).toBe("mimo-v2.6-flash");
    expect(xiaomi[0]?.featured).toBe(true);
  });

  it("features the active model even when it is beyond the first five", () => {
    const backendModels = Array.from({ length: 8 }, (_, i) => `m${i + 1}`);
    const options = {
      provider: "deepseek",
      model: "m8",
      providers: [{ slug: "deepseek", name: "DeepSeek", models: backendModels, authenticated: true }],
    } as ModelOptionsResult;

    const featured = buildCandidates(options, []).configured
      .filter((c) => c.featured)
      .map((c) => c.model);
    expect(featured).toHaveLength(5);
    expect(featured).toContain("m8");
  });

  it("features the active model of a custom provider reported as custom:<slug>", () => {
    const models = Array.from({ length: 7 }, (_, i) => `s${i + 1}`);
    const options = {
      provider: "custom:strata",
      model: "s7",
      providers: [{ slug: "strata", name: "Strata 本地", models, authenticated: true, is_user_defined: true }],
    } as ModelOptionsResult;

    const active = buildCandidates(options, []).configured.find((c) => c.model === "s7");
    expect(active?.featured).toBe(true);
  });
});

it.each(["stepfun", "custom:stepfun"])("按量服务标识为 %s 时保留三个可单独选择的阶跃渠道", (paygSlug) => {
  const options = { providers: [
    {slug: "stepfun", source: "hermes", models: ["step-3.7-flash"]},
    {slug: paygSlug, source: "user-config", models: ["step-3.7-flash"]},
    {slug: "stepfun-step-plan", source: "user-config", models: ["step-3.7-flash"]},
  ]};
  const rows = buildCandidates(options, []).all.filter(row => row.model === "step-3.7-flash");
  expect(rows.map(row => [row.providerSlug, row.apiKeyLabel])).toEqual([
    ["stepfun", "STEPFUN_API_KEY"], ["custom:stepfun", "STEP_API_KEY"], ["stepfun-step-plan", "STEP_PLAN_API_KEY"],
  ]);
  expect(new Set(rows.map(row => row.providerName)).size).toBe(3);
  expect(rows.every(row => !row.routeConflict)).toBe(true);
  expect(new Set(rows.map(row => row.key)).size).toBe(3);
});

describe("modelPickerHost", () => {
  const { all: [direct] } = buildCandidates({ providers: [{ slug: "deepseek", models: ["same"] }] }, []);
  const config = { providers: { deepseek: { base_url: "http://localhost:9131/v1" },
    "custom:deepseek": { base_url: "https://user:pw@other.example/v1?key=private" } } };

  it("shows only the host of the saved endpoint for this exact route", () => {
    expect(modelPickerHost(direct, config)).toBe("localhost:9131");
    expect(modelPickerHost({ ...direct, providerSlug: "custom:deepseek" }, config)).toBe("other.example");
  });

  it("uses the directory URL when the route has no saved override", () => {
    expect(modelPickerHost(direct, {})).toBe("api.deepseek.com");
    expect(modelPickerHost({ ...direct, baseUrl: "https://gateway.example/v1" }, {})).toBe("gateway.example");
  });

  it("omits the host until settings are known and on conflicting routes", () => {
    expect(modelPickerHost(direct)).toBe("");
    expect(modelPickerHost({ ...direct, routeConflict: true }, config)).toBe("");
  });
});
