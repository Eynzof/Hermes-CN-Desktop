import { describe, expect, it } from "vitest";
import {
  buildCommunityDoctorModel,
  buildRedactedDiagnosticsSummary,
  isConfigIssuesUnsupportedError,
  normalizeConfigIssuesResponse,
  redactDiagnosticText,
  redactLocalPath,
  redactYamlForPreview,
  resolveConfigIssueTarget,
  type CommunityDoctorInputs,
} from "./community-doctor";

function makeHealthyInputs(overrides: Partial<CommunityDoctorInputs> = {}): CommunityDoctorInputs {
  return {
    platform: "tauri",
    connectionMode: "managed",
    activeProfile: "default",
    desktopVersion: "1.0.8",
    status: {
      version: "1.0.3",
      release_date: "2026-12-30",
      hermes_home: "/Users/alice/.hermes",
      config_path: "/Users/alice/.hermes/config.yaml",
      env_path: "/Users/alice/.hermes/.env",
      config_version: 2,
      latest_config_version: 2,
      gateway_running: true,
      gateway_pid: 48210,
      gateway_health_url: "http://127.0.0.1:9120/api/health",
      gateway_state: "running",
      gateway_exit_reason: null,
      gateway_updated_at: "2026-12-31T01:00:00Z",
      active_sessions: 3,
      active_agents: 1,
    },
    statusError: false,
    dashboardOrigin: "http://127.0.0.1:9120",
    gwConnection: "open",
    configIssuesState: { kind: "ready", issues: [] },
    config: {
      model: { default: "deepseek-chat", provider: "deepseek" },
      providers: { deepseek: { api_key: "sk-live-secret-1234567890" } },
    },
    modelInfo: {
      model: "deepseek-chat",
      provider: "deepseek",
      effective_context_length: 128000,
    },
    modelInfoError: false,
    lastUsedModel: {
      model: "deepseek-chat",
      provider: "deepseek",
      providerName: "DeepSeek",
      contextWindow: 128000,
    },
    env: {
      DEEPSEEK_API_KEY: {
        redacted_value: "***",
        is_set: true,
        category: "provider",
        description: "DeepSeek API Key",
        tools: [],
        url: "",
        advanced: false,
        is_password: true,
      },
    },
    envError: false,
    oauthProviders: [],
    skills: [
      { name: "git-helper", description: "Git", category: "dev", enabled: true },
      { name: "notes", description: "Notes", category: "life", enabled: false },
    ],
    skillsError: false,
    mcpSummary: { total: 2, enabled: 1 },
    mcpError: false,
    networkProxy: {
      desktopSupported: true,
      desktopLoading: false,
      desktopError: null,
      configCorrupt: false,
      restartRequired: false,
      desktopStatus: {
        config: {
          schemaVersion: 1,
          mode: "system",
          manual: { scheme: "http", host: "127.0.0.1", port: 7890, credentialRef: null },
          bypass: [],
        },
        savedVersion: 1,
        desktopVersion: 1,
        system: { source: "macos", configured: false, scheme: null, pacOrComplex: false },
        conflicts: [],
        managed: true,
        gatewayRunning: true,
        gatewayVersion: 1,
        gatewayRestartRequired: false,
        gatewayError: null,
        excludedTransports: [],
      },
      coreState: {
        kind: "ready",
        data: {
          managedVersion: "1",
          mode: "system",
          effectiveScheme: null,
          stackCapabilities: {
            httpx: ["http", "https", "socks5"],
            requests: ["http", "https"],
            ddgs: ["http", "https"],
            aiohttp: [],
            mcpHttp: ["http", "https"],
          },
          conflicts: [],
          loopbackEnforced: true,
        },
      },
      desktopTestResults: [],
      coreProbeResults: {},
    },
    communityEnabled: true,
    remoteConfig: {
      channel: "stable",
      revision: "2026.12.31-r1",
      manifestVerified: true,
      lastFetchedAt: 1798681000000,
      lastError: null,
      refreshing: false,
    },
    skillsHubSources: {
      sources: [{ id: "cn-registry", label: "中文社区技能源", available: true, revoked: [] }],
      installed: {},
      index_available: true,
      featured: [],
    },
    skillsHubError: false,
    environmentCheck: {
      generatedAtMs: 1798681000000,
      platform: "macos",
      arch: "aarch64",
      runtimeRoot: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime",
      hermesHome: "/Users/alice/.hermes",
      currentProfile: "default",
      items: [
        {
          id: "runtime-root",
          category: "core",
          label: "Runtime 根目录",
          status: "ok",
          required: true,
          summary: "runtime 根目录可写",
          path: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime",
        },
        {
          id: "hermes-home",
          category: "core",
          label: "HERMES_HOME",
          status: "ok",
          required: true,
          summary: "HERMES_HOME 可写",
          path: "/Users/alice/.hermes",
        },
        {
          id: "gateway-runtime-dir",
          category: "core",
          label: "Gateway runtime 目录",
          status: "ok",
          required: true,
          summary: "Gateway runtime 目录可写",
        },
        {
          id: "runtime-executable",
          category: "runtime",
          label: "Runtime 可执行文件",
          status: "ok",
          required: true,
          summary: "runtime 可执行文件存在",
          version: "1.0.3 / cn.18",
        },
        {
          id: "git",
          category: "tools",
          label: "Git",
          status: "ok",
          required: false,
          summary: "Git 可用",
          version: "git version 2.47.0",
        },
        {
          id: "node",
          category: "tools",
          label: "Node.js",
          status: "ok",
          required: false,
          summary: "Node.js 可用",
          version: "v22.14.0",
        },
        {
          id: "ripgrep",
          category: "tools",
          label: "ripgrep (rg)",
          status: "ok",
          required: false,
          summary: "ripgrep 可用",
          version: "14.1.1",
        },
      ],
    },
    environmentError: false,
    runtimeInfo: {
      mode: "managed",
      packaged: true,
      platform: "macos",
      arch: "arm64",
      runtimeRoot: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime",
      currentRecordPath: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime/current.json",
      versionsDir: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime/versions",
      downloadsDir: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime/downloads",
      gatewayRuntimeDir: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime/gateway",
      updatesConfigured: true,
      current: {
        schemaVersion: 2,
        runtimeVersion: "1.0.3-cn.18",
        kernelVersion: "1.0.3",
        runtimeFlavor: "cn",
        runtimeRevision: 18,
        platform: "macos",
        arch: "arm64",
        path: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime",
        executablePath: "/Users/alice/Library/Application Support/cn.org.hermesagent.desktop/runtime/hermes",
        installedAt: "2026-12-30T00:00:00Z",
        source: "bundled",
      },
      process: {
        pid: 48210,
        apiBaseUrl: "http://127.0.0.1:9120",
        gatewayUrl: "ws://127.0.0.1:9120/api/ws",
        hermesHome: "/Users/alice/.hermes",
        hermesHomeBase: "/Users/alice/.hermes",
        currentProfile: "default",
        ownsProcess: true,
        commandArgs: [],
        sessionTokenPresent: true,
        gatewayWsRelayActive: false,
      },
    },
    storageEstimate: {
      usageBytes: 24 * 1024 * 1024,
      quotaBytes: 20 * 1024 * 1024 * 1024,
    },
    versionCheckState: { kind: "ok", backendVersion: "1.0.3" },
    probeStates: {},
    ...overrides,
  };
}

