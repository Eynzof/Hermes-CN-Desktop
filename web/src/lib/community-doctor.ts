import type { CoreNetworkProxyProbeResult } from "@hermes/protocol";
import { findCnRegistrySource } from "@/hooks/use-cn-skills-market";
import {
  describeConflictSource,
  describeProbeStatus,
  describeSystemSource,
} from "@/components/connection/network-proxy-model";
import { getProviderEntry } from "@/lib/provider-catalog";
import {
  buildRedactedDiagnosticsSummary,
  redactDiagnosticText,
  redactLocalPath,
  redactYamlForPreview,
  type RedactedDiagnosticsSummaryInput,
} from "./community-doctor-redact";
import {
  isConfigIssuesUnsupportedError,
  isRecord,
  nonEmptyString,
  normalizeConfigIssuesResponse,
  resolveConfigIssueTarget,
  type CommunityDoctorInputs,
  type CommunityDoctorModel,
  type ConfigIssueItem,
  type ConfigIssueSeverity,
  type ConfigIssuesState,
  type DoctorAction,
  type DoctorActionId,
  type DoctorCheckItem,
  type DoctorCheckStatus,
  type DoctorCounts,
  type DoctorGroupId,
  type DoctorGroupMeta,
  type DoctorNetworkProxyInput,
  type DoctorOverallTone,
  type DoctorRemoteConfigInput,
  type DoctorKvEntry,
  type StorageEstimateInfo,
} from "./community-doctor-types";
import {
  buildDataDirStorageCheck,
  buildExtensionsCheck,
  buildGatewayStatusCheck,
  buildKernelCompatCheck,
  buildPortChannelCheck,
  buildRuntimeToolsCheck,
  findEnvItem,
} from "./community-doctor-checks-runtime";

export {
  buildRedactedDiagnosticsSummary,
  isConfigIssuesUnsupportedError,
  normalizeConfigIssuesResponse,
  redactDiagnosticText,
  redactLocalPath,
  redactYamlForPreview,
  resolveConfigIssueTarget,
  type CommunityDoctorInputs,
  type CommunityDoctorModel,
  type ConfigIssueItem,
  type ConfigIssueSeverity,
  type ConfigIssuesState,
  type DoctorAction,
  type DoctorActionId,
  type DoctorCheckItem,
  type DoctorCheckStatus,
  type DoctorCounts,
  type DoctorGroupId,
  type DoctorGroupMeta,
  type DoctorKvEntry,
  type DoctorNetworkProxyInput,
  type DoctorOverallTone,
  type DoctorRemoteConfigInput,
  type RedactedDiagnosticsSummaryInput,
  type StorageEstimateInfo,
};

const TOKEN_KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GLM_API_KEY", "DEEPSEEK_API_KEY"];

const BASE_GROUPS: Record<DoctorGroupId, DoctorGroupMeta> = {
  config: {
    id: "config",
    title: "配置报错检查",
    sub: "扫描 config.yaml 字段错写、层级冲突与已淘汰参数",
  },
  network: {
    id: "network",
    title: "模型与网络通路",
    sub: "主模型凭据、全局代理、回环直连与社区热配置及技能源连通性",
  },
  local: {
    id: "local",
    title: "本地运行环境",
    sub: "本机运行时、工具链、数据目录权限与扩展工具状态",
  },
  runtime: {
    id: "runtime",
    title: "托管网关与冻结社区内核",
    sub: "托管网关状态、版本兼容矩阵与本机控制通道监听",
  },
};

const HEALTHY_GROUP_ORDER: readonly DoctorGroupId[] = ["runtime", "network", "local", "config"];
const ISSUE_GROUP_ORDER: readonly DoctorGroupId[] = ["config", "network", "local", "runtime"];

function formatContextLength(n: number | undefined | null): string {
  if (!n || n <= 0) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(0)}M 上下文`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K 上下文`;
  return `${n} 上下文`;
}

