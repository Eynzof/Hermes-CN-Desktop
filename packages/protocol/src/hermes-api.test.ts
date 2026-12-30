import { describe, expect, it } from "vitest";
import { SessionMutateResult } from "./rollback";
import {
  ActiveProfileResponse,
  ApprovalBoundary,
  ApprovalFileDiff,
  ApprovalRespondParams,
  ApprovalRuleProposal,
  ApprovalSaveRuleResult,
  AnalyticsResponse,
  AudioSpeakResponse,
  AudioTranscriptionResponse,
  CommandsCatalogResult,
  ConfigSetResult,
  ConfigUpdateRequest,
  CronJob,
  CronJobsResponse,
  CronRunDetail,
  CronRunsResponse,
  ElevenLabsVoicesResponse,
  ExecutedRoute,
  FallbackFrom,
  FsListResponse,
  GatewayKnownEvent,
  GatewayMessageUsage,
  GatewayModelProvider,
  PendingRouteView,
  type PromptSubmitParams,
  RouteView,
  MemoryPendingActionResponse,
  MemoryPendingResponse,
  MemoryProviderConfigResponse,
  MemoryProviderRuntimeStatusResponse,
  MemoryProvidersResponse,
  MoaConfigResponse,
  OAuthPollResponse,
  OAuthProvider,
  OAuthProviderInfoSchema,
  OAuthStartResponse,
  OAuthSubmitResponse,
  ProviderModelsListResult,
  ProfileCreateResponse,
  ProfileSummary,
  SearchResponse,
  SessionBranchResult,
  SessionDetail,
  SessionEditResult,
  SessionInfo,
  SessionRegenerateResult,
  SessionResumeResult,
  SessionSwarmMode,
  SessionSwarmModeConfigResult,
  SessionUndoResult,
  SessionYoloConfigResult,
  SubagentInterruptAllResult,
  SessionsResponse,
  SkillContentResponse,
  SkillsResponse,
  SkillsHubSearchResponse,
  SlashExecResult,
  SessionCompressResult,
  SessionCreateResult,
  SessionMessage,
  SessionActiveListResult,
  SessionSummary,
  SessionUsageResult,
  StatusResponse,
  parseGatewayEvent,
} from "./hermes-api";


describe("Desktop approval responses", () => {
  it("encodes an affirmative click as a single-use approval", () => {
    const request = { session_id: "session-1", request_id: "request-1" };
    for (const choice of ["approve", "once", "deny"]) {
      expect(ApprovalRespondParams.parse({ ...request, choice })).toEqual({
        ...request, choice: choice === "deny" ? "deny" : "once",
      });
    }
    for (const choice of ["session", "always", "unknown"]) {
      expect(ApprovalRespondParams.safeParse({ ...request, choice }).success).toBe(false);
    }
  });
});

describe("Gateway model provider schemas", () => {
  it("preserves OAuthProvider split_sign_out, disconnectable, inheritance, and passthrough metadata", () => {
    const parsed = OAuthProviderInfoSchema.parse({
      id: "google-ai-ultra",
      name: "Google AI Ultra",
      flow: "pkce",
      subtitle: "Google Ultra subscription",
      plan_notice: "Requires active Ultra subscription",
      links: [{ label: "Console", url: "https://example.com" }],
      disconnectable: false,
      disconnect_hint: "Inherited from default profile",
      split_sign_out: true,
      route_slugs: ["google-ai-ultra"],
      extra_future_field: "kept",
      status: {
        logged_in: true,
        account_email: "user@example.com",
        inherited: true,
        inherited_from_default: true,
        free_tier: false,
        account_tier: "ultra",
        future_status_flag: 42,
      },
    });

    expect(parsed.disconnectable).toBe(false);
    expect(parsed.disconnect_hint).toBe("Inherited from default profile");
    expect(parsed.split_sign_out).toBe(true);
    expect(parsed.subtitle).toBe("Google Ultra subscription");
    expect(parsed.plan_notice).toBe("Requires active Ultra subscription");
    expect(parsed.links?.[0]?.url).toBe("https://example.com");
    expect((parsed as Record<string, unknown>).extra_future_field).toBe("kept");
    expect(parsed.status.inherited).toBe(true);
    expect(parsed.status.account_tier).toBe("ultra");
    expect((parsed.status as Record<string, unknown>).future_status_flag).toBe(42);
    expect(OAuthProvider.parse(parsed).split_sign_out).toBe(true);
  });

  it("parses models.dev capability metadata returned by Core", () => {
    const parsed = GatewayModelProvider.parse({
      slug: "deepseek",
      models: ["deepseek-reasoner"],
      capabilities: {
        "deepseek-reasoner": {
          fast: false,
          reasoning: true,
          supports_tools: true,
          supports_vision: false,
          supports_pdf: true,
          supports_audio: true,
          supports_video: true,
          supports_reasoning: true,
          supports_reasoning_control: true,
          open_weights: true,
          context_window: 131_072,
          max_output_tokens: 65_536,
          model_family: "deepseek",
        },
      },
    });

    expect(parsed.capabilities?.["deepseek-reasoner"]).toMatchObject({
      supports_tools: true,
      supports_vision: false,
      supports_pdf: true,
      supports_audio: true,
      supports_video: true,
      supports_reasoning: true,
      supports_reasoning_control: true,
      open_weights: true,
      context_window: 131_072,
    });
  });
});


describe("Memory provider schemas", () => {
  it("parses generic provider config fields without exposing a secret value", () => {
    const parsed = MemoryProviderConfigResponse.parse({
      name: "openviking",
      label: "OpenViking",
      fields: [
        {
          key: "endpoint",
          label: "Endpoint",
          kind: "text",
          value: "http://127.0.0.1:1933",
          is_set: true,
        },
        {
          key: "api_key",
          label: "API Key",
          kind: "secret",
          value: "",
          is_set: true,
        },
      ],
      setup: { dependencies_installed: true },
    });

    expect(parsed.fields[0].value).toBe("http://127.0.0.1:1933");
    expect(parsed.fields[1].value).toBe("");
    expect(parsed.fields[1].is_set).toBe(true);
  });

  it("accepts numeric provider fields and normalizes nullable constraints", () => {
    const parsed = MemoryProviderConfigResponse.parse({
      name: "openviking",
      label: "OpenViking",
      fields: [
        {
          key: "recall_limit",
          label: "Recall Limit",
          kind: "integer",
          value: "12",
          minimum: 1,
          maximum: 100,
          step: null,
        },
        {
          key: "recall_score_threshold",
          label: "Recall Score Threshold",
          kind: "number",
          value: "0.42",
          minimum: 0,
          maximum: 1,
          step: 0.01,
        },
      ],
    });

    expect(parsed.fields[0]).toMatchObject({
      kind: "integer",
      value: "12",
      minimum: 1,
      maximum: 100,
      step: undefined,
    });
    expect(parsed.fields[1]).toMatchObject({
      kind: "number",
      minimum: 0,
      maximum: 1,
      step: 0.01,
    });
  });

  it("discriminates OpenViking runtime details", () => {
    const parsed = MemoryProviderRuntimeStatusResponse.parse({
      provider: "openviking",
      active: true,
      configured: true,
      reachable: true,
      healthy: true,
      endpoint: "http://127.0.0.1:1933",
      console_url: "http://127.0.0.1:1933/studio",
      version: "0.3.26.dev3",
      checked_at: "2026-07-28T12:00:00Z",
      error: "",
      details: {
        kind: "openviking",
        auth_mode: "dev",
        memory_stats: { total_memories: 12 },
        model_usage: [],
        queue_usage: [],
        tasks: [],
      },
    });

    expect(parsed.details?.kind).toBe("openviking");
    if (parsed.details?.kind === "openviking") {
      expect(parsed.details.memory_stats.total_memories).toBe(12);
    }
  });

  it("accepts a healthy Hindsight response without runtime config", () => {
    const parsed = MemoryProviderRuntimeStatusResponse.parse({
      provider: "hindsight",
      active: false,
      configured: true,
      reachable: true,
      healthy: true,
      endpoint: "http://localhost:8888",
      console_url: "http://localhost:9999/dashboard",
      version: "0.5.0",
      checked_at: "2026-07-28T12:00:00Z",
      error: "",
      details: {
        kind: "hindsight",
        mode: "local_external",
        bank_id: "hermes",
        stats: { total_nodes: 8 },
        runtime_config: null,
      },
    });

    expect(parsed.healthy).toBe(true);
    expect(parsed.details?.kind).toBe("hindsight");
  });
});