describe("community-doctor config issues normalization & graceful degradation", () => {
  it("parses legacy cn.18 { severity, message, hint } items without field_path or line", () => {
    const parsed = normalizeConfigIssuesResponse({
      issues: [
        {
          severity: "error",
          message: "custom_providers 中缺少 base_url",
          hint: "请在模型配置页补齐接口地址",
        },
        {
          severity: "warn",
          message: "旧版参数已废弃",
        },
      ],
    });

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      id: "issue-0",
      severity: "error",
      message: "custom_providers 中缺少 base_url",
      hint: "请在模型配置页补齐接口地址",
      fieldPath: undefined,
      line: undefined,
      code: undefined,
    });
    expect(parsed[1]?.severity).toBe("warning");
  });

  it("parses extended H303-304-core items including field_path and line", () => {
    const parsed = normalizeConfigIssuesResponse({
      issues: [
        {
          severity: "error",
          message: "自定义服务商字段拼写错误：baseUrl",
          hint: "请改为 base_url",
          field_path: "custom_providers[0].base_url",
          line: 22,
          code: "unknown_key",
        },
      ],
    });

    expect(parsed[0]).toMatchObject({
      severity: "error",
      fieldPath: "custom_providers[0].base_url",
      line: 22,
      code: "unknown_key",
    });

    const nullableParsed = normalizeConfigIssuesResponse({
      issues: [
        {
          severity: "error",
          message: "agent.max_turns 必须为正整数",
          hint: "请修改为大于 0 的整数",
          field_path: "agent.max_turns",
          line: 7,
        },
        {
          severity: "warning",
          message: "缺少行号与字段路径的告警",
          hint: "可在高级参数核对",
          field_path: null,
          line: null,
        },
      ],
    });
    expect(nullableParsed[0]).toMatchObject({
      fieldPath: "agent.max_turns",
      line: 7,
    });
    expect(nullableParsed[1]?.fieldPath).toBeUndefined();
    expect(nullableParsed[1]?.line).toBeUndefined();
  });

  it("detects 404/405/501 as unsupported route errors for older kernels", () => {
    expect(isConfigIssuesUnsupportedError(new Error("HTTP 404: Not Found"))).toBe(true);
    expect(isConfigIssuesUnsupportedError(new Error("HTTP 405: Method Not Allowed"))).toBe(true);
    expect(isConfigIssuesUnsupportedError(new Error("HTTP 501: Not Implemented"))).toBe(true);
    expect(isConfigIssuesUnsupportedError(new Error("HTTP 500: Internal Server Error"))).toBe(false);
  });

  it("maps config issues to the most specific settings route", () => {
    expect(resolveConfigIssueTarget({
      id: "1",
      severity: "error",
      message: "缺少 base_url",
      fieldPath: "custom_providers[0].base_url",
    })).toEqual({ path: "/models", label: "前往模型配置修复" });

    expect(resolveConfigIssueTarget({
      id: "2",
      severity: "warning",
      message: "TTS 语音配置无效",
      fieldPath: "voice.tts.provider",
    })).toEqual({ path: "/voice", label: "前往语音配置修复" });

    expect(resolveConfigIssueTarget({
      id: "3",
      severity: "warning",
      message: "未知配置项 foo_bar",
    })).toEqual({ path: "/config", label: "前往高级参数修复" });
  });
});

