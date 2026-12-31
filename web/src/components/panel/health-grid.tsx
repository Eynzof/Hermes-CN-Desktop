import { useMemo, useState, type ReactNode } from "react";
import {
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
} from "@hermes/icons";
import { useNavigate } from "react-router-dom";
import { useStatus } from "@/hooks/use-status";
import { useConfig, useModelInfo } from "@/hooks/use-config";
import { useEnvVars } from "@/hooks/use-env";
import { useSkills } from "@/hooks/use-skills";
import { useMcpServers } from "@/hooks/use-mcp-servers";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { useLastUsedModel } from "@/lib/last-used-model";
import { getProviderEntry } from "@/lib/provider-catalog";
import { CommunityDoctor } from "@/components/health/community-doctor";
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

function CompactHealthGrid() {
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

    const skillsList = Array.isArray(skills) ? skills : [];
    const skillsTotal = skillsList.length;
    const skillsEnabled = skillsList.filter((skill) => skill.enabled).length;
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
        mono: true,
      },
      {
        id: "model",
        group: "model",
        label: "默认模型",
        tone: modelName !== "—" ? "ok" : "warn",
        value: modelName,
        sub: modelName !== "—" ? ctxLabel : "还没有选择模型",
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
      },
      {
        id: "mcp",
        group: "extensions",
        label: "MCP 服务",
        tone: mcpQuery.isError ? "err" : mcp ? "ok" : "warn",
        value: mcpQuery.isError ? "读取失败" : mcp ? `${mcpEnabled} / ${mcpTotal}` : "检测中",
        sub: mcpQuery.isError ? "请重启内核" : mcp ? (mcpTotal === 0 ? "未配置" : `共 ${mcpTotal} 个`) : "正在读取 MCP 列表…",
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

    return { items, counts, overallTone, summaryLabel, summarySub };
  }, [config, env, envQuery.isError, lastUsedModel, mcp, mcpQuery.isError, modelInfo, oauthProviders, skills, skillsQuery.isError, status, statusQuery.isError]);

  const attentionItems = health.items.filter((item) => item.tone !== "ok");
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

export function HealthGrid({ variant = "compact" }: HealthGridProps) {
  if (variant === "page") {
    return <CommunityDoctor />;
  }
  return <CompactHealthGrid />;
}