describe("Audio API schemas", () => {
  it("parses desktop transcription responses", () => {
    const parsed = AudioTranscriptionResponse.parse({
      ok: true,
      transcript: "你好 Hermes",
      provider: "openai",
    });

    expect(parsed.transcript).toBe("你好 Hermes");
    expect(parsed.provider).toBe("openai");
  });

  it("parses desktop speech responses with nullable provider", () => {
    const parsed = AudioSpeakResponse.parse({
      ok: true,
      data_url: "data:audio/mpeg;base64,AAAA",
      mime_type: "audio/mpeg",
      provider: null,
    });

    expect(parsed.data_url).toContain("data:audio/mpeg");
    expect(parsed.provider).toBeNull();
  });

  it("parses ElevenLabs voice list responses", () => {
    const parsed = ElevenLabsVoicesResponse.parse({
      available: true,
      voices: [
        {
          voice_id: "voice-1",
          name: "Rachel",
          label: "Rachel (premade)",
        },
      ],
    });

    expect(parsed.available).toBe(true);
    expect(parsed.voices[0]?.voice_id).toBe("voice-1");
  });
});

describe("Skills API schemas", () => {
  it("preserves the canonical Core provenance fields", () => {
    const [bundled, agent] = SkillsResponse.parse([
      {
        name: "apple-reminders",
        description: "Manage reminders.",
        category: "apple",
        enabled: true,
        provenance: "bundled",
        usage: 3,
      },
      {
        name: "memory-eval-harness",
        description: "Evaluate memory providers.",
        category: "devops",
        enabled: true,
        provenance: "agent",
        usage: 1,
      },
    ]);

    expect(bundled?.provenance).toBe("bundled");
    expect(bundled?.usage).toBe(3);
    expect(agent?.provenance).toBe("agent");
  });

  it("parses skill content returned by the connected Core", () => {
    const parsed = SkillContentResponse.parse({
      name: "memory-eval-harness",
      content: "# Memory Eval Harness\n",
      path: "/remote/.hermes/skills/devops/memory-eval-harness/SKILL.md",
    });

    expect(parsed.path).toContain("memory-eval-harness/SKILL.md");
    expect(parsed.content).toContain("Memory Eval Harness");
  });
});

describe("Profile API schemas", () => {
  it("parses the current upstream {active, current} active-profile shape", () => {
    const parsed = ActiveProfileResponse.parse({ active: "work", current: "default" });
    expect(parsed).toEqual({ active: "work", current: "default" });
  });

  it("normalizes the legacy CN-fork {name} shape to {active, current}", () => {
    // 旧 P-008 runtime 只返回 {name}；新代码统一读 active/current，不能因缺字段而炸。
    const parsed = ActiveProfileResponse.parse({ name: "sandbox" });
    expect(parsed).toEqual({ active: "sandbox", current: "sandbox" });
  });

  it("falls back to default when the active endpoint returns nothing useful", () => {
    const parsed = ActiveProfileResponse.parse({});
    expect(parsed).toEqual({ active: "default", current: "default" });
  });

  it("backfills current from active when only active is present", () => {
    const parsed = ActiveProfileResponse.parse({ active: "research" });
    expect(parsed).toEqual({ active: "research", current: "research" });
  });

  it("defaults the new ProfileSummary fields for an older runtime payload", () => {
    // 老 runtime 只发基础字段；新字段（gateway_running/description/distribution_*/has_alias）
    // 必须有兜底默认值，否则整张档案列表解析失败。
    const parsed = ProfileSummary.parse({
      name: "default",
      path: "/home/u/.hermes",
      is_default: true,
      model: null,
      provider: null,
      has_env: false,
      skill_count: 0,
    });
    expect(parsed.gateway_running).toBe(false);
    expect(parsed.description).toBe("");
    expect(parsed.description_auto).toBe(false);
    expect(parsed.distribution_name).toBeNull();
    expect(parsed.has_alias).toBe(false);
  });

  it("defaults hub_installs to [] when the create response omits it", () => {
    const parsed = ProfileCreateResponse.parse({ ok: true, name: "work", path: "/x" });
    expect(parsed.hub_installs).toEqual([]);
  });

  it("parses a create response with background hub installs (pid may be null)", () => {
    const parsed = ProfileCreateResponse.parse({
      ok: true,
      name: "work",
      path: "/x",
      model_set: true,
      mcp_written: 2,
      skills_disabled: 3,
      hub_installs: [
        { identifier: "owner/linear", pid: 4242 },
        { identifier: "owner/broken", pid: null },
      ],
    });
    expect(parsed.mcp_written).toBe(2);
    expect(parsed.hub_installs).toHaveLength(2);
    expect(parsed.hub_installs[1]?.pid).toBeNull();
  });

  it("parses a skills-hub search response and defaults its optional maps", () => {
    const parsed = SkillsHubSearchResponse.parse({
      results: [{ name: "Linear", source: "hermes-index", identifier: "owner/linear" }],
    });
    expect(parsed.results[0]?.identifier).toBe("owner/linear");
    expect(parsed.results[0]?.description).toBe("");
    expect(parsed.source_counts).toEqual({});
    expect(parsed.timed_out).toEqual([]);
  });

  it("keeps the full ProfileSummary fields from a current runtime payload", () => {
    const parsed = ProfileSummary.parse({
      name: "coder",
      path: "/home/u/.hermes/profiles/coder",
      is_default: false,
      model: "claude-opus-4-8",
      provider: "anthropic",
      has_env: true,
      skill_count: 12,
      gateway_running: true,
      description: "全栈开发档案",
      description_auto: true,
      distribution_name: "coder-pro",
      distribution_version: "1.0.0",
      distribution_source: "https://example.com/coder-pro",
      has_alias: true,
    });
    expect(parsed.gateway_running).toBe(true);
    expect(parsed.description_auto).toBe(true);
    expect(parsed.distribution_name).toBe("coder-pro");
  });
});