function findInvalidProviderApiKeys(config: Record<string, unknown> | undefined): string[] {
  const providers = isRecord(config?.providers) ? config.providers : {};
  const invalid: string[] = [];
  for (const [name, cfg] of Object.entries(providers)) {
    if (!isRecord(cfg)) continue;
    const key = nonEmptyString(cfg.api_key);
    if (key && /^https?:\/\//i.test(key)) invalid.push(name);
  }
  return invalid;
}

function currentInlineCredential(
  config: Record<string, unknown> | undefined,
  currentProviderId: string,
): string | null {
  const model = isRecord(config?.model) ? config.model : {};
  const configuredProviderId = nonEmptyString(model.provider);
  const belongs =
    !currentProviderId || !configuredProviderId || configuredProviderId === currentProviderId;
  if (belongs && nonEmptyString(model.api_key)) {
    return "当前模型配置中已保存密钥";
  }
  if (!currentProviderId) return null;
  const provider = getProviderEntry(config, currentProviderId);
  if (!nonEmptyString(provider.api_key)) return null;
  return `${nonEmptyString(provider.name) || currentProviderId} 配置中已保存密钥`;
}

function formatProxyModeLabel(mode: "system" | "manual" | "direct"): string {
  if (mode === "manual") return "手动配置";
  if (mode === "direct") return "直连";
  return "跟随系统";
}

function applyProbeOverride(
  id: string,
  base: DoctorCheckItem,
  probeStates: CommunityDoctorInputs["probeStates"],
): DoctorCheckItem {
  const override = probeStates[id];
  if (override === "scanning") {
    return { ...base, status: "scanning", summary: "正在执行实时探测…" };
  }
  if (override === "pending") {
    return { ...base, status: "pending", summary: "排队等待检测" };
  }
  return base;
}

function buildConfigIssuesCheck(inputs: CommunityDoctorInputs, canOpenLocal: boolean): DoctorCheckItem {
  const configPath = redactLocalPath(inputs.status?.config_path || "~/.hermes/config.yaml");
  const state = inputs.configIssuesState;

  if (state.kind === "loading") {
    return {
      id: "config-issues",
      group: "config",
      name: "config.yaml 结构与字段校验",
      status: "scanning",
      summary: "正在读取配置文件体检结果…",
      detail: "正在调用内核配置检查接口校验字段路径与语法结构。",
      kv: [{ key: "配置文件", value: configPath, mono: true }],
      actions: [],
    };
  }

  if (state.kind === "cancelled") {
    return {
      id: "config-issues",
      group: "config",
      name: "config.yaml 结构与字段校验",
      status: "warn",
      summary: "检测已取消，尚未完成配置扫描",
      detail: "本次体检在配置文件扫描完成前被取消，可点击「重新体检」再次扫描。",
      kv: [{ key: "配置文件", value: configPath, mono: true }],
      actions: [
        { id: "view-config", label: "查看配置文件", kind: "outline", icon: "file" },
        { id: "navigate", label: "打开高级参数", kind: "outline", icon: "arrow", route: "/config" },
        ...(canOpenLocal
          ? [{ id: "open-config-dir" as const, label: "打开配置文件目录", kind: "outline" as const, icon: "folder" as const }]
          : []),
      ],
    };
  }

  if (state.kind === "unsupported") {
    return {
      id: "config-issues",
      group: "config",
      name: "config.yaml 结构与字段校验",
      status: "ok",
      summary: "当前内核版本暂未提供细粒度配置扫描，已启用基础校验",
      detail: "升级至包含配置报错接口的新内核后，可自动定位 config.yaml 中的字段路径与行号。",
      kv: [
        { key: "配置文件", value: configPath, mono: true },
        { key: "扫描状态", value: "兼容降级（老内核）" },
      ],
      actions: [
        { id: "view-config", label: "查看配置文件", kind: "outline", icon: "file" },
        { id: "navigate", label: "打开高级参数", kind: "outline", icon: "arrow", route: "/config" },
        ...(canOpenLocal
          ? [{ id: "open-config-dir" as const, label: "打开配置文件目录", kind: "outline" as const, icon: "folder" as const }]
          : []),
      ],
    };
  }

  if (state.kind === "error") {
    return {
      id: "config-issues",
      group: "config",
      name: "config.yaml 结构与字段校验",
      status: "warn",
      summary: "暂时无法读取配置报错检查结果",
      detail: `调用配置检查接口失败（${redactDiagnosticText(state.message)}）。可重新体检，或打开高级参数手动核对。`,
      kv: [{ key: "配置文件", value: configPath, mono: true }],
      actions: [
        { id: "navigate", label: "打开高级参数", kind: "solid", icon: "arrow", route: "/config" },
        { id: "view-config", label: "查看配置文件", kind: "outline", icon: "file" },
      ],
    };
  }

  const rawIssues = state.issues;
  const issues = rawIssues.map((issue) => ({
    ...issue,
    message: redactDiagnosticText(issue.message),
    hint: issue.hint ? redactDiagnosticText(issue.hint) : undefined,
    fieldPath: issue.fieldPath ? redactLocalPath(issue.fieldPath) : undefined,
  }));
  const errCount = issues.filter((i) => i.severity === "error").length;
  const warnCount = issues.filter((i) => i.severity === "warning").length;
  const infoCount = issues.filter((i) => i.severity === "info").length;

  if (issues.length === 0) {
    return {
      id: "config-issues",
      group: "config",
      name: "config.yaml 结构与字段校验",
      status: "ok",
      summary: "语法与字段结构正常，0 处报错",
      detail: "已完成当前档案配置文件结构校验，模型、服务商、语音与常规参数均符合规范。",
      kv: [
        { key: "配置文件", value: configPath, mono: true },
        { key: "校验结果", value: "0 项错误 · 0 项警告" },
      ],
      actions: [
        { id: "view-config", label: "查看配置文件", kind: "outline", icon: "file" },
        { id: "navigate", label: "打开高级参数", kind: "outline", icon: "arrow", route: "/config" },
        ...(canOpenLocal
          ? [{ id: "open-config-dir" as const, label: "打开配置文件目录", kind: "outline" as const, icon: "folder" as const }]
          : []),
      ],
    };
  }

  const primaryRaw = rawIssues.find((i) => i.severity === "error") ?? rawIssues[0]!;
  const primary = issues.find((i) => i.severity === "error") ?? issues[0]!;
  const target = resolveConfigIssueTarget(primaryRaw);
  const status: DoctorCheckStatus = errCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok";

  const summary =
    issues.length === 1
      ? `${primary.message}${primary.line ? `（第 ${primary.line} 行）` : ""}`
      : errCount > 0 && warnCount > 0
        ? `发现 ${errCount} 项配置错误、${warnCount} 项警告`
        : errCount > 0
          ? `发现 ${errCount} 项配置错误`
          : warnCount > 0
            ? `发现 ${warnCount} 项配置提醒`
            : `发现 ${infoCount} 项配置提示`;

  const statParts = [`${errCount} 项错误`, `${warnCount} 项警告`];
  if (infoCount > 0) statParts.push(`${infoCount} 项提示`);
  const kv: DoctorKvEntry[] = [
    {
      key: "配置文件",
      value: primary.line ? `${configPath}（第 ${primary.line} 行）` : configPath,
      mono: true,
    },
    { key: "统计", value: statParts.join(" · ") },
  ];
  if (primary.fieldPath) {
    kv.push({ key: "首个定位字段", value: primary.fieldPath, mono: true });
  }

  const actions: DoctorAction[] = [
    { id: "navigate", label: target.label, kind: "solid", icon: "arrow", route: target.path },
    {
      id: "view-config",
      label: primary.line ? "查看原文件定位" : "查看配置文件",
      kind: "outline",
      icon: "file",
      highlightLine: primary.line,
      highlightFieldPath: primary.fieldPath,
    },
  ];
  if (canOpenLocal) {
    actions.push({
      id: "open-config-dir",
      label: "打开配置文件目录",
      kind: "outline",
      icon: "folder",
    });
  }

  return {
    id: "config-issues",
    group: "config",
    name: "config.yaml 结构与字段校验",
    status,
    summary,
    detail: "以下条目来自内核配置扫描，请按字段提示在对应设置页修改并保存，或只读查看配置文件核对。",
    kv,
    actions,
    configIssues: issues,
  };
}

function buildConfigConflictCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const invalidProviders = findInvalidProviderApiKeys(inputs.config);
  const envFileItem = findEnvItem(inputs.environmentCheck, "managed-env-file");
  const envFileProblem = envFileItem && (envFileItem.status === "warning" || envFileItem.status === "error");
  const desktopConflicts = inputs.networkProxy.desktopStatus?.conflicts ?? [];
  const coreConflicts =
    inputs.networkProxy.coreState.kind === "ready" ? inputs.networkProxy.coreState.data.conflicts : [];
  const totalProxyConflicts = desktopConflicts.length + coreConflicts.length;
  const schemaBehind =
    typeof inputs.status?.config_version === "number" &&
    typeof inputs.status?.latest_config_version === "number" &&
    inputs.status.config_version < inputs.status.latest_config_version;
  const envPath = redactLocalPath(inputs.status?.env_path || "~/.hermes/.env");

  if (invalidProviders.length > 0) {
    return {
      id: "config-conflict",
      group: "config",
      name: "配置冲突与服务商格式校验",
      status: "err",
      summary: `服务商 API Key 误填为网址：${invalidProviders.join("、")}`,
      detail: "检测到部分服务商的 API Key 字段填入了 http(s) 网址，模型请求会触发认证失败。请前往模型配置页核对密钥与接口地址。",
      kv: [
        { key: "异常服务商", value: invalidProviders.join("、"), mono: true },
        { key: "环境变量文件", value: envPath, mono: true },
      ],
      actions: [
        { id: "navigate", label: "前往模型配置", kind: "solid", icon: "arrow", route: "/models" },
        { id: "navigate", label: "打开高级参数", kind: "outline", icon: "arrow", route: "/config" },
      ],
    };
  }

  if (envFileProblem || totalProxyConflicts > 0 || schemaBehind) {
    const reasons: string[] = [];
    if (envFileProblem) reasons.push(".env 文件存在解析提醒");
    if (totalProxyConflicts > 0) reasons.push(`检测到 ${totalProxyConflicts} 处代理环境变量冲突`);
    if (schemaBehind) {
      reasons.push(`配置版本 v${inputs.status?.config_version} 低于最新 v${inputs.status?.latest_config_version}`);
    }
    const kv: DoctorKvEntry[] = [{ key: "环境变量文件", value: envPath, mono: true }];
    if (totalProxyConflicts > 0) {
      const names = [
        ...desktopConflicts.map((c) => `${c.key}（${describeConflictSource(c.source)}）`),
        ...coreConflicts.map((c) => `${c.key}（${describeConflictSource(c.source)}）`),
      ];
      kv.push({ key: "冲突变量", value: Array.from(new Set(names)).join("、"), wide: true });
    }
    if (envFileProblem && envFileItem?.details) {
      kv.push({ key: ".env 诊断", value: redactDiagnosticText(envFileItem.details), wide: true });
    }
    const actions: DoctorAction[] = [];
    if (totalProxyConflicts > 0) {
      actions.push({
        id: "navigate",
        label: "打开网络代理",
        kind: "solid",
        icon: "arrow",
        route: "/connection#network-proxy",
      });
    }
    actions.push({
      id: "navigate",
      label: "管理环境变量",
      kind: totalProxyConflicts > 0 ? "outline" : "solid",
      icon: "arrow",
      route: "/env-vars",
    });

    return {
      id: "config-conflict",
      group: "config",
      name: "配置冲突与服务商格式校验",
      status: "warn",
      summary: reasons.join("；"),
      detail: "检测到环境变量或配置版本存在潜在冲突，建议核对受影响项以避免配置被意外覆盖。",
      kv,
      actions,
    };
  }

  return {
    id: "config-conflict",
    group: "config",
    name: "配置冲突与服务商格式校验",
    status: "ok",
    summary: "无服务商密钥格式错填或环境变量冲突",
    detail: "已核对服务商凭据格式、.env 环境变量文件与代理冲突项，未发现异常覆盖。",
    kv: [
      { key: "环境变量文件", value: envPath, mono: true },
      { key: "冲突与格式检查", value: "通过" },
    ],
    actions: [
      { id: "navigate", label: "密钥与环境变量", kind: "outline", icon: "arrow", route: "/env-vars" },
    ],
  };
}

function buildModelReadyCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const modelName = inputs.lastUsedModel?.model || inputs.modelInfo?.model || "";
  const providerId = inputs.modelInfo?.provider || inputs.lastUsedModel?.provider || "";
  const providerLabel = inputs.lastUsedModel?.providerName || providerId || "未指定";
  const ctxText = formatContextLength(
    inputs.lastUsedModel?.contextWindow ??
      inputs.modelInfo?.effective_context_length ??
      inputs.modelInfo?.auto_context_length,
  );
  const envEntries = inputs.env ? Object.entries(inputs.env) : [];
  const setKnownKeys = TOKEN_KEYS.filter((k) => inputs.env?.[k]?.is_set);
  const setAnyProviderKeys = envEntries
    .filter(([, info]) => info.is_set && (info.category === "provider" || info.is_password))
    .map(([key]) => key);
  const setKeys = setKnownKeys.length > 0 ? setKnownKeys : setAnyProviderKeys.slice(0, 3);
  const oauthProvider = inputs.oauthProviders?.find((p) => p.id === providerId);
  const oauthLoggedIn = oauthProvider?.status.logged_in === true;
  const inlineLabel = currentInlineCredential(inputs.config, providerId);
  const hasCredential = setKeys.length > 0 || oauthLoggedIn || inlineLabel !== null;

  if (inputs.envError || inputs.modelInfoError) {
    return {
      id: "model-ready",
      group: "network",
      name: "主模型与凭据就绪",
      status: "err",
      summary: "读取主模型或凭据状态失败",
      detail: "未能从内核获取当前主模型或环境变量状态，请确认托管网关在线后重新体检。",
      kv: [{ key: "默认模型", value: modelName || "读取失败", mono: true }],
      actions: [{ id: "navigate", label: "前往模型配置", kind: "solid", icon: "arrow", route: "/models" }],
    };
  }

  if (!modelName || !hasCredential) {
    const missingModel = !modelName;
    return {
      id: "model-ready",
      group: "network",
      name: "主模型与凭据就绪",
      status: "warn",
      summary: missingModel ? "尚未选择默认模型" : `${modelName} · 未检测到可用 API 密钥或 OAuth 登录`,
      detail: missingModel
        ? "未设置默认模型时无法发起新对话。请前往模型配置页选择服务商并完成配置。"
        : "已选定默认模型，但未检测到对应 API Key 或 OAuth 登录态。体检仅验证凭据是否存在，不读取明文。",
      kv: [
        { key: "默认模型", value: modelName || "未选择", mono: true },
        { key: "凭据状态", value: hasCredential ? "已配置" : "未配置" },
      ],
      actions: [
        { id: "navigate", label: "前往模型配置", kind: "solid", icon: "arrow", route: "/models" },
        { id: "navigate", label: "密钥与环境变量", kind: "outline", icon: "arrow", route: "/env-vars" },
      ],
    };
  }

  const credSummary = oauthLoggedIn
    ? `${oauthProvider?.name ?? providerId} OAuth 已登录`
    : inlineLabel ?? `已配置（${setKeys.join(" / ")}）`;

  return {
    id: "model-ready",
    group: "network",
    name: "主模型与凭据就绪",
    status: "ok",
    summary: `${modelName} · ${oauthLoggedIn ? "OAuth 就绪" : "密钥已配置"}`,
    detail: "当前默认模型已选定且凭据就绪。体检仅确认凭据存在，不会读取或上报任何密钥明文。",
    kv: [
      { key: "默认模型", value: ctxText ? `${modelName}（${ctxText}）` : modelName, mono: true },
      { key: "服务商", value: providerLabel },
      { key: "凭据状态", value: credSummary },
    ],
    actions: [{ id: "navigate", label: "前往模型配置", kind: "outline", icon: "arrow", route: "/models" }],
  };
}

function buildProxyLoopbackCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  const np = inputs.networkProxy;
  const desktopStatus = np.desktopStatus;
  const coreReady = np.coreState.kind === "ready" ? np.coreState.data : null;
  const loopbackOk = coreReady ? coreReady.loopbackEnforced : true;

  if (!np.desktopSupported && !coreReady) {
    return {
      id: "proxy-loopback",
      group: "network",
      name: "全局代理与本机回环直连",
      status: "ok",
      summary: "当前运行环境沿用默认网络策略",
      detail: "当前模式未启用桌面托管代理，网络请求沿用系统或服务端默认设置。",
      kv: [{ key: "运行模式", value: inputs.platform === "web" ? "浏览器模式" : "外接模式" }],
      actions: [
        { id: "navigate", label: "打开网络代理", kind: "outline", icon: "arrow", route: "/connection#network-proxy" },
      ],
    };
  }

  const mode = desktopStatus?.config.mode ?? coreReady?.mode ?? "system";
  const manualAddress = desktopStatus
    ? `${desktopStatus.config.manual.scheme}://${desktopStatus.config.manual.host}:${desktopStatus.config.manual.port}`
    : null;
  const probeFailures = [
    ...np.desktopTestResults.filter((r) => r.status !== "ok" && r.status !== "target_responded_auth_or_limit"),
    ...Object.values(np.coreProbeResults).filter(
      (r): r is CoreNetworkProxyProbeResult =>
        Boolean(r && r.status !== "ok" && r.status !== "target_responded_auth_or_limit"),
    ),
  ];

  const hasHardError =
    np.configCorrupt ||
    Boolean(np.desktopError) ||
    Boolean(desktopStatus?.gatewayError) ||
    !loopbackOk ||
    probeFailures.some((f) =>
      ["proxy_unreachable", "protocol_mismatch", "proxy_auth_required", "tls_error"].includes(f.status),
    );
  const hasWarn =
    !hasHardError &&
    (np.restartRequired ||
      (desktopStatus?.conflicts.length ?? 0) > 0 ||
      (coreReady?.conflicts.length ?? 0) > 0 ||
      desktopStatus?.system.pacOrComplex === true ||
      probeFailures.length > 0);

  const kv: DoctorKvEntry[] = [
    {
      key: "代理模式",
      value:
        mode === "manual" && manualAddress
          ? `${formatProxyModeLabel(mode)}（${manualAddress}）`
          : formatProxyModeLabel(mode),
      mono: mode === "manual",
    },
    {
      key: "本机回环保护",
      value: loopbackOk ? "127.0.0.1 / localhost 直连生效" : "未确认本机回环直连保护",
    },
  ];
  if (desktopStatus) {
    kv.push({
      key: "系统代理来源",
      value: desktopStatus.system.configured
        ? `${describeSystemSource(desktopStatus.system.source)}${desktopStatus.system.scheme ? `（${desktopStatus.system.scheme.toUpperCase()}）` : ""}`
        : describeSystemSource(desktopStatus.system.source),
    });
  }
  if (probeFailures[0]) {
    const desc = describeProbeStatus(probeFailures[0].status, probeFailures[0].httpStatus);
    kv.push({ key: "最近探测", value: `${desc.label}（${probeFailures[0].elapsedMs} ms）` });
  }

  if (hasHardError) {
    const failDesc = probeFailures[0]
      ? describeProbeStatus(probeFailures[0].status, probeFailures[0].httpStatus)
      : null;
    const summary = np.configCorrupt
      ? "代理配置文件损坏，需重置为跟随系统"
      : np.desktopError
        ? redactDiagnosticText(np.desktopError)
        : desktopStatus?.gatewayError
          ? redactDiagnosticText(desktopStatus.gatewayError)
          : !loopbackOk
            ? "本机回环直连保护未生效"
            : `${mode === "manual" && manualAddress ? `手动代理 ${manualAddress} ` : ""}${failDesc?.label ?? "探测异常"}`;

    const actions: DoctorAction[] = [
      { id: "navigate", label: "打开网络代理", kind: "solid", icon: "arrow", route: "/connection#network-proxy" },
    ];
    if (np.desktopSupported && (np.configCorrupt || mode === "manual")) {
      actions.push({ id: "reset-proxy-system", label: "切回跟随系统", kind: "outline", icon: "refresh" });
    }
    return {
      id: "proxy-loopback",
      group: "network",
      name: "全局代理与本机回环直连",
      status: "err",
      summary,
      detail:
        failDesc?.detail ??
        "代理配置或连通性存在异常，可能影响模型请求与联网检索；请打开网络代理核对配置或切回跟随系统。",
      kv,
      actions,
    };
  }

  if (hasWarn) {
    const summary = np.restartRequired
      ? "代理配置已保存，待重启托管网关生效"
      : desktopStatus?.system.pacOrComplex
        ? "检测到系统 PAC 或复杂代理脚本，建议改为显式静态代理"
        : probeFailures[0]
          ? `探测提醒：${describeProbeStatus(probeFailures[0].status, probeFailures[0].httpStatus).label}`
          : "检测到代理环境变量冲突";
    const actions: DoctorAction[] = [
      { id: "navigate", label: "打开网络代理", kind: "solid", icon: "arrow", route: "/connection#network-proxy" },
    ];
    if (np.desktopSupported && np.restartRequired) {
      actions.push({ id: "restart-proxy-gateway", label: "重启托管网关生效", kind: "outline", icon: "refresh" });
    }
    return {
      id: "proxy-loopback",
      group: "network",
      name: "全局代理与本机回环直连",
      status: "warn",
      summary,
      detail: np.restartRequired
        ? "桌面端已立即应用新代理，但托管内核进程需要重启后才能继承最新网络配置。"
        : "当前网络策略存在提醒项，建议前往网络代理页执行连通性自检。",
      kv,
      actions,
    };
  }

  return {
    id: "proxy-loopback",
    group: "network",
    name: "全局代理与本机回环直连",
    status: "ok",
    summary: `${formatProxyModeLabel(mode)} · 本机回环已直连`,
    detail: "网络代理策略正常，127.0.0.1 与 localhost 流量强制直连，不经外部代理中转。",
    kv,
    actions: [
      { id: "navigate", label: "打开网络代理", kind: "outline", icon: "arrow", route: "/connection#network-proxy" },
    ],
  };
}

