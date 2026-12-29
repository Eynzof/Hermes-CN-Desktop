import { useMemo, useState, type ReactNode } from "react";
import {
  AiSkillsIcon,
  AiToolsIcon,
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  DocFolderOpenIcon,
  ImGatewayIcon,
  ImRefreshIcon,
  SysFailIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  SysWarnIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import { useNavigate } from "react-router-dom";
import { Button } from "@hermes/shared-ui";
import { useStatus } from "@/hooks/use-status";
import { useConfig, useModelInfo } from "@/hooks/use-config";
import { useEnvVars } from "@/hooks/use-env";
import { useSkills } from "@/hooks/use-skills";
import { useMcpServers } from "@/hooks/use-mcp-servers";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { useLastUsedModel } from "@/lib/last-used-model";
import { getProviderEntry } from "@/lib/provider-catalog";
import { DiagnosticCopyButton } from "@/components/ui/diagnostic-copy-button";
import { Dot } from "@/components/ui/pill";
import s from "./health-grid.module.css";

const TOKEN_KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GLM_API_KEY", "DEEPSEEK_API_KEY"];

type Tone = "ok" | "warn" | "err";
type HealthVariant = "compact" | "page";
type HealthGroup = "runtime" | "model" | "extensions";

interface HealthGridProps {
  variant?: HealthVariant;
}

interface HealthItem {
  id: string;
  group: HealthGroup;
  label: string;
  tone: Tone;
  value: string;
  sub?: string;
  detail?: string;
  detailNode?: ReactNode;
  mono?: boolean;
  title?: string;
  actionTo?: string;
  actionLabel?: string;
}

interface HealthMetric {
  label: string;
  value: string;
  sub: string;
  tone: Tone;
}

function formatContextLength(n: number | undefined | null): string {
  if (!n || n <= 0) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(0)}M ctx`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k ctx`;
  return `${n} ctx`;
}

function originFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