describe("CronJobsResponse", () => {
  it("parses current dashboard cron jobs with structured schedules", () => {
    const jobs = CronJobsResponse.parse([
      {
        id: "38003fd5cfdd",
        name: "Aa",
        prompt: "aa",
        schedule: { kind: "cron", expr: "0 9 * * *", display: "0 9 * * *" },
        schedule_display: "0 9 * * *",
        enabled: true,
        state: "scheduled",
        next_run_at: "2026-06-06T09:00:00+08:00",
        last_run_at: null,
        deliver: "local",
        profile: "default",
      },
    ]);

    expect(jobs[0]?.schedule).toEqual({ kind: "cron", expr: "0 9 * * *", display: "0 9 * * *" });
    expect(jobs[0]?.next_run_at).toBe("2026-06-06T09:00:00+08:00");
  });

  it("keeps accepting legacy cron jobs with string schedules", () => {
    const jobs = CronJobsResponse.parse([
      {
        id: "legacy",
        schedule: "0 9 * * *",
        enabled: false,
        next_run: null,
        last_run: null,
      },
    ]);

    expect(jobs[0]?.schedule).toBe("0 9 * * *");
    expect(jobs[0]?.enabled).toBe(false);
  });
});



describe("Cron run history schemas", () => {
  it("parses desktop cron run list responses", () => {
    const response = CronRunsResponse.parse({
      job_id: "job1",
      profile: "default",
      runs: [
        {
          job_id: "job1",
          profile: "default",
          filename: "2026-06-07_09-00-00.md",
          started_at: "2026-06-07T09:00:00",
          status: "success",
          summary: "完成",
          size_bytes: 123,
        },
      ],
    });

    expect(response.runs[0]?.status).toBe("success");
    expect(response.runs[0]?.filename).toBe("2026-06-07_09-00-00.md");
  });

  it("parses run detail responses with content and truncation state", () => {
    const detail = CronRunDetail.parse({
      job_id: "job1",
      profile: "alpha",
      filename: "2026-06-07_09-00-00.md",
      started_at: "2026-06-07T09:00:00",
      status: "blocked",
      summary: "执行被阻断",
      size_bytes: 2048,
      content: "# Cron Job",
      truncated: true,
    });

    expect(detail.profile).toBe("alpha");
    expect(detail.status).toBe("blocked");
    expect(detail.truncated).toBe(true);
  });

  it("rejects unexpected cron run statuses", () => {
    expect(() =>
      CronRunsResponse.parse({
        job_id: "job1",
        profile: "default",
        runs: [
          {
            job_id: "job1",
            profile: "default",
            filename: "2026-06-07_09-00-00.md",
            started_at: "2026-06-07T09:00:00",
            status: "running",
            summary: "still running",
            size_bytes: 1,
          },
        ],
      }),
    ).toThrow();
  });

  it("keeps accepting passthrough fields on cron jobs", () => {
    const job = CronJob.parse({
      id: "job1",
      schedule: "0 9 * * *",
      enabled: true,
      last_run_at: null,
      next_run_at: null,
      custom_field: "kept",
    });

    expect((job as any).custom_field).toBe("kept");
  });
});

describe("AnalyticsResponse", () => {
  const totals = {
    total_input: 10,
    total_output: 5,
    total_tokens: 15,
    total_cache_read: 1,
    total_cache_write: 0,
    total_reasoning: 2,
    total_sessions: 1,
    total_api_calls: 3,
    avg_tokens_per_session: 15,
  };

  it("parses the enhanced analytics contract", () => {
    const parsed = AnalyticsResponse.parse({
      daily: [
        {
          day: "2026-06-07",
          input_tokens: 10,
          output_tokens: 5,
          cache_read_tokens: 1,
          cache_write_tokens: 0,
          reasoning_tokens: 2,
          sessions: 1,
          api_calls: 3,
        },
      ],
      by_model: [
        {
          model: "model-a",
          provider: "provider-a",
          input_tokens: 10,
          output_tokens: 5,
          cache_read_tokens: 1,
          cache_write_tokens: 0,
          reasoning_tokens: 2,
          sessions: 1,
          api_calls: 3,
        },
      ],
      top_sessions: [
        {
          session_id: "s1",
          title: "Session",
          model: "model-a",
          provider: "provider-a",
          started_at: 1,
          ended_at: null,
          input_tokens: 10,
          output_tokens: 5,
          cache_read_tokens: 1,
          cache_write_tokens: 0,
          reasoning_tokens: 2,
          api_calls: 3,
        },
      ],
      totals,
      comparison: { previous_totals: { ...totals, total_tokens: 5 } },
      period_days: 7,
      skills: {
        summary: {
          total_skill_loads: 0,
          total_skill_edits: 0,
          total_skill_actions: 0,
          distinct_skills_used: 0,
        },
        top_skills: [],
      },
    });

    expect(parsed.top_sessions[0]?.session_id).toBe("s1");
    expect(parsed.comparison.previous_totals.total_tokens).toBe(5);
  });

  it("falls back safely on older 1.0.x Core payloads missing top_sessions and derived totals", () => {
    const parsed = AnalyticsResponse.parse({
      daily: [
        {
          day: "2026-06-07",
          input_tokens: 100,
          output_tokens: 50,
          cache_read_tokens: 10,
          reasoning_tokens: 5,
          sessions: 2,
          api_calls: 4,
        },
      ],
      by_model: [
        {
          model: "deepseek-v4",
          input_tokens: 100,
          output_tokens: 50,
          estimated_cost: 0.02,
          sessions: 2,
          api_calls: 4,
        },
      ],
      totals: {
        total_input: 100,
        total_output: 50,
        total_cache_read: 10,
        total_reasoning: 5,
        total_sessions: 2,
        total_api_calls: 4,
      },
      comparison: { previous_totals: {} },
      period_days: 30,
      skills: {
        summary: {
          total_skill_loads: 0,
          total_skill_edits: 0,
          total_skill_actions: 0,
          distinct_skills_used: 0,
        },
        top_skills: [],
      },
    });

    expect(parsed.top_sessions).toEqual([]);
    expect(parsed.daily[0]?.cache_write_tokens).toBe(0);
    expect(parsed.by_model[0]).toMatchObject({
      model: "deepseek-v4",
      provider: "",
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
    });
    expect(parsed.totals).toMatchObject({
      total_input: 100,
      total_output: 50,
      total_tokens: 150,
      total_cache_write: 0,
      avg_tokens_per_session: 75,
    });
    expect(parsed.comparison.previous_totals).toMatchObject({
      total_input: 0,
      total_output: 0,
      total_tokens: 0,
      total_sessions: 0,
      avg_tokens_per_session: 0,
    });
  });

  it("coerces SQLite NULL sums on an empty window to numeric zeros", () => {
    const parsed = AnalyticsResponse.parse({
      daily: [],
      by_model: [],
      totals: {
        total_input: null,
        total_output: null,
        total_cache_read: null,
        total_reasoning: null,
        total_estimated_cost: 0,
        total_actual_cost: 0,
        total_sessions: 0,
        total_api_calls: null,
      },
      period_days: 7,
    });

    expect(parsed.top_sessions).toEqual([]);
    expect(parsed.totals).toMatchObject({
      total_input: 0,
      total_output: 0,
      total_tokens: 0,
      total_cache_read: 0,
      total_cache_write: 0,
      total_reasoning: 0,
      total_sessions: 0,
      total_api_calls: 0,
      avg_tokens_per_session: 0,
    });
  });

  it("still rejects structurally broken analytics payloads", () => {
    expect(() =>
      AnalyticsResponse.parse({
        daily: "not-an-array",
        by_model: [],
        totals: {},
        period_days: 7,
      }),
    ).toThrow();
    expect(() =>
      AnalyticsResponse.parse({
        daily: [],
        by_model: [{ model: "m", input_tokens: "oops" }],
        totals: {},
        period_days: 7,
      }),
    ).toThrow();
  });
});

