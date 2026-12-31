import type {
  ConnectionMode,
  CoreNetworkProxyProbeResult,
  EnvironmentCheckResult,
  McpServersResponse,
  ModelInfo,
  OAuthProvider,
  RuntimeInfo,
  SkillInfo,
  SkillsHubSourcesResponse,
  StatusResponse,
} from "@hermes/protocol";
import type { EnvVarInfo } from "@hermes/protocol";
import type { ConnectionState } from "@/lib/gateway-client";
import type { CoreNetworkProxyState } from "@/hooks/use-network-proxy";
import type { NetworkProxyStatus, NetworkProxyTestResult } from "@/lib/tauri-bridge";
import type { RuntimePlatform } from "@/lib/runtime";
import type { VersionCheckState } from "@/lib/version-check";
import type { ComposerModelSelection } from "@/components/chat/composer-types";

export type DoctorGroupId = "config" | "network" | "local" | "runtime";
export type DoctorCheckStatus = "ok" | "warn" | "err" | "scanning" | "pending";
export type DoctorOverallTone = "ok" | "warn" | "err" | "info";
export type ConfigIssueSeverity = "error" | "warning" | "info";

export interface ConfigIssueItem {
  id: string;
  severity: ConfigIssueSeverity;
  message: string;
  hint?: string;
  fieldPath?: string;
  line?: number;
  code?: string;
}

export type ConfigIssuesState =
  | { kind: "loading" }
  | { kind: "cancelled" }
  | { kind: "unsupported" }
  | { kind: "error"; message: string }
  | { kind: "ready"; issues: ConfigIssueItem[] };

export type DoctorActionId =
  | "navigate"
  | "view-config"
  | "open-config-dir"
  | "open-home-dir"
  | "reset-proxy-system"
  | "restart-proxy-gateway"
  | "restart-gateway";

export interface DoctorAction {
  id: DoctorActionId;
  label: string;
  kind: "solid" | "outline";
  icon: "arrow" | "file" | "folder" | "refresh";
  route?: string;
  highlightLine?: number;
  highlightFieldPath?: string;
}

export interface DoctorKvEntry {
  key: string;
  value: string;
  mono?: boolean;
  wide?: boolean;
}

export interface DoctorCheckItem {
  id: string;
  group: DoctorGroupId;
  name: string;
  status: DoctorCheckStatus;
  summary: string;
  detail: string;
  kv: DoctorKvEntry[];
  actions: DoctorAction[];
  configIssues?: ConfigIssueItem[];
}

export interface DoctorGroupMeta {
  id: DoctorGroupId;
  title: string;
  sub: string;
}

export interface DoctorCounts {
  ok: number;
  warn: number;
  err: number;
  scanning: number;
  pending: number;
  total: number;
}

export interface CommunityDoctorModel {
  groups: DoctorGroupMeta[];
  checks: DoctorCheckItem[];
  counts: DoctorCounts;
  issueCount: number;
  doneCount: number;
  isScanning: boolean;
  overallTone: DoctorOverallTone;
}

export interface DoctorNetworkProxyInput {
  desktopSupported: boolean;
  desktopLoading: boolean;
  desktopError: string | null;
  configCorrupt: boolean;
  restartRequired: boolean;
  desktopStatus: NetworkProxyStatus | null;
  coreState: CoreNetworkProxyState;
  desktopTestResults: readonly NetworkProxyTestResult[];
  coreProbeResults: Partial<Record<"duckduckgo" | "xai", CoreNetworkProxyProbeResult>>;
}

export interface DoctorRemoteConfigInput {
  channel: string;
  revision: string | null;
  manifestVerified: boolean;
  lastFetchedAt: number | null;
  lastError: string | null;
  refreshing: boolean;
}

export interface StorageEstimateInfo {
  usageBytes?: number;
  quotaBytes?: number;
}