describe("community-doctor 4-group synthesis & redlines", () => {
  it("produces 4 desktop groups with all checks healthy and zero security audit items", () => {
    const model = buildCommunityDoctorModel(makeHealthyInputs());

    expect(model.groups.map((g) => g.id)).toEqual(["runtime", "network", "local", "config"]);
    expect(model.overallTone).toBe("ok");
    expect(model.counts.err).toBe(0);
    expect(model.counts.warn).toBe(0);
    expect(model.counts.ok).toBe(model.checks.length);

    const allText = JSON.stringify(model);
    expect(allText).not.toContain("安全审计");
    expect(allText).not.toMatch(/(?<![A-Za-z])IM(?![A-Za-z])/);
  });

  it("surfaces config and proxy errors first when issues exist", () => {
    const inputs = makeHealthyInputs({
      configIssuesState: {
        kind: "ready",
        issues: [
          {
            id: "i-1",
            severity: "error",
            message: "自定义服务商缺少 base_url（误写为 baseUrl）",
            hint: "改为 base_url 后保存",
            fieldPath: "custom_providers[0].base_url",
            line: 22,
          },
        ],
      },
      networkProxy: {
        ...makeHealthyInputs().networkProxy,
        desktopStatus: {
          ...makeHealthyInputs().networkProxy.desktopStatus!,
          config: {
            schemaVersion: 1,
            mode: "manual",
            manual: { scheme: "http", host: "127.0.0.1", port: 7897, credentialRef: null },
            bypass: [],
          },
        },
        desktopTestResults: [
          { target: "duckduckgo", status: "proxy_unreachable", elapsedMs: 3000, route: "proxy" },
        ],
      },
    });

    const model = buildCommunityDoctorModel(inputs);

    expect(model.overallTone).toBe("err");
    expect(model.counts.err).toBe(2);
    expect(model.groups[0]?.id).toBe("config");
    expect(model.groups[1]?.id).toBe("network");

    const configCheck = model.checks.find((c) => c.id === "config-issues");
    expect(configCheck?.status).toBe("err");
    expect(configCheck?.configIssues).toHaveLength(1);
    expect(configCheck?.configIssues?.[0]?.line).toBe(22);
    expect(configCheck?.actions.some((a) => a.id === "navigate" && a.route === "/models")).toBe(true);
    expect(configCheck?.actions.some((a) => a.id === "view-config")).toBe(true);
    expect(configCheck?.actions.some((a) => a.id === "open-config-dir")).toBe(true);
    // Must NEVER expose fake YAML auto-rewrite button
    expect(configCheck?.actions.some((a) => a.label.includes("一键修正"))).toBe(false);

    const proxyCheck = model.checks.find((c) => c.id === "proxy-loopback");
    expect(proxyCheck?.status).toBe("err");
    expect(proxyCheck?.actions.some((a) => a.route === "/connection#network-proxy")).toBe(true);
    expect(proxyCheck?.actions.some((a) => a.id === "reset-proxy-system")).toBe(true);
  });

  it("hides desktop-only folder and backup actions in pure browser web mode", () => {
    const model = buildCommunityDoctorModel(
      makeHealthyInputs({
        platform: "web",
        environmentCheck: undefined,
        runtimeInfo: undefined,
        networkProxy: {
          ...makeHealthyInputs().networkProxy,
          desktopSupported: false,
          desktopStatus: null,
        },
      }),
    );

    const actionIds = model.checks.flatMap((c) => c.actions.map((a) => a.id));
    expect(actionIds).not.toContain("open-config-dir");
    expect(actionIds).not.toContain("open-home-dir");

    const storageCheck = model.checks.find((c) => c.id === "data-dir-storage");
    expect(storageCheck?.actions.some((a) => a.route === "/backup")).toBe(false);
    expect(storageCheck?.actions.some((a) => a.route === "/logs")).toBe(true);
  });
});