describe("SessionCompressResult", () => {
  it("accepts current backend structured manual compression summaries", () => {
    const parsed = SessionCompressResult.parse({
      status: "compressed",
      removed: 0,
      before_messages: 0,
      after_messages: 0,
      before_tokens: 0,
      after_tokens: 0,
      summary: {
        noop: true,
        headline: "No changes from compression: 0 messages",
        token_line: "Approx request size: ~0 tokens (unchanged)",
        note: null,
      },
      usage: { total: 0, compressions: 0 },
    });

    expect(parsed.summary).toMatchObject({ noop: true });
  });

  it("keeps accepting older string summaries", () => {
    const parsed = SessionCompressResult.parse({
      status: "compressed",
      summary: "Compressed: 20 → 8 messages",
    });

    expect(parsed.summary).toBe("Compressed: 20 → 8 messages");
  });
});

describe("SessionSummary cwd (#216)", () => {
  const baseSession = {
    id: "20260613_000000_abcd",
    model: "claude-opus-4-8",
    title: "Demo",
    started_at: 1,
    ended_at: null,
    message_count: 2,
    input_tokens: 10,
    output_tokens: 20,
    estimated_cost_usd: null,
  };

  it("读取内核保存的数字归档状态", () => {
    for (const archived of [false, true, 0, 1]) {
      expect(SessionSummary.parse({ ...baseSession, archived }).archived).toBe(Boolean(archived));
    }
    expect(SessionSummary.safeParse({ ...baseSession, archived: 2 }).success).toBe(false);
  });

  it("carries the backend per-session cwd", () => {
    const parsed = SessionSummary.parse({ ...baseSession, cwd: "/Users/claw/project-a" });
    expect(parsed.cwd).toBe("/Users/claw/project-a");
  });

  it("accepts a null cwd for sessions with no explicit workspace", () => {
    const parsed = SessionSummary.parse({ ...baseSession, cwd: null });
    expect(parsed.cwd).toBeNull();
  });

  it("treats cwd as optional for older payloads", () => {
    const parsed = SessionSummary.parse(baseSession);
    expect(parsed.cwd).toBeUndefined();
  });

  it("preserves cwd through the /api/sessions list response", () => {
    const parsed = SessionsResponse.parse({
      sessions: [{ ...baseSession, cwd: "/Users/claw/project-b" }],
      total: 1,
      limit: 50,
      offset: 0,
    });
    expect(parsed.sessions[0]?.cwd).toBe("/Users/claw/project-b");
  });
});

describe("session branch contract", () => {
  const baseSession = {
    id: "branch-child",
    model: "deepseek-v4-pro",
    title: "分叉会话",
    started_at: 1,
    ended_at: null,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };

  it("preserves the Core parent session lineage", () => {
    const parsed = SessionSummary.parse({
      ...baseSession,
      parent_session_id: "branch-parent",
    });

    expect(parsed.parent_session_id).toBe("branch-parent");
  });

  it("accepts the runtime and stored ids returned by session.create", () => {
    const parsed = SessionCreateResult.parse({
      session_id: "runtime-child",
      stored_session_id: "branch-child",
      message_count: 2,
    });

    expect(parsed).toMatchObject({
      session_id: "runtime-child",
      stored_session_id: "branch-child",
      message_count: 2,
    });
  });
});

describe("OAuth schemas", () => {
  it("accepts loopback providers and start responses", async () => {
    const { OAuthProvider, OAuthStartResponse } = await import("./hermes-api");
    const provider = OAuthProvider.parse({
      id: "xai-oauth",
      name: "xAI Grok OAuth",
      flow: "loopback",
      status: { logged_in: false, source: null },
    });
    expect(provider.flow).toBe("loopback");
    expect(provider.status.source).toBeNull();

    const start = OAuthStartResponse.parse({
      session_id: "sid",
      flow: "loopback",
      auth_url: "https://example.test/authorize",
      expires_in: 900,
    });
    expect(start.flow).toBe("loopback");
  });
});

describe("FsListResponse schema", () => {
  it("parses the upstream /api/fs/list shape (isDirectory, no path/parent/home)", () => {
    const parsed = FsListResponse.parse({
      entries: [
        { name: "src", path: "/proj/src", isDirectory: true },
        { name: "README.md", path: "/proj/README.md", isDirectory: false },
      ],
    });
    // Normalized to the canonical `is_dir` regardless of wire field name.
    expect(parsed.entries[0].is_dir).toBe(true);
    expect(parsed.entries[1].is_dir).toBe(false);
    expect(parsed.path).toBeUndefined();
    expect(parsed.parent).toBeUndefined();
    expect(parsed.home).toBeUndefined();
  });

  it("surfaces upstream's HTTP-200 soft error", () => {
    const parsed = FsListResponse.parse({ entries: [], error: "EACCES" });
    expect(parsed.error).toBe("EACCES");
    expect(parsed.entries).toEqual([]);
  });

  it("still parses the legacy fork shape (is_dir + path/parent/home)", () => {
    const parsed = FsListResponse.parse({
      path: "/proj",
      parent: "/",
      home: "/home/u",
      entries: [{ name: "src", path: "/proj/src", is_dir: true }],
    });
    expect(parsed.entries[0].is_dir).toBe(true);
    expect(parsed.parent).toBe("/");
  });
});

describe("SearchResponse schema", () => {
  it("tolerates null role/model/source/started from the session-id-match branch", () => {
    const parsed = SearchResponse.parse({
      results: [
        {
          session_id: "s1",
          snippet: "Session ID: s1",
          role: null,
          source: null,
          model: null,
          session_started: null,
        },
      ],
    });
    // Null wire values normalize to undefined (Zod v3 `.optional()` would throw on null).
    expect(parsed.results[0].role).toBeUndefined();
    expect(parsed.results[0].model).toBeUndefined();
    expect(parsed.results[0].source).toBeUndefined();
    expect(parsed.results[0].session_started).toBeUndefined();
    expect(parsed.results[0].session_id).toBe("s1");
  });

  it("still accepts populated fields", () => {
    const parsed = SearchResponse.parse({
      results: [{ session_id: "s2", snippet: "hi", role: "user", model: "gpt", session_started: 123 }],
    });
    expect(parsed.results[0].model).toBe("gpt");
    expect(parsed.results[0].session_started).toBe(123);
  });
});

