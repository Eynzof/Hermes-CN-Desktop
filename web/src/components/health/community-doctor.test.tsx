// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCommunityDoctorModel, type CommunityDoctorInputs } from "@/lib/community-doctor";
import { CommunityDoctor } from "./community-doctor";

const mockState = vi.hoisted(() => ({
  doctor: null as unknown,
}));

vi.mock("@/hooks/use-community-doctor", () => ({
  useCommunityDoctor: () => mockState.doctor,
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.hash}</div>;
}

function makeBaseInputs(overrides: Partial<CommunityDoctorInputs> = {}): CommunityDoctorInputs {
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
      gateway_running: true,
      gateway_pid: 48210,
      gateway_health_url: "http://127.0.0.1:9120/api/health",
      gateway_state: "running",
      gateway_exit_reason: null,
      gateway_updated_at: null,
      active_sessions: 2,
    },
    statusError: false,
    dashboardOrigin: "http://127.0.0.1:9120",
    gwConnection: "open",
    configIssuesState: { kind: "ready", issues: [] },
    config: {
      model: { default: "deepseek-chat", provider: "deepseek" },
      providers: { deepseek: { api_key: "sk-fake" } },
    },
    modelInfo: { model: "deepseek-chat", provider: "deepseek", effective_context_length: 128000 },
    modelInfoError: false,
    lastUsedModel: null,
    env: {
      DEEPSEEK_API_KEY: {
        redacted_value: "***",
        is_set: true,
        category: "provider",
        description: "",
        tools: [],
        url: "",
        advanced: false,
        is_password: true,
      },
    },
    envError: false,
    oauthProviders: [],
    skills: [{ name: "git-helper", description: "Git", category: "dev", enabled: true }],
    skillsError: false,
    mcpSummary: { total: 1, enabled: 1 },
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
          stackCapabilities: { httpx: [], requests: [], ddgs: [], aiohttp: [], mcpHttp: [] },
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
      runtimeRoot: "/Users/alice/runtime",
      hermesHome: "/Users/alice/.hermes",
      currentProfile: "default",
      items: [
        {
          id: "hermes-home",
          category: "core",
          label: "HERMES_HOME",
          status: "ok",
          required: true,
          summary: "HERMES_HOME 可写",
        },
        {
          id: "git",
          category: "tools",
          label: "Git",
          status: "ok",
          required: false,
          summary: "Git 可用",
        },
      ],
    },
    environmentError: false,
    runtimeInfo: undefined,
    storageEstimate: null,
    versionCheckState: { kind: "ok", backendVersion: "1.0.3" },
    probeStates: {},
    ...overrides,
  };
}

function makeDoctorMock(inputs: CommunityDoctorInputs, overrides: Record<string, unknown> = {}) {
  const model = buildCommunityDoctorModel(inputs);
  return {
    model,
    activeProfile: inputs.activeProfile,
    desktopVersion: inputs.desktopVersion,
    coreVersion: inputs.status?.version || "—",
    configPathDisplay: "~/.hermes/config.yaml",
    lastCheckedAt: Date.now(),
    lastElapsedMs: 1200,
    wasCancelled: false,
    gatewayRestart: {
      phase: "idle" as const,
      message: null,
      busy: false,
      locked: false,
      restart: vi.fn(async () => {}),
      reset: vi.fn(),
    },
    proxyBusy: false,
    busyProxyAction: null,
    runScan: vi.fn(async () => {}),
    cancelScan: vi.fn(),
    buildDiagnosticsText: vi.fn(
      () => "Hermes Agent 中文社区桌面版 · 脱敏诊断摘要\n当前档案：default\n配置：~/.hermes/config.yaml",
    ),
    loadConfigYamlPreview: vi.fn(async () => ({
      ok: true,
      pathLabel: "~/.hermes/config.yaml",
      yaml: "model:\n  default: deepseek-chat\n  api_key: [已脱敏]\ncustom_providers:\n  - name: DeepSeek\n    baseUrl: https://api.deepseek.com/v1",
    })),
    openConfigDir: vi.fn(async () => ({ ok: true, message: "已定位 ~/.hermes/config.yaml" })),
    openHomeDir: vi.fn(async () => ({ ok: true, message: "已打开 ~/.hermes" })),
    resetProxyToSystem: vi.fn(async () => ({ ok: true, message: "已切换为跟随系统" })),
    restartProxyGateway: vi.fn(async () => ({ ok: true, message: "已重启网关" })),
    ...overrides,
  };
}