describe("strict diagnostic redaction", () => {
  it("redacts macOS, Linux, and Windows user home paths", () => {
    expect(redactLocalPath("/Users/enzo/.hermes/config.yaml")).toBe("~/.hermes/config.yaml");
    expect(redactLocalPath("/home/alice/.hermes/state.db")).toBe("~/.hermes/state.db");
    expect(redactLocalPath("C:\\Users\\Bob\\AppData\\Roaming\\Hermes\\config.yaml")).toBe(
      "~\\AppData\\Roaming\\Hermes\\config.yaml",
    );
  });

  it("strips API keys, bearer tokens, basic-auth URLs, and private paths from diagnostic text", () => {
    const raw = [
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
      "OPENAI_API_KEY=sk-proj-abc1234567890SECRETVALUE",
      "ANTHROPIC_API_KEY: sk-ant-api03-verysecretkeyvalue12345",
      "proxy: https://admin:supersecret@proxy.example.com:8080",
      "path: /Users/enzo/private/project/config.yaml",
      "token=ghp_1234567890abcdefghijklmnopqrstuvwxyz",
    ].join("\n");

    const clean = redactDiagnosticText(raw);
    expect(clean).not.toContain("eyJhbGci");
    expect(clean).not.toContain("sk-proj-");
    expect(clean).not.toContain("sk-ant-");
    expect(clean).not.toContain("supersecret");
    expect(clean).not.toContain("/Users/enzo");
    expect(clean).not.toContain("ghp_1234567890");
    expect(clean).toContain("~/private/project/config.yaml");
    expect(clean).toContain("[已脱敏]");
  });

  it("masks secret fields in read-only YAML preview", () => {
    const yaml = [
      "model:",
      "  default: deepseek-chat",
      "  api_key: sk-secret-1234567890abcdef",
      "providers:",
      "  custom:",
      "    token: my-private-token",
      "    base_url: https://api.deepseek.com/v1",
    ].join("\n");

    const preview = redactYamlForPreview(yaml);
    expect(preview).not.toContain("sk-secret-1234567890abcdef");
    expect(preview).not.toContain("my-private-token");
    expect(preview).toContain("base_url: https://api.deepseek.com/v1");
    expect(preview).toContain("[已脱敏]");
  });

  it("generates a clean redacted diagnostics summary with zero secrets or raw home paths", () => {
    const inputs = makeHealthyInputs({
      status: {
        ...makeHealthyInputs().status!,
        hermes_home: "/Users/secretuser/.hermes",
        config_path: "/Users/secretuser/.hermes/config.yaml",
      },
      configIssuesState: {
        kind: "ready",
        issues: [
          {
            id: "i-1",
            severity: "error",
            message: "Key sk-proj-99999999999999999999 failed at /Users/secretuser/.hermes/config.yaml",
            fieldPath: "providers.openai.api_key",
            line: 14,
          },
        ],
      },
    });
    const model = buildCommunityDoctorModel(inputs);
    const summary = buildRedactedDiagnosticsSummary({
      model,
      profile: "default",
      desktopVersion: "1.0.8",
      coreVersion: "1.0.3",
      hostLabel: "macos arm64",
      generatedAtIso: "2026-12-31T01:45:00.000Z",
    });

    expect(summary).toContain("Hermes Agent 中文社区桌面版 · 脱敏诊断摘要");
    expect(summary).not.toContain("secretuser");
    expect(summary).not.toContain("sk-proj-");
    expect(summary).not.toContain("安全审计");
    expect(summary).toContain("~/.hermes/config.yaml");
    expect(summary).toContain("providers.openai.api_key");
    expect(summary).toContain("第 14 行");
  });
});