describe("StatusResponse schema", () => {
  it("parses an auth-gated /api/status that omits gateway_pid/gateway_health_url", () => {
    const parsed = StatusResponse.parse({
      version: "0.5.4",
      release_date: "2026-06-28",
      gateway_running: false,
      gateway_exit_reason: null,
      gateway_updated_at: null,
      active_sessions: 0,
    });
    expect(parsed.gateway_pid).toBeUndefined();
    expect(parsed.gateway_health_url).toBeUndefined();
    expect(parsed.gateway_running).toBe(false);
  });

  it("parses a loopback /api/status that includes them", () => {
    const parsed = StatusResponse.parse({
      version: "0.5.4",
      release_date: "2026-06-28",
      gateway_running: true,
      gateway_pid: 4321,
      gateway_health_url: "http://127.0.0.1:9120/health",
      gateway_exit_reason: null,
      gateway_updated_at: null,
      active_sessions: 2,
    });
    expect(parsed.gateway_pid).toBe(4321);
    expect(parsed.gateway_health_url).toContain("9120");
  });
});

describe("ProviderModelsListResult schema", () => {
  it("保留账号模型目录格式错误的原因", () => {
    const parsed = ProviderModelsListResult.parse({ ok: false, status_code: 200, error_kind: "protocol" });
    expect(parsed.error_kind).toBe("protocol");
  });

  it("parses a successful provider.models result", () => {
    const parsed = ProviderModelsListResult.parse({
      ok: true,
      models: ["qwen2.5-coder:7b", "llama3"],
      model_count: 2,
      status_code: 200,
      error: null,
      error_kind: null,
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.models).toEqual(["qwen2.5-coder:7b", "llama3"]);
    expect(parsed.model_count).toBe(2);
  });

  it("defaults optional fields so a bare {ok} envelope still parses", () => {
    const parsed = ProviderModelsListResult.parse({ ok: false });
    expect(parsed.models).toEqual([]);
    expect(parsed.model_count).toBe(0);
    expect(parsed.status_code).toBeNull();
    expect(parsed.error).toBeNull();
    expect(parsed.error_kind).toBeNull();
  });

  it("carries an auth failure as data", () => {
    const parsed = ProviderModelsListResult.parse({
      ok: false,
      models: [],
      status_code: 401,
      error: "API key rejected (HTTP 401)",
      error_kind: "auth",
    });
    expect(parsed.ok).toBe(false);
    expect(parsed.error_kind).toBe("auth");
  });
});

describe("MoaConfigResponse schema", () => {
  // 后端 normalize_moa_config 的真实返回形状：命名 presets + 顶层 flattened
  // 兼容视图。UI 只编辑 presets 视图，其余靠 passthrough 原样保留。
  const normalized = {
    default_preset: "default",
    active_preset: "",
    presets: {
      default: {
        enabled: true,
        reference_models: [
          { enabled: false, reasoning_effort: "low", provider: "openai-codex", model: "gpt-5.5" },
          { provider: "openrouter", model: "deepseek/deepseek-v4-pro" },
        ],
        aggregator: { provider: "openrouter", model: "anthropic/claude-opus-4.8" },
        reference_temperature: null,
        aggregator_temperature: null,
        max_tokens: 4096,
        reference_max_tokens: 600,
        fanout: "per_iteration",
      },
    },
    reference_models: [{ provider: "openai-codex", model: "gpt-5.5" }],
    aggregator: { provider: "openrouter", model: "anthropic/claude-opus-4.8" },
    max_tokens: 4096,
    enabled: true,
  };

  it("parses the backend-normalized shape and keeps UI-unedited fields via passthrough", () => {
    const parsed = MoaConfigResponse.parse(normalized);
    expect(parsed.default_preset).toBe("default");
    expect(parsed.presets.default.reference_models).toEqual(normalized.presets.default.reference_models);
    expect(parsed.presets.default.aggregator.model).toBe("anthropic/claude-opus-4.8");
    // passthrough：编辑器不渲染这些字段，但读取/回写时不能弄丢。
    expect(parsed.presets.default.reference_max_tokens).toBe(600);
    expect(parsed.presets.default.fanout).toBe("per_iteration");
    expect(parsed.reference_models).toEqual(normalized.reference_models);
  });

  it("defaults a missing active_preset to empty string", () => {
    const { active_preset: _omit, ...withoutActive } = normalized;
    const parsed = MoaConfigResponse.parse(withoutActive);
    expect(parsed.active_preset).toBe("");
  });

  it("parses the PUT echo carrying an ok flag", () => {
    const parsed = MoaConfigResponse.parse({ ok: true, ...normalized });
    expect(parsed.presets.default.max_tokens).toBe(4096);
  });

  it("parses real Core v1.0.3 /api/model/moa payloads omitting max_tokens", () => {
    const coreV103 = {
      default_preset: "default",
      active_preset: "",
      presets: {
        default: {
          enabled: true,
          reference_models: [
            { enabled: true, provider: "openrouter", model: "openai/gpt-5.4" },
            { enabled: true, provider: "openrouter", model: "deepseek/deepseek-v4-pro" },
          ],
          aggregator: { provider: "openrouter", model: "anthropic/claude-opus-4.8" },
          reference_temperature: null,
          aggregator_temperature: null,
          reference_timeout: null,
          degraded_reference_policy: "loud",
          fanout: "user_turn",
        },
        review: {
          enabled: true,
          reference_models: [{ enabled: true, provider: "openai-codex", model: "gpt-5.5" }],
          aggregator: { provider: "openrouter", model: "anthropic/claude-opus-4.8" },
          reference_temperature: 0.2,
          aggregator_temperature: 0.1,
          reference_timeout: 180,
          degraded_reference_policy: "silent",
          fanout: "every_n:3",
        },
      },
      reference_models: [{ enabled: true, provider: "openrouter", model: "openai/gpt-5.4" }],
      aggregator: { provider: "openrouter", model: "anthropic/claude-opus-4.8" },
      reference_timeout: null,
      degraded_reference_policy: "loud",
      fanout: "user_turn",
      enabled: true,
    };

    const parsed = MoaConfigResponse.parse(coreV103);
    expect(parsed.presets.default.max_tokens).toBeUndefined();
    expect(parsed.presets.default.reference_timeout).toBeNull();
    expect(parsed.presets.default.degraded_reference_policy).toBe("loud");
    expect(parsed.presets.default.fanout).toBe("user_turn");
    expect(parsed.presets.review.reference_timeout).toBe(180);
    expect(parsed.presets.review.degraded_reference_policy).toBe("silent");
  });
});

describe("OAuth PKCE protocol schemas", () => {
  it("preserves poll_interval on PKCE /start responses while staying compatible when omitted", () => {
    const withInterval = OAuthStartResponse.parse({
      session_id: "sid-pkce-1",
      flow: "pkce",
      auth_url: "https://accounts.example.com/oauth/authorize?state=abc",
      expires_in: 600,
      poll_interval: 3,
    });
    expect(withInterval).toMatchObject({
      session_id: "sid-pkce-1",
      flow: "pkce",
      poll_interval: 3,
    });

    const withoutInterval = OAuthStartResponse.parse({
      session_id: "sid-pkce-2",
      flow: "pkce",
      auth_url: "https://accounts.example.com/oauth/authorize?state=def",
      expires_in: 600,
    });
    expect(withoutInterval.flow).toBe("pkce");
  });

  it("preserves account_email and cancelled status on /poll and /submit responses", () => {
    const pollApproved = OAuthPollResponse.parse({
      session_id: "sid-pkce-1",
      status: "approved",
      error_message: null,
      expires_at: 1_800_000_000,
      account_email: "ultra@example.com",
    });
    expect(pollApproved).toMatchObject({
      status: "approved",
      account_email: "ultra@example.com",
    });

    const pollCancelled = OAuthPollResponse.parse({
      session_id: "sid-pkce-1",
      status: "cancelled",
      error_message: "OAuth session was cancelled.",
    });
    expect(pollCancelled.status).toBe("cancelled");

    const submitApproved = OAuthSubmitResponse.parse({
      ok: true,
      status: "approved",
      account_email: "ultra@example.com",
    });
    expect(submitApproved).toMatchObject({
      ok: true,
      status: "approved",
      account_email: "ultra@example.com",
    });

    const submitCancelled = OAuthSubmitResponse.parse({
      ok: false,
      status: "cancelled",
      message: "OAuth session was cancelled.",
    });
    expect(submitCancelled).toMatchObject({
      ok: false,
      status: "cancelled",
      message: "OAuth session was cancelled.",
    });
  });

  it("preserves email and account_email on OAuthProvider status", () => {
    const parsed = OAuthProvider.parse({
      id: "google-ai-ultra",
      name: "Google AI Ultra",
      flow: "pkce",
      status: {
        logged_in: true,
        account_email: "ultra@example.com",
        email: "ultra@example.com",
      },
    });
    expect(parsed.status).toMatchObject({
      logged_in: true,
      account_email: "ultra@example.com",
      email: "ultra@example.com",
    });
  });
});

describe("Slash catalog & single-message mutation schemas", () => {
  it("parses Core commands.catalog and slash.exec responses", () => {
    const catalog = CommandsCatalogResult.parse({
      pairs: [["/status", "Show status"]],
      canon: { "/compact": "/compress" },
      commands: { "/status": { desktop: null, slash_exec: true } },
      categories: [{ name: "Info", commands: [["/status", "Show status"]] }],
      plugin_commands: { audit: "Audit workspace" },
      skill_count: 3,
    });
    expect(catalog.categories[0]?.name).toBe("Info");
    expect(catalog.plugin_commands.audit).toBe("Audit workspace");

    // Core tui_gateway/command_discovery.py emits `categories[].pairs` (without `commands`).
    const realWireCatalog = CommandsCatalogResult.parse({
      pairs: [
        ["/swarm", "Show swarm status"],
        ["/zerg", "Coordinate parallel waves"],
        ["/swarm-it", "Swarm skill"],
      ],
      canon: { "/sw": "/swarm" },
      commands: {
        "/swarm": { desktop: null, argument_mode: "mixed" },
        "/zerg": { desktop: null, argument_mode: "mixed" },
      },
      categories: [
        {
          name: "Session",
          pairs: [
            ["/swarm", "Show swarm status"],
            ["/zerg", "Coordinate parallel waves"],
          ],
        },
      ],
      skills: { "/swarm-it": { usage: 0, origin: "bundled" } },
      skill_count: 1,
    });
    expect(realWireCatalog.categories[0]?.pairs).toEqual([
      ["/swarm", "Show swarm status"],
      ["/zerg", "Coordinate parallel waves"],
    ]);
    expect(realWireCatalog.canon["/sw"]).toBe("/swarm");

    const exec = SlashExecResult.parse({ output: "Session ok", warning: null });
    expect(exec.output).toBe("Session ok");
  });

  it("parses Core session.branch / session.edit / session.regenerate / session.undo responses", () => {
    expect(
      SessionBranchResult.parse({
        session_id: "gw-2",
        stored_session_id: "stored-2",
        title: "分支 1",
        parent: "stored-1",
        message_count: 4,
      }),
    ).toMatchObject({ stored_session_id: "stored-2", message_count: 4 });

    expect(
      SessionEditResult.parse({
        edited: true,
        turn_id: "t-1",
        original: { stored_session_id: "orig-1", title: "原对话", message_count: 6 },
      }),
    ).toMatchObject({ edited: true, original: { stored_session_id: "orig-1" } });

    expect(
      SessionRegenerateResult.parse({
        regenerated: true,
        removed: 2,
        text: "原问题",
      }),
    ).toMatchObject({ regenerated: true, removed: 2, text: "原问题" });

    expect(
      SessionUndoResult.parse({
        removed: 2,
        turns: 1,
        text: "被撤回的问题",
        undo_hint: { files: ["src/app.ts"], checkpoint_count: 1 },
      }),
    ).toMatchObject({ removed: 2, turns: 1, undo_hint: { files: ["src/app.ts"] } });
  });
});

describe("P0-4 pending memory & P0-2 approval/YOLO schemas (Core P-187)", () => {
  it("parses GET /api/memory with optional pending_count and degrades when absent", () => {
    expect(MemoryProvidersResponse.parse({ active: "", providers: [], builtin_files: {}, pending_count: 3 }).pending_count).toBe(3);
    expect(MemoryProvidersResponse.parse({ active: "", providers: [], builtin_files: {} }).pending_count).toBeUndefined();
  });

  it("parses GET /api/memory/pending and approve/discard responses", () => {
    const pending = MemoryPendingResponse.parse({
      write_approval: true,
      items: [
        {
          id: "deadbeef",
          origin: "background_review",
          target: "memory",
          action: "patch",
          created_at: 1735000000,
          summary: "Update preference",
          stale: false,
          unpinned: false,
          operations: [
            {
              action: "patch",
              target: "memory",
              before: "old line",
              after: "new line",
              old_text: "old",
              new_text: "new",
              pinned: true,
              stale: false,
            },
          ],
        },
      ],
    });
    expect(pending.write_approval).toBe(true);
    expect(pending.items[0]?.operations[0]).toMatchObject({
      action: "patch",
      target: "memory",
      before: "old line",
      after: "new line",
    });

    const actionRes = MemoryPendingActionResponse.parse({
      ok: false,
      applied: 1,
      failed: [{ id: "deadbeef", error: "stale" }],
      warnings: ["cron_warning"],
      remaining: 1,
    });
    expect(actionRes.applied).toBe(1);
    expect(actionRes.failed[0]).toEqual({ id: "deadbeef", error: "stale" });
    expect(actionRes.remaining).toBe(1);
  });

  it("parses P0-2 approval payload extensions, approval.save_rule, session.resume info.yolo, and config.set yolo", () => {
    const diff = ApprovalFileDiff.parse({ path: "~/.zshrc", diff: "+export A=1", partial: true });
    expect(diff.partial).toBe(true);

    const boundary = ApprovalBoundary.parse({
      host: "tool_host",
      availability: "verified",
      mounts: { scope: "listed", source: "configured", paths: ["/workspace"], host_access: false },
      network: { policy: "off", source: "configured" },
    });
    expect(boundary.mounts.paths).toEqual(["/workspace"]);

    const proposal = ApprovalRuleProposal.parse({
      kind: "command_patterns",
      scope: "profile",
      pattern_keys: ["rm_recursive"],
    });
    expect(proposal.pattern_keys).toEqual(["rm_recursive"]);

    const event = parseGatewayEvent({
      type: "approval.request",
      session_id: "s1",
      payload: {
        request_id: "r1",
        command: "rm -rf tmp",
        file_diff: diff,
        runs_on: "docker",
        boundary,
        why: "Matched `rm_recursive`",
        rule_proposal: proposal,
      },
    });
    expect(event.type).toBe("approval.request");

    for (const status of [
      "saved",
      "already_covered",
      "already_saved",
      "pending",
      "unknown",
      "not_allowed",
      "profile_gone",
      "not_saved",
    ] as const) {
      expect(ApprovalSaveRuleResult.parse({ status }).status).toBe(status);
    }

    expect(SessionYoloConfigResult.parse({ key: "yolo", value: "1", scope: "session" })).toEqual({
      key: "yolo",
      value: "1",
      scope: "session",
    });

    const resumed = SessionResumeResult.parse({
      session_id: "gw-1",
      info: { yolo: true, swarm_mode: "swarm" },
    });
    expect(resumed.info?.yolo).toBe(true);
    expect(resumed.info?.swarm_mode).toBe("swarm");

    expect(SessionSwarmMode.parse("zerg")).toBe("zerg");
    expect(
      SessionSwarmModeConfigResult.parse({
        key: "swarm_mode",
        value: "zerg",
        scope: "session",
      }),
    ).toEqual({
      key: "swarm_mode",
      value: "zerg",
      scope: "session",
    });
    expect(
      SubagentInterruptAllResult.parse({
        interrupted: 2,
        total: 3,
        subagent_ids: ["sub-1", "sub-2"],
      }),
    ).toEqual({
      interrupted: 2,
      total: 3,
      subagent_ids: ["sub-1", "sub-2"],
    });
  });
});

describe("SessionUsageResult live telemetry fields", () => {
  it("parses avg_tps, avg_latency_s, and cache_hit_pct from Core session.usage payloads", () => {
    const parsed = SessionUsageResult.parse({
      model: "huihui-qwen4-35b-a3b",
      input: 64_200,
      output: 7_400,
      total: 71_600,
      cache_read: 53_928,
      context_used: 47_100,
      context_max: 262_000,
      context_percent: 18,
      avg_tps: 315.4,
      avg_latency_s: 1.2,
      cache_hit_pct: 84,
    });

    expect(parsed.avg_tps).toBe(315.4);
    expect(parsed.avg_latency_s).toBe(1.2);
    expect(parsed.cache_hit_pct).toBe(84);
  });

  it("normalizes null or omitted telemetry fields to undefined on both SessionUsageResult and GatewayMessageUsage", () => {
    const withNulls = SessionUsageResult.parse({
      total: 1000,
      avg_tps: null,
      avg_latency_s: null,
      cache_hit_pct: null,
    });
    expect(withNulls.avg_tps).toBeUndefined();
    expect(withNulls.avg_latency_s).toBeUndefined();
    expect(withNulls.cache_hit_pct).toBeUndefined();

    const omitted = SessionUsageResult.parse({ total: 1000 });
    expect(omitted.avg_tps).toBeUndefined();
    expect(omitted.avg_latency_s).toBeUndefined();
    expect(omitted.cache_hit_pct).toBeUndefined();

    const msgUsage = GatewayMessageUsage.parse({
      total: 2000,
      avg_tps: 182.5,
      avg_latency_s: 0.9,
      cache_hit_pct: 72,
    });
    expect(msgUsage.avg_tps).toBe(182.5);
    expect(msgUsage.avg_latency_s).toBe(0.9);
    expect(msgUsage.cache_hit_pct).toBe(72);
  });
});

describe("ConfigUpdateRequest schema", () => {
  it("wraps config payload under { config } for PUT /api/config", () => {
    expect(
      ConfigUpdateRequest.parse({
        config: { model: "qwen", approval: { mode: "manual" } },
      }),
    ).toEqual({
      config: { model: "qwen", approval: { mode: "manual" } },
    });
  });
});

describe("H192 route-guard-v1 protocol schemas", () => {
  const sampleRoute = {
    model: "qwen3:32b",
    provider: "custom:strata",
    provider_label: "Strata",
    base_url: "http://127.0.0.1:8080/v1",
    api_mode: "chat_completions",
    source: "session_pick" as const,
    revision: 7,
    token: "rt1:abcdef0123456789abcdef0123456789",
    pending: {
      model: "claude-sonnet-4-6",
      provider: "anthropic",
      token: "rt1:11111111111111111111111111111111",
      state: "queued" as const,
    },
    conflict: {
      dropped_model: "old-model",
      dropped_provider: "custom:deleted",
      reason: "provider_not_routable",
    },
  };

  it("parses RouteView, PendingRouteView, ExecutedRoute, FallbackFrom, and SessionInfo", () => {
    expect(RouteView.parse(sampleRoute)).toMatchObject({
      model: "qwen3:32b",
      provider: "custom:strata",
      source: "session_pick",
      revision: 7,
      token: sampleRoute.token,
      pending: { model: "claude-sonnet-4-6", state: "queued" },
      conflict: { dropped_model: "old-model", reason: "provider_not_routable" },
    });
    expect(PendingRouteView.parse(sampleRoute.pending)).toEqual(sampleRoute.pending);
    expect(
      ExecutedRoute.parse({
        model: "fallback-mini",
        provider: "openrouter",
        base_url: null,
        api_mode: "chat_completions",
      }),
    ).toEqual({
      model: "fallback-mini",
      provider: "openrouter",
      base_url: undefined,
      api_mode: "chat_completions",
    });
    expect(FallbackFrom.parse({ model: "qwen3:32b", provider: "custom:strata" })).toEqual({
      model: "qwen3:32b",
      provider: "custom:strata",
    });
    expect(SessionInfo.parse({ model: "qwen3:32b", provider: "custom:strata", route: sampleRoute }).route).toMatchObject({
      token: sampleRoute.token,
    });
  });

  it("accepts route/status/expected_route across SessionDetail, SessionCreateResult, SessionResumeResult, SessionUsageResult, ConfigSetResult, PromptSubmitParams", () => {
    expect(
      SessionDetail.parse({
        id: "s1",
        model: "qwen3:32b",
        title: "H192",
        started_at: 1,
        ended_at: null,
        message_count: 2,
        input_tokens: 10,
        output_tokens: 20,
        estimated_cost_usd: null,
        route: sampleRoute,
      }).route?.token,
    ).toBe(sampleRoute.token);
    expect(SessionCreateResult.parse({ session_id: "s1", info: { route: sampleRoute } }).info?.route?.token).toBe(sampleRoute.token);
    expect(SessionResumeResult.parse({ session_id: "s1", info: { route: sampleRoute } }).info?.route?.token).toBe(sampleRoute.token);
    expect(SessionUsageResult.parse({ model: "qwen3:32b", route: sampleRoute }).route?.token).toBe(sampleRoute.token);
    expect(
      ConfigSetResult.parse({ key: "model", value: "qwen3:32b", status: "deferred", deferred: true, route: sampleRoute }),
    ).toMatchObject({ status: "deferred", deferred: true, route: { token: sampleRoute.token } });
    expect(
      ({ session_id: "s1", text: "hi", expected_route: sampleRoute.token } satisfies PromptSubmitParams).expected_route,
    ).toBe(sampleRoute.token);
    expect(
      SessionMutateResult.parse({ session_id: "s1", operation: "rewind", rewound_count: 4 }).rewound_count,
    ).toBe(4);
  });

  it("parses route-guard-v1 GatewayKnownEvent variants strictly (not raw fallback) without injecting absent optional keys", () => {
    const infoEv = GatewayKnownEvent.parse({
      type: "session.info",
      session_id: "s1",
      payload: { route: sampleRoute },
    });
    expect(infoEv.type).toBe("session.info");
    if (infoEv.type === "session.info") {
      expect(infoEv.payload?.route?.token).toBe(sampleRoute.token);
    }

    const updatedEv = GatewayKnownEvent.parse({
      type: "session.updated",
      session_id: "s1",
      payload: { operation: "model", status: "deferred", route: sampleRoute },
    });
    expect(updatedEv.type).toBe("session.updated");
    if (updatedEv.type === "session.updated") {
      expect(updatedEv.payload?.status).toBe("deferred");
      expect(updatedEv.payload?.route?.pending?.token).toBe(sampleRoute.pending.token);
    }

    const completeEv = GatewayKnownEvent.parse({
      type: "message.complete",
      session_id: "s1",
      payload: {
        text: "ok",
        executed_route: { model: "fallback-mini", provider: "openrouter" },
        fallback_from: { model: "qwen3:32b", provider: "custom:strata" },
      },
    });
    expect(completeEv.type).toBe("message.complete");
    if (completeEv.type === "message.complete") {
      expect(completeEv.payload?.executed_route).toEqual({
        model: "fallback-mini",
        provider: "openrouter",
      });
      expect(completeEv.payload?.fallback_from).toEqual({
        model: "qwen3:32b",
        provider: "custom:strata",
      });
    }

    const plainComplete = GatewayKnownEvent.parse({
      type: "message.complete",
      session_id: "s1",
      payload: { text: "plain" },
    });
    expect(plainComplete.payload).toEqual({ text: "plain" });

    const failedEv = GatewayKnownEvent.parse({
      type: "turn.failed",
      session_id: "s1",
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-claim-1",
        admission_id: "adm-claim-1",
        route: sampleRoute,
      },
    });
    expect(failedEv.type).toBe("turn.failed");
    if (failedEv.type === "turn.failed") {
      expect(failedEv.payload?.code).toBe(4009);
      expect(failedEv.payload?.reason).toBe("route_mismatch");
      expect(failedEv.payload?.route?.token).toBe(sampleRoute.token);
    }
    expect(parseGatewayEvent({ type: "turn.failed", session_id: "s1", payload: { code: 4009, route: sampleRoute } }).type).toBe("turn.failed");
  });
});