function currentDashboardOrigin(statusHealthUrl: string | null | undefined): string {
  const runtimeConfig = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  return originFromUrl(runtimeConfig?.dashboardApiBaseUrl)
    ?? originFromUrl(runtimeConfig?.apiBaseUrl)
    ?? originFromUrl(statusHealthUrl)
    ?? "Dashboard";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toneLabel(tone: Tone): string {
  if (tone === "ok") return "正常";
  if (tone === "warn") return "需留意";
  return "异常";
}

function toneIcon(tone: Tone, size = 16): ReactNode {
  if (tone === "ok") return <SysSuccessIcon size={size} />;
  if (tone === "warn") return <SysWarnIcon size={size} />;
  return <SysFailIcon size={size} />;
}

function groupTitle(group: HealthGroup): string {
  if (group === "runtime") return "内核与路径";
  if (group === "model") return "模型与密钥";
  return "扩展能力";
}

function groupSub(group: HealthGroup): string {
  if (group === "runtime") return "内核、网关和本地数据目录。";
  if (group === "model") return "默认模型、密钥和服务商配置。";
  return "技能和 MCP 等扩展能力。";
}

function groupIcon(group: HealthGroup): ReactNode {
  if (group === "runtime") return <ImGatewayIcon size={16} />;
  if (group === "model") return <UiSlidersIcon size={16} />;
  return <AiSkillsIcon size={16} />;
}

function groupTone(items: HealthItem[]): Tone {
  if (items.some((item) => item.tone === "err")) return "err";
  if (items.some((item) => item.tone === "warn")) return "warn";
  return "ok";
}

function providerMap(config: Record<string, unknown> | undefined): Record<string, unknown> {
  const providers = config?.providers;
  return isRecord(providers) ? providers : {};
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function currentInlineCredential(
  config: Record<string, unknown> | undefined,
  currentProviderId: string,
): { source: "model" | "provider"; label: string } | null {
  const model = isRecord(config?.model) ? config.model : {};
  const configuredProviderId = nonEmptyString(model.provider);
  const modelKeyBelongsToCurrentProvider = !currentProviderId
    || !configuredProviderId
    || configuredProviderId === currentProviderId;
  if (modelKeyBelongsToCurrentProvider && nonEmptyString(model.api_key)) {
    return { source: "model", label: "当前模型的密钥已保存" };
  }

  if (!currentProviderId) return null;
  const provider = getProviderEntry(config, currentProviderId);
  if (!nonEmptyString(provider.api_key)) return null;
  return {
    source: "provider",
    label: `${nonEmptyString(provider.name) || currentProviderId} 的密钥已保存`,
  };
}

function findInvalidProviderApiKeys(providers: Record<string, unknown>): string[] {
  const invalid: string[] = [];
  for (const [name, cfg] of Object.entries(providers)) {
    if (!isRecord(cfg)) continue;
    const key = typeof cfg.api_key === "string" ? cfg.api_key.trim() : "";
    if (key && /^https?:\/\//i.test(key)) invalid.push(name);
  }
  return invalid;
}

function formatTokenNames(keys: string[]): string {
  return keys.map((key) => key.toLowerCase().replace(/_api_key/g, "")).join(" · ");
}

function healthDigestText(counts: { ok: number; warn: number; err: number }, total: number): string {
  const parts = [`${counts.ok}/${total} 项正常`];
  if (counts.warn > 0) parts.push(`${counts.warn} 项需留意`);
  if (counts.err > 0) parts.push(`${counts.err} 项异常`);
  return parts.join(" · ");
}

function buildDiagnosticsPayload(input: {
  status: ReturnType<typeof useStatus>["data"];
  modelInfo: ReturnType<typeof useModelInfo>["data"];
  env: ReturnType<typeof useEnvVars>["data"];
  skills: ReturnType<typeof useSkills>["data"];
  mcp: ReturnType<typeof useMcpServers>["data"];
  providerTotal: number;
  invalidProviders: string[];
  counts: { ok: number; warn: number; err: number };
}) {
  const envSummary = input.env
    ? Object.fromEntries(
        Object.entries(input.env).map(([key, info]) => [
          key,
          {
            is_set: info.is_set,
            category: info.category,
            tools: info.tools,
          },
        ]),
      )
    : null;

  return JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      summary: input.counts,
      dashboard: input.status
        ? {
            version: input.status.version,
            hermes_home: input.status.hermes_home ?? null,
            config_path: input.status.config_path ?? null,
            env_path: input.status.env_path ?? null,
            gateway_running: input.status.gateway_running,
            gateway_state: input.status.gateway_state,
            gateway_health_url: input.status.gateway_health_url,
            active_sessions: input.status.active_sessions,
          }
        : null,
      model: input.modelInfo ?? null,
      env: envSummary,
      skills: input.skills
        ? {
            total: input.skills.length,
            enabled: input.skills.filter((skill) => skill.enabled).length,
          }
        : null,
      mcp: input.mcp?.summary ?? null,
      providers: {
        total: input.providerTotal,
        invalidApiKeyLooksLikeUrl: input.invalidProviders,
      },
    },
    null,
    2,
  );
}

function HealthItemCard({ item, onNavigate }: { item: HealthItem; onNavigate: (to: string) => void }) {
  const title = item.title ?? [item.value, item.sub, item.detail].filter(Boolean).join(" · ");
  const content = (
    <>
      <div className={s.itemTop}>
        <span className={s.itemLabel}>{item.label}</span>
        <span className={s.itemTone} data-tone={item.tone}>{toneLabel(item.tone)}</span>
      </div>
      <div className={s.itemValue} data-mono={item.mono ? "true" : undefined}>{item.value}</div>
      {item.sub && <div className={s.itemSub}>{item.sub}</div>}
      {(item.detailNode || item.detail) && (
        <p className={s.itemDetail}>{item.detailNode ?? item.detail}</p>
      )}
      {item.actionTo && (
        <span className={s.itemAction}>
          {item.actionLabel ?? "去处理"}
          <CtrlArrowRightIcon size={12} aria-hidden="true" />
        </span>
      )}
    </>
  );

  if (item.actionTo) {
    const actionTo = item.actionTo;
    return (
      <button
        type="button"
        className={s.item}
        data-tone={item.tone}
        data-action="true"
        title={title}
        aria-label={`${item.label}: ${item.value}${item.sub ? `，${item.sub}` : ""}`}
        onClick={() => onNavigate(actionTo)}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={s.item} data-tone={item.tone} title={title}>
      {content}
    </div>
  );
}

function MetricCard({ metric }: { metric: HealthMetric }) {
  return (
    <div className={s.metric} data-tone={metric.tone}>
      <div className={s.metricLabel}>{metric.label}</div>
      <div className={s.metricValue}>{metric.value}</div>
      <div className={s.metricSub}>{metric.sub}</div>
    </div>
  );
}

export function HealthGrid({ variant = "compact" }: HealthGridProps) {
  const navigate = useNavigate();
  const [expandedAll, setExpandedAll] = useState(false);
  const statusQuery = useStatus();
  const modelInfoQuery = useModelInfo();
  const configQuery = useConfig();
  const envQuery = useEnvVars();
  const skillsQuery = useSkills();
  const mcpQuery = useMcpServers();
  const oauthQuery = useOAuthProviders();
  const status = statusQuery.data;
  const modelInfo = modelInfoQuery.data;
  const config = configQuery.data;
  const env = envQuery.data;
  const skills = skillsQuery.data;
  const mcp = mcpQuery.data;
  const oauthProviders = oauthQuery.data;
  const lastUsedModel = useLastUsedModel();

  const health = useMemo(() => {
    // `gateway_running` is the *PTY daemon* status — a Python subprocess
    // the dashboard *can* spawn for the embedded chat tab. The desktop now
    // talks to the dashboard's official /api/ws directly or through the Rust
    // relay, so the daemon may still stay "stopped" by design. The real health
    // signal here is whether the dashboard responded to /api/status.
    const dashboardReachable = !!status;
    const daemonRunning = status?.gateway_running === true;
    const gatewayState = status?.gateway_state || (daemonRunning ? "running" : "stopped");
    const dashboardOrigin = currentDashboardOrigin(status?.gateway_health_url);

    const setTokens = env ? TOKEN_KEYS.filter((key) => env[key]?.is_set) : [];
    const anyTokenSet = setTokens.length > 0;

    const modelName = lastUsedModel?.model || modelInfo?.model || "—";
    const currentProviderId = modelInfo?.provider || lastUsedModel?.provider || "";
    const currentOAuthProvider = oauthProviders?.find((provider) => provider.id === currentProviderId);
    const currentOAuthLoggedIn = currentOAuthProvider?.status.logged_in === true;
    const inlineCredential = currentInlineCredential(config, currentProviderId);
    const anyModelCredential = anyTokenSet || currentOAuthLoggedIn || inlineCredential !== null;
    const ctxLabel = formatContextLength(
      lastUsedModel?.contextWindow
        ?? modelInfo?.effective_context_length
        ?? modelInfo?.auto_context_length,
    );

    const skillsTotal = skills?.length ?? 0;
    const skillsEnabled = skills?.filter((skill) => skill.enabled).length ?? 0;
    const mcpTotal = mcp?.summary.total ?? 0;
    const mcpEnabled = mcp?.summary.enabled ?? 0;

    const providers = providerMap(config);
    const invalidProviders = findInvalidProviderApiKeys(providers);
    const providerTotal = Object.keys(providers).length;
    const providersOk = currentOAuthLoggedIn || (providerTotal > 0 && invalidProviders.length === 0);

    const items: HealthItem[] = [
      {
        id: "gateway",
        group: "runtime",
        label: "内核与网关",
        tone: statusQuery.isError ? "err" : dashboardReachable ? "ok" : "warn",
        value: dashboardOrigin,
        sub: statusQuery.isError
          ? "服务未响应"
          : dashboardReachable
            ? daemonRunning
              ? "网关运行中"
              : "内核就绪"
            : "正在连接",
        detail: dashboardReachable
          ? "对话服务运行正常。"
          : "如果一直显示“正在连接”，请确认内核已启动，或前往「内核管理」重启网关。",
        mono: true,
        title: dashboardReachable ? "内核连接正常" : "内核未连接",
      },
      {
        id: "home",
        group: "runtime",
        label: "数据目录",
        tone: status?.hermes_home ? "ok" : "warn",
        value: status?.hermes_home || "—",
        sub: status?.hermes_home ? "已找到数据目录" : "正在读取数据目录…",
        detail: status?.config_path || status?.env_path
          ? `配置：${status?.config_path ?? "—"}；环境变量：${status?.env_path ?? "—"}`
          : "当前档案的配置、对话和环境变量都保存在这里。",
        detailNode: status?.config_path || status?.env_path ? (
          <>
            <span className={s.detailPathRow}>
              <span className={s.detailPathKey}>配置：</span>
              <span className={s.detailPathValue}>{status?.config_path ?? "—"}</span>
            </span>
            <span className={s.detailPathRow}>
              <span className={s.detailPathKey}>环境变量：</span>
              <span className={s.detailPathValue}>{status?.env_path ?? "—"}</span>
            </span>
          </>
        ) : undefined,
        mono: true,
      },
      {
        id: "model",
        group: "model",
        label: "默认模型",
        tone: modelName !== "—" ? "ok" : "warn",
        value: modelName,
        sub: modelName !== "—" ? ctxLabel : "还没有选择模型",
        detail: modelName !== "—"
          ? `服务商：${lastUsedModel?.providerName ?? lastUsedModel?.provider ?? modelInfo?.provider ?? "—"}`
          : "没有默认模型时，新对话可能发不出去。",
        mono: true,
        actionTo: modelName === "—" ? "/models" : undefined,
        actionLabel: "配置模型",
      },
      {
        id: "token",
        group: "model",
        label: "模型密钥",
        tone: envQuery.isError ? "err" : env ? (anyModelCredential ? "ok" : "warn") : "warn",
        value: envQuery.isError ? "读取失败" : env ? (anyModelCredential ? "已配置" : "未配置") : "检测中",
        sub: currentOAuthLoggedIn
          ? `${currentOAuthProvider?.name ?? currentProviderId} OAuth 已连接`
          : inlineCredential
            ? inlineCredential.label
            : anyTokenSet
              ? formatTokenNames(setTokens)
              : "调用模型需要 API Key 或 OAuth 登录",
        detail: currentOAuthLoggedIn
          ? "当前主模型通过 OAuth 登录，不需要另外填 API Key。"
          : inlineCredential
            ? "密钥保存在当前档案的模型或服务商配置里。这里只检查是否存在，不会显示密钥内容。"
            : anyTokenSet
              ? "只显示已设置的变量名，不会显示密钥内容。"
              : "可以到“模型”页填写 API Key，或登录支持 OAuth 的服务商。",
        actionTo: anyModelCredential ? undefined : "/models",
        actionLabel: "去配置",
      },
      {
        id: "provider",
        group: "model",
        label: "服务商配置",
        tone: providersOk ? "ok" : "warn",
        value: currentOAuthLoggedIn
          ? "OAuth 有效"
          : providerTotal === 0
          ? "未配置"
          : invalidProviders.length > 0
            ? `${invalidProviders.length} / ${providerTotal} 个有问题`
            : `${providerTotal} 个有效`,
        sub: currentOAuthLoggedIn
          ? `${currentProviderId} 已通过 OAuth 登录`
          : invalidProviders.length > 0
          ? `API Key 填成了网址：${invalidProviders.join("、")}`
          : providerTotal === 0
            ? "还没有服务商配置"
            : "API Key 格式正常",
        detail: currentOAuthLoggedIn
          ? "当前服务商通过 OAuth 登录，不需要 API Key。"
          : invalidProviders.length > 0
          ? "这些服务商的 API Key 填成了网址，请求时会导致认证失败。请到「主模型」页修改。"
          : providerTotal === 0
            ? "在「主模型」页选好服务商并保存后，会自动生成配置。"
            : "这里只检查格式，额度和连通性请到「主模型」页测试。",
        actionTo: providersOk ? undefined : "/models",
        actionLabel: "修正配置",
      },
      {
        id: "skills",
        group: "extensions",
        label: "技能",
        tone: skillsQuery.isError ? "err" : skills ? "ok" : "warn",
        value: skillsQuery.isError ? "读取失败" : skills ? `${skillsEnabled} 个已启用` : "检测中",
        sub: skills ? `共 ${skillsTotal} 个` : "正在读取技能列表…",
        detail: skillsEnabled > 0
          ? "在输入框输入 / 就能使用已启用的技能。"
          : "不启用技能也能正常对话，只是少了一些专项能力。",
      },
      {
        id: "mcp",
        group: "extensions",
        label: "MCP 服务",
        tone: mcpQuery.isError ? "err" : mcp ? "ok" : "warn",
        value: mcpQuery.isError ? "读取失败" : mcp ? `${mcpEnabled} / ${mcpTotal}` : "检测中",
        sub: mcpQuery.isError ? "请重启内核" : mcp ? (mcpTotal === 0 ? "未配置" : `共 ${mcpTotal} 个`) : "正在读取 MCP 列表…",
        detail: mcpQuery.isError
          ? "内核没有返回 MCP 列表，通常是还没加载完或状态过期了，重启内核一般可以解决。"
          : mcpTotal === 0
            ? "没有 MCP 也能正常对话，需要外部工具时再添加。"
            : "已启用的 MCP 会作为外部工具供 Hermes 调用。",
        mono: Boolean(mcp),
      },
    ];

    const counts = { ok: 0, warn: 0, err: 0 };
    for (const item of items) {
      counts[item.tone] += 1;
    }
    const overallTone: Tone = counts.err > 0 ? "err" : counts.warn > 0 ? "warn" : "ok";
    const summaryLabel = overallTone === "err"
      ? `${counts.err} 项异常`
      : overallTone === "warn"
        ? `${counts.warn} 项需留意`
        : "一切正常";
    const summarySub = healthDigestText(counts, items.length);

    return {
      items,
      counts,
      overallTone,
      summaryLabel,
      summarySub,
      providerTotal,
      invalidProviders,
      metrics: [
        { label: "正常项", value: String(counts.ok), sub: `共 ${items.length} 项`, tone: "ok" as Tone },
        { label: "需留意", value: String(counts.warn), sub: counts.warn ? "建议尽快处理" : "无需处理", tone: counts.warn ? "warn" as Tone : "ok" as Tone },
        { label: "异常项", value: String(counts.err), sub: counts.err ? "会影响正常使用" : "未发现异常", tone: counts.err ? "err" as Tone : "ok" as Tone },
      ] satisfies HealthMetric[],
    };
  }, [config, env, envQuery.isError, lastUsedModel, mcp, mcpQuery.isError, modelInfo, oauthProviders, skills, skillsQuery.isError, status, statusQuery.isError]);

  const isRefreshing = statusQuery.isFetching
    || modelInfoQuery.isFetching
    || configQuery.isFetching
    || envQuery.isFetching
    || oauthQuery.isFetching
    || skillsQuery.isFetching
    || mcpQuery.isFetching;

  const refreshAll = () => {
    void Promise.all([
      statusQuery.refetch(),
      modelInfoQuery.refetch(),
      configQuery.refetch(),
      envQuery.refetch(),
      oauthQuery.refetch(),
      skillsQuery.refetch(),
      mcpQuery.refetch(),
    ]);
  };

  const openHermesHome = () => {
    if (!status?.hermes_home || !window.hermesDesktop?.openWorkspacePath) return;
    void window.hermesDesktop.openWorkspacePath({ path: status.hermes_home }).catch(() => undefined);
  };

  const attentionItems = health.items.filter((item) => item.tone !== "ok");
  const groups: HealthGroup[] = ["runtime", "model", "extensions"];

  if (variant === "page") {
    return (
      <section className={s.root} data-variant="page">
        <div className={s.hero} data-tone={health.overallTone}>
          <div className={s.heroMark} data-tone={health.overallTone} aria-hidden="true">
            {toneIcon(health.overallTone, 24)}
          </div>
          <div className={s.heroBody}>
            <div className={s.eyebrow}>桌面端健康检查</div>
            <h2>{health.summaryLabel}</h2>
            <p>
              {status
                ? `内核运行正常，版本 ${status.version}，有 ${status.active_sessions} 个活跃对话。下面是内核、模型和扩展能力的实时检查结果。`
                : statusQuery.isError
                  ? "读不到内核状态，请先确认内核已经启动。"
                  : "正在检查内核、模型配置、环境变量、技能和 MCP…"}
            </p>
          </div>
          <div className={s.heroActions}>
            <Button
              variant="outline"
              size="md"
              type="button"
              onClick={refreshAll}
              loading={isRefreshing}
              leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
            >
              刷新检查
            </Button>
            <DiagnosticCopyButton
              text={() => buildDiagnosticsPayload({
                status,
                modelInfo,
                env,
                skills,
                mcp,
                providerTotal: health.providerTotal,
                invalidProviders: health.invalidProviders,
                counts: health.counts,
              })}
            />
            <Button
              variant="outline"
              size="md"
              type="button"
              onClick={openHermesHome}
              disabled={!status?.hermes_home || !window.hermesDesktop?.openWorkspacePath}
              leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
            >
              打开数据目录
            </Button>
          </div>
        </div>

        <div className={s.metrics}>
          {health.metrics.map((metric) => <MetricCard key={metric.label} metric={metric} />)}
        </div>

        <div className={s.pageGrid}>
          <div className={s.groups}>
            {groups.map((group) => {
              const groupItems = health.items.filter((item) => item.group === group);
              const tone = groupTone(groupItems);
              return (
                <section className={s.group} key={group} data-tone={tone}>
                  <div className={s.groupHead}>
                    <div className={s.groupIcon} data-tone={tone} aria-hidden="true">{groupIcon(group)}</div>
                    <div>
                      <h3>{groupTitle(group)}</h3>
                      <p>{groupSub(group)}</p>
                    </div>
                    <span className={s.groupStatus} data-tone={tone}>{toneLabel(tone)}</span>
                  </div>
                  <div className={s.itemGrid}>
                    {groupItems.map((item) => <HealthItemCard key={item.id} item={item} onNavigate={navigate} />)}
                  </div>
                </section>
              );
            })}
          </div>

          <aside className={s.aside} aria-label="健康检查建议">
            <div className={s.asideCard}>
              <div className={s.asideHead}>
                <AiToolsIcon size={16} aria-hidden="true" />
                <span>建议处理顺序</span>
              </div>
              {attentionItems.length > 0 ? (
                <div className={s.fixList}>
                  {attentionItems.map((item) => (
                    <button
                      key={item.id}
                      className={s.fixItem}
                      type="button"
                      data-tone={item.tone}
                      onClick={() => item.actionTo ? navigate(item.actionTo) : undefined}
                      disabled={!item.actionTo}
                    >
                      <span className={s.fixIcon} aria-hidden="true">{toneIcon(item.tone, 14)}</span>
                      <span className={s.fixText}>
                        <strong>{item.label}</strong>
                        <span>{item.sub ?? item.value}</span>
                      </span>
                      {item.actionTo && <CtrlArrowRightIcon size={12} aria-hidden="true" />}
                    </button>
                  ))}
                </div>
              ) : (
                <div className={s.emptyState}>
                  <SysShieldOkIcon size={20} aria-hidden="true" />
                  <span>没有需要处理的问题，可以直接开始对话。</span>
                </div>
              )}
            </div>
          </aside>
        </div>
      </section>
    );
  }

  const visibleCompactItems = expandedAll ? health.items : attentionItems;

  return (
    <section className={s.root} data-variant="compact">
      <button
        type="button"
        className={s.compactHead}
        data-tone={health.overallTone}
        data-expanded={expandedAll ? "true" : undefined}
        aria-expanded={expandedAll}
        onClick={() => setExpandedAll((prev) => !prev)}
      >
        <div className={s.compactMain}>
          <Dot tone={health.overallTone} />
          <span className={s.compactTitle}>{health.summaryLabel}</span>
          <span className={s.compactSub}>{health.summarySub}</span>
        </div>
        <span className={s.compactMeta}>
          <span>{expandedAll ? "收起详情" : "展开全部"}</span>
          {expandedAll ? <CtrlChevronUpIcon size={12} aria-hidden="true" /> : <CtrlChevronDownIcon size={12} aria-hidden="true" />}
        </span>
      </button>
      {visibleCompactItems.length > 0 ? (
        <div className={s.itemGrid}>
          {visibleCompactItems.map((item) => (
            <HealthItemCard key={item.id} item={item} onNavigate={navigate} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