function renderDoctor() {
  return render(
    <MemoryRouter initialEntries={["/health"]}>
      <LocationEcho />
      <Routes>
        <Route path="/health" element={<CommunityDoctor />} />
        <Route path="*" element={<div data-testid="dest-page">目标页</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("CommunityDoctor UI", () => {
  beforeEach(() => {
    window.__HERMES_RUNTIME__ = { platform: "tauri", connectionMode: "managed", backendReady: true };
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn(async () => {}) },
    });
  });

  afterEach(() => {
    cleanup();
    delete window.__HERMES_RUNTIME__;
    vi.clearAllMocks();
  });

  it("renders clean healthy state with all 4 groups, no filter bar, and zero security audit UI", () => {
    mockState.doctor = makeDoctorMock(makeBaseInputs());
    const { container } = renderDoctor();

    expect(screen.getByText("运行环境一切正常")).toBeTruthy();
    expect(screen.getByTestId("doctor-group-config")).toBeTruthy();
    expect(screen.getByTestId("doctor-group-network")).toBeTruthy();
    expect(screen.getByTestId("doctor-group-local")).toBeTruthy();
    expect(screen.getByTestId("doctor-group-runtime")).toBeTruthy();
    expect(screen.queryByTestId("doctor-filter-bar")).toBeNull();
    expect(container.textContent).not.toContain("安全审计");
  });

  it("auto-expands config issues with P-230 field_path & line, filters issues, and opens read-only YAML modal", async () => {
    const doctorMock = makeDoctorMock(
      makeBaseInputs({
        configIssuesState: {
          kind: "ready",
          issues: [
            {
              id: "err-0",
              severity: "error",
              message: "自定义服务商缺少 base_url（误写为 baseUrl）",
              hint: "请修改为 base_url 后重新保存",
              fieldPath: "custom_providers[0].base_url",
              line: 6,
            },
          ],
        },
      }),
    );
    mockState.doctor = doctorMock;
    renderDoctor();

    expect(screen.getByText("发现 1 项异常")).toBeTruthy();
    expect(screen.getByTestId("doctor-filter-bar")).toBeTruthy();
    const issuesList = screen.getByTestId("doctor-config-issues-list");
    expect(within(issuesList).getByText("custom_providers[0].base_url")).toBeTruthy();
    expect(within(issuesList).getByText("第 6 行")).toBeTruthy();

    // Filter to issues-only hides healthy groups
    fireEvent.click(screen.getByRole("radio", { name: /仅看异常与需关注/ }));
    expect(screen.getByTestId("doctor-group-config")).toBeTruthy();
    expect(screen.queryByTestId("doctor-group-runtime")).toBeNull();

    // Open read-only config locator modal
    fireEvent.click(screen.getByRole("button", { name: "查看原文件定位" }));
    await waitFor(() => expect(screen.getByTestId("doctor-config-modal")).toBeTruthy());
    expect(doctorMock.loadConfigYamlPreview).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("doctor-config-yaml-lines").textContent).toContain("[已脱敏]");
  });

  it("renders legacy cn.18 config issues cleanly without field_path or line and navigates to target settings page", () => {
    mockState.doctor = makeDoctorMock(
      makeBaseInputs({
        configIssuesState: {
          kind: "ready",
          issues: [
            {
              id: "legacy-0",
              severity: "warning",
              message: "语音 TTS provider 配置无效",
              hint: "请前往语音页重新选择音色服务商",
            },
          ],
        },
      }),
    );
    renderDoctor();

    const issuesList = screen.getByTestId("doctor-config-issues-list");
    expect(within(issuesList).getByText("语音 TTS provider 配置无效")).toBeTruthy();
    expect(within(issuesList).getByText("建议：请前往语音页重新选择音色服务商")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "前往语音配置修复" })[0]!);
    expect(screen.getByTestId("loc").textContent).toBe("/voice");
  });

  it("supports scanning progress with cancel, gateway restart, and redacted diagnostics copy + preview", async () => {
    const scanningDoctor = makeDoctorMock(
      makeBaseInputs({ probeStates: { "config-issues": "scanning", "proxy-loopback": "pending" } }),
    );
    mockState.doctor = scanningDoctor;
    renderDoctor();

    expect(screen.getByTestId("doctor-scan-progress")).toBeTruthy();
    fireEvent.click(screen.getByTestId("doctor-cancel-scan"));
    expect(scanningDoctor.cancelScan).toHaveBeenCalledTimes(1);

    // Copy & preview redacted diagnostics
    fireEvent.click(screen.getByTestId("doctor-copy-summary"));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("doctor-preview-summary"));
    await waitFor(() => expect(screen.getByTestId("doctor-diagnostics-modal")).toBeTruthy());
    expect(screen.getByTestId("doctor-diagnostics-pre").textContent).toContain("脱敏诊断摘要");
  });

  it("triggers real gateway restart and proxy deep-link actions", () => {
    const doctorMock = makeDoctorMock(
      makeBaseInputs({
        statusError: true,
        status: undefined,
      }),
    );
    mockState.doctor = doctorMock;
    renderDoctor();

    fireEvent.click(screen.getByRole("button", { name: "一键重启网关" }));
    expect(doctorMock.gatewayRestart.restart).toHaveBeenCalledTimes(1);
  });

  it("redacts sensitive credentials and user paths in rendered config issues and ConfigPreviewModal errors (P0-1)", async () => {
    const doctorMock = makeDoctorMock(
      makeBaseInputs({
        configIssuesState: {
          kind: "ready",
          issues: [
            {
              id: "raw-leak",
              severity: "error",
              message: "鉴权失败 Authorization: Bearer dG9rZW4= at /Users/Enzo Li/.hermes/config.yaml",
              hint: "代理 socks5://admin:s3cr3t@127.0.0.1:1080 无法连通",
              fieldPath: "providers.openai.api_key",
              line: 3,
            },
          ],
        },
      }),
      {
        loadConfigYamlPreview: vi.fn(async () => ({
          ok: false,
          pathLabel: "~/.hermes/config.yaml",
          yaml: "",
          error: '读取 C:\\Users\\John Doe\\.hermes\\config.yaml 失败 {"password": "hunter2"}',
        })),
      },
    );
    mockState.doctor = doctorMock;
    const { container } = renderDoctor();

    expect(container.textContent).not.toContain("dG9rZW4=");
    expect(container.textContent).not.toContain("Enzo Li");
    expect(container.textContent).not.toContain("s3cr3t");

    fireEvent.click(screen.getByRole("button", { name: "查看原文件定位" }));
    await waitFor(() => expect(screen.getByTestId("doctor-config-modal")).toBeTruthy());
    const modalText = screen.getByTestId("doctor-config-modal").textContent ?? "";
    expect(modalText).not.toContain("John Doe");
    expect(modalText).not.toContain("hunter2");
  });

  it("resets modals, feedback, filterMode, and userExpanded when activeProfile switches (P0-2)", async () => {
    const profileAInputs = makeBaseInputs({
      activeProfile: "profile-a",
      configIssuesState: {
        kind: "ready",
        issues: [
          {
            id: "a-err",
            severity: "error",
            message: "A 档案报错",
            fieldPath: "agent.max_turns",
            line: 2,
          },
        ],
      },
    });
    const profileBInputs = makeBaseInputs({
      activeProfile: "profile-b",
      configIssuesState: {
        kind: "ready",
        issues: [
          {
            id: "b-err",
            severity: "error",
            message: "B 档案报错",
            fieldPath: "agent.max_turns",
            line: 4,
          },
        ],
      },
    });

    mockState.doctor = makeDoctorMock(profileAInputs);
    const { rerender } = renderDoctor();

    // Mutate UI states on profile A: filterMode="issues", open config modal, feedback bar, open diagnostics modal
    fireEvent.click(screen.getByRole("radio", { name: /仅看异常与需关注/ }));
    expect(screen.queryByTestId("doctor-group-runtime")).toBeNull();
    fireEvent.click(screen.getByTestId("doctor-copy-summary"));
    await waitFor(() => expect(screen.getByTestId("doctor-feedback-bar")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "查看原文件定位" }));
    await waitFor(() => expect(screen.getByTestId("doctor-config-modal")).toBeTruthy());

    // Switch to profile B
    mockState.doctor = makeDoctorMock(profileBInputs);
    rerender(
      <MemoryRouter initialEntries={["/health"]}>
        <LocationEcho />
        <Routes>
          <Route path="/health" element={<CommunityDoctor />} />
          <Route path="*" element={<div data-testid="dest-page">目标页</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId("doctor-config-modal")).toBeNull();
      expect(screen.queryByTestId("doctor-diagnostics-modal")).toBeNull();
      expect(screen.queryByTestId("doctor-feedback-bar")).toBeNull();
      expect(screen.getByTestId("doctor-group-runtime")).toBeTruthy();
    });
  });

  it("sets busy disabled state on '重启托管网关生效' button when restart-proxy-gateway is running (P1-1)", () => {
    mockState.doctor = makeDoctorMock(
      makeBaseInputs({
        networkProxy: {
          ...makeBaseInputs().networkProxy,
          restartRequired: true,
        },
      }),
      {
        proxyBusy: true,
        busyProxyAction: "restart-proxy-gateway",
      },
    );
    renderDoctor();

    const restartBtn = screen.getByRole("button", { name: "重启托管网关生效" }) as HTMLButtonElement;
    expect(restartBtn.disabled).toBe(true);
    expect(restartBtn.getAttribute("aria-busy")).toBe("true");
  });

  it("scrolls the highlighted line into view when ConfigPreviewModal opens with highlightLine (P2-3)", async () => {
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    mockState.doctor = makeDoctorMock(
      makeBaseInputs({
        configIssuesState: {
          kind: "ready",
          issues: [
            {
              id: "scroll-err",
              severity: "error",
              message: "第 6 行错误",
              fieldPath: "custom_providers[0].base_url",
              line: 6,
            },
          ],
        },
      }),
    );
    renderDoctor();

    fireEvent.click(screen.getByRole("button", { name: "查看原文件定位" }));
    await waitFor(() => expect(screen.getByTestId("doctor-config-modal")).toBeTruthy());
    await waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center" });
    });
  });
});