describe("H220 / H229 session client_kind, unread, sessions.changed & active_list schemas", () => {
  const baseSession = {
    id: "sess-mobile-1",
    model: "gemini-4-neon",
    title: "Mobile session",
    started_at: 1700000000,
    ended_at: null,
    message_count: 2,
    input_tokens: 10,
    output_tokens: 20,
    estimated_cost_usd: null,
  };

  it("parses optional initiated_client_kind, last_client_kind, unread, and last_read_at while staying backward-compatible with old Core", () => {
    const mobile = SessionSummary.parse({
      ...baseSession,
      initiated_client_kind: "mobile",
      last_client_kind: "desktop",
      unread: true,
      last_read_at: 0,
    });
    expect(mobile.initiated_client_kind).toBe("mobile");
    expect(mobile.last_client_kind).toBe("desktop");
    expect(mobile.unread).toBe(true);
    expect(mobile.last_read_at).toBe(0);

    const detail = SessionDetail.parse({
      ...baseSession,
      initiated_client_kind: "mobile",
      last_client_kind: "mobile",
      unread: false,
      last_read_at: 1700000500,
    });
    expect(detail.initiated_client_kind).toBe("mobile");
    expect(detail.last_client_kind).toBe("mobile");
    expect(detail.unread).toBe(false);

    // Old Core (cn.16) omits all new optional fields cleanly
    const legacy = SessionSummary.parse(baseSession);
    expect(legacy.initiated_client_kind).toBeUndefined();
    expect(legacy.last_client_kind).toBeUndefined();
    expect(legacy.unread).toBeUndefined();
    expect(legacy.last_read_at).toBeUndefined();

    // Null or unknown future client_kind never crashes parse
    const future = SessionSummary.parse({
      ...baseSession,
      initiated_client_kind: null,
      last_client_kind: "watch",
      last_read_at: null,
    });
    expect(future.initiated_client_kind).toBeUndefined();
    expect(future.last_client_kind).toBe("watch");
    expect(future.last_read_at).toBeNull();
  });

  it("parses optional client_kind on SessionMessage and omits it cleanly on legacy messages", () => {
    const mobileMsg = SessionMessage.parse({
      id: 1,
      session_id: "sess-mobile-1",
      role: "user",
      content: "从手机发来的指令",
      timestamp: 1700000100,
      client_kind: "mobile",
    });
    expect(mobileMsg.client_kind).toBe("mobile");

    const legacyMsg = SessionMessage.parse({
      id: 2,
      session_id: "sess-mobile-1",
      role: "user",
      content: "老内核消息",
      timestamp: 1700000200,
    });
    expect(legacyMsg.client_kind).toBeUndefined();
  });

  it("parses sessions.changed GatewayKnownEvent with both structured deltas and legacy empty payload", () => {
    const structured = GatewayKnownEvent.parse({
      type: "sessions.changed",
      payload: {
        profiles: ["default", "work"],
        changes: [
          { profile: "default", seq: 12, session_ids: ["s1"], deleted_ids: ["s2"], full_refresh: false },
          { profile: "work", seq: 4, full_refresh: true },
        ],
        broadcast_id: "epoch-1:9",
      },
    });
    expect(structured.type).toBe("sessions.changed");
    if (structured.type === "sessions.changed") {
      expect(structured.payload?.profiles).toEqual(["default", "work"]);
      expect(structured.payload?.changes?.[0]?.seq).toBe(12);
    }

    const legacyEmpty = GatewayKnownEvent.parse({
      type: "sessions.changed",
      payload: {},
    });
    expect(legacyEmpty.type).toBe("sessions.changed");
  });

  it("parses SessionActiveListResult", () => {
    const parsed = SessionActiveListResult.parse({
      sessions: [
        { id: "s1", session_key: "s1", status: "working", source: "feishu", title: "飞书会话" },
        { id: "s2", session_key: "s2", status: "waiting", source: "wechat" },
      ],
    });
    expect(parsed.sessions).toHaveLength(2);
    expect(parsed.sessions[1]?.status).toBe("waiting");
  });
});