function buildCommunitySourcesCheck(inputs: CommunityDoctorInputs): DoctorCheckItem {
  if (!inputs.communityEnabled) {
    return {
      id: "cn-sources",
      group: "network",
      name: "社区热配置与技能源连通性",
      status: "ok",
      summary: "已按隔离策略关闭社区在线源",
      detail: "当前构建已禁用社区热配置与在线技能市场，仅使用本地内置清单。",
      kv: [{ key: "社区在线源", value: "已禁用（纯离线/隔离模式）" }],
      actions: [],
    };
  }

  const rc = inputs.remoteConfig;
  const cnRegistry = findCnRegistrySource(inputs.skillsHubSources);
  const skillsSupported = inputs.skillsHubSources !== null && inputs.skillsHubSources !== undefined;
  const skillsAvailable = Boolean(cnRegistry && cnRegistry.available !== false);
  const hotConfigErrored = Boolean(rc.lastError);
  const hotConfigReady = Boolean(rc.revision) || Boolean(rc.lastFetchedAt);

  const kv: DoctorKvEntry[] = [
    {
      key: "社区热配置",
      value: hotConfigErrored
        ? redactDiagnosticText(rc.lastError!)
        : rc.revision
          ? `${rc.revision}${rc.manifestVerified ? "（已验签）" : ""}`
          : "使用本地内置清单",
      mono: Boolean(rc.revision && !hotConfigErrored),
    },
    {
      key: "社区技能源",
      value: inputs.skillsHubError
        ? "探测失败"
        : !skillsSupported
          ? "当前内核未提供技能源接口（已降级）"
          : skillsAvailable
            ? `${cnRegistry?.label || "cn-registry"} 可达`
            : "暂不可达",
    },
  ];

  if (hotConfigErrored || inputs.skillsHubError || (skillsSupported && cnRegistry && !skillsAvailable)) {
    const bothFailed = hotConfigErrored && (inputs.skillsHubError || (skillsSupported && !skillsAvailable));
    return {
      id: "cn-sources",
      group: "network",
      name: "社区热配置与技能源连通性",
      status: "warn",
      summary: bothFailed
        ? "社区热配置与技能源均暂不可达，已回退本地缓存"
        : hotConfigErrored
          ? "热配置同步失败，已沿用本地缓存"
          : "社区技能源暂不可达",
      detail: "已自动回退到最近一次可用清单，不影响日常对话；如需刷新在线目录，请检查网络代理。",
      kv,
      actions: [
        {
          id: "navigate",
          label: "打开网络代理",
          kind: bothFailed ? "solid" : "outline",
          icon: "arrow",
          route: "/connection#network-proxy",
        },
        { id: "navigate", label: "前往技能市场", kind: "outline", icon: "arrow", route: "/skills" },
      ],
    };
  }

  return {
    id: "cn-sources",
    group: "network",
    name: "社区热配置与技能源连通性",
    status: "ok",
    summary: skillsAvailable
      ? `社区技能源可达${hotConfigReady && rc.revision ? ` · 热配置 ${rc.revision}` : ""}`
      : hotConfigReady
        ? `热配置已同步（${rc.revision ?? rc.channel}）`
        : "本地内置清单与社区源就绪",
    detail: "社区热配置清单与精选技能源状态正常，可随时刷新供应商目录与技能市场。",
    kv,
    actions: [{ id: "navigate", label: "前往技能市场", kind: "outline", icon: "arrow", route: "/skills" }],
  };
}