export interface CommunityDoctorInputs {
  platform: RuntimePlatform;
  connectionMode: ConnectionMode;
  activeProfile: string;
  desktopVersion: string;
  status: StatusResponse | undefined;
  statusError: boolean;
  dashboardOrigin: string | null;
  gwConnection: ConnectionState;
  configIssuesState: ConfigIssuesState;
  config: Record<string, unknown> | undefined;
  modelInfo: ModelInfo | undefined;
  modelInfoError: boolean;
  lastUsedModel: ComposerModelSelection | null;
  env: Record<string, EnvVarInfo> | undefined;
  envError: boolean;
  oauthProviders: readonly OAuthProvider[] | undefined;
  skills: readonly SkillInfo[] | undefined;
  skillsError: boolean;
  mcpSummary: McpServersResponse["summary"] | undefined;
  mcpError: boolean;
  networkProxy: DoctorNetworkProxyInput;
  communityEnabled: boolean;
  remoteConfig: DoctorRemoteConfigInput;
  skillsHubSources: SkillsHubSourcesResponse | null | undefined;
  skillsHubError: boolean;
  environmentCheck: EnvironmentCheckResult | undefined;
  environmentError: boolean;
  /** True only while desktop environmentCheck is actively fetching and not cancelled. */
  environmentFetching?: boolean;
  runtimeInfo: RuntimeInfo | undefined;
  storageEstimate?: StorageEstimateInfo | null;
  versionCheckState: VersionCheckState;
  /** Live per-check override during an interactive re-scan (`"scanning" | "pending"`). */
  probeStates: Partial<Record<string, "scanning" | "pending">>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeSeverity(raw: unknown): ConfigIssueSeverity {
  const s = nonEmptyString(raw).toLowerCase();
  if (s === "error" || s === "err" || s === "fatal" || s === "critical") return "error";
  if (s === "warning" || s === "warn") return "warning";
  return "info";
}

function parseOptionalLine(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    if (Number.isInteger(n) && n >= 1) return n;
  }
  return undefined;
}

/**
 * Normalizes `GET /api/config/issues` from both legacy `cn.18`
 * (`{ severity, message, hint }`) and `H303-304-core` / `P-230`
 * (`{ issues: [{ severity, message, hint, field_path, line }] }`).
 */
export function normalizeConfigIssuesResponse(raw: unknown): ConfigIssueItem[] {
  const list = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.issues)
      ? raw.issues
      : [];

  const result: ConfigIssueItem[] = [];
  list.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const message = nonEmptyString(entry.message);
    if (!message) return;
    const hint = nonEmptyString(entry.hint) || undefined;
    const fieldPath =
      nonEmptyString(entry.field_path) ||
      nonEmptyString(entry.fieldPath) ||
      nonEmptyString(entry.path) ||
      undefined;
    const line =
      parseOptionalLine(entry.line) ??
      parseOptionalLine(entry.line_number) ??
      parseOptionalLine(entry.lineNumber);
    const code = nonEmptyString(entry.code) || undefined;
    result.push({
      id: code ? `${code}-${index}` : `issue-${index}`,
      severity: normalizeSeverity(entry.severity),
      message,
      hint,
      fieldPath,
      line,
      code,
    });
  });
  return result;
}

export function isConfigIssuesUnsupportedError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object" && "status" in error) {
    const st = (error as { status?: unknown }).status;
    if (st === 404 || st === 405 || st === 501) return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  return /\bHTTP\s+(?:404|405|501)\b/i.test(msg);
}

export function resolveConfigIssueTarget(issue: ConfigIssueItem): { path: string; label: string } {
  const haystack = `${issue.fieldPath ?? ""} ${issue.message} ${issue.hint ?? ""}`.toLowerCase();
  // Check domain-specific namespaces before generic `provider` matches (e.g. `voice.tts.provider`).
  if (/\b(?:voice|tts|stt|audio|speech|whisper|elevenlabs)\b/.test(haystack)) {
    return { path: "/voice", label: "前往语音配置修复" };
  }
  if (/\b(?:mcp|mcp_servers)\b/.test(haystack)) {
    return { path: "/mcp", label: "前往 MCP 配置修复" };
  }
  if (/\b(?:memory|hindsight|openviking)\b/.test(haystack)) {
    return { path: "/memory", label: "前往记忆配置修复" };
  }
  if (/\b(?:skill|skills)\b/.test(haystack)) {
    return { path: "/skills", label: "前往技能配置修复" };
  }
  if (/\b(?:web_search|browser|tavily|brave|firecrawl|duckduckgo|exa)\b/.test(haystack)) {
    return { path: "/web", label: "前往搜索与浏览配置" };
  }
  if (/\b(?:approvals|yolo|sandbox)\b/.test(haystack)) {
    return { path: "/security", label: "前往安全与隐私设置" };
  }
  if (/\b(?:cron|schedule)\b/.test(haystack)) {
    return { path: "/cron", label: "前往定时任务设置" };
  }
  if (
    /\b(?:model|models|provider|providers|custom_providers|fallback_providers|api_key|base_url|baseurl)\b/.test(
      haystack,
    )
  ) {
    return { path: "/models", label: "前往模型配置修复" };
  }
  return { path: "/config", label: "前往高级参数修复" };
}