export function buildCommunityDoctorModel(inputs: CommunityDoctorInputs): CommunityDoctorModel {
  const canOpenLocal = inputs.platform !== "web" && inputs.connectionMode !== "remote";

  const rawChecks: DoctorCheckItem[] = [
    buildConfigIssuesCheck(inputs, canOpenLocal),
    buildConfigConflictCheck(inputs),
    buildModelReadyCheck(inputs),
    buildProxyLoopbackCheck(inputs),
    buildCommunitySourcesCheck(inputs),
    buildRuntimeToolsCheck(inputs),
    buildDataDirStorageCheck(inputs, canOpenLocal),
    buildExtensionsCheck(inputs),
    buildGatewayStatusCheck(inputs),
    buildKernelCompatCheck(inputs),
    buildPortChannelCheck(inputs),
  ];

  const checks = rawChecks.map((check) => applyProbeOverride(check.id, check, inputs.probeStates));
  const counts: DoctorCounts = { ok: 0, warn: 0, err: 0, scanning: 0, pending: 0, total: checks.length };
  for (const check of checks) counts[check.status] += 1;

  const isScanning = counts.scanning > 0 || counts.pending > 0;
  const issueCount = counts.err + counts.warn;
  const doneCount = counts.ok + counts.warn + counts.err;
  const overallTone: DoctorOverallTone = isScanning
    ? "info"
    : counts.err > 0
      ? "err"
      : counts.warn > 0
        ? "warn"
        : "ok";

  const baseOrder = issueCount > 0 || isScanning ? ISSUE_GROUP_ORDER : HEALTHY_GROUP_ORDER;
  const groups = [...baseOrder]
    .sort((a, b) => {
      if (issueCount === 0 && !isScanning) return baseOrder.indexOf(a) - baseOrder.indexOf(b);
      const weight = (gid: DoctorGroupId) => {
        const items = checks.filter((c) => c.group === gid);
        if (items.some((c) => c.status === "err")) return 0;
        if (items.some((c) => c.status === "warn")) return 1;
        if (items.some((c) => c.status === "scanning")) return 2;
        return 3;
      };
      const diff = weight(a) - weight(b);
      return diff !== 0 ? diff : baseOrder.indexOf(a) - baseOrder.indexOf(b);
    })
    .map((id) => BASE_GROUPS[id]);

  return { groups, checks, counts, issueCount, doneCount, isScanning, overallTone };
}
