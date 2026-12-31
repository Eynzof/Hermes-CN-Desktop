import {
  AiDatabaseIcon,
  AiModelIcon,
  SysActivityIcon,
  SysFailIcon,
  SysSuccessIcon,
} from "@hermes/icons";
import { Button, LoadingState } from "@hermes/shared-ui";
import type { MemoryProviderRuntimeStatusResponse } from "@hermes/protocol";
import type { VisibleMemoryProvider } from "@/hooks/use-memory";
import { classifyOperationError } from "@/lib/error-normalizer";
import { isRouteUnsupportedError } from "@/lib/http-error";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";
import {
  WANDER_MEMORY_NOT_INSTALLED_HINT,
  asRecord,
  compactHealthDetail,
  formatCheckedAt,
  formatMemoryDetailValue,
  humanizeKey,
  humanizeMemoryDetailKey,
  isLocalSqliteMemoryStatus,
  isPendingSessionBind,
  isReadyLocalSqliteInactive,
  memoryBackendState,
  numericValue,
} from "./memory-backend-utils";
import { MemoryConsoleDialog } from "./memory-console-dialog";
import s from "./memory-backends.module.css";

interface Props {
  provider: VisibleMemoryProvider;
  status?: MemoryProviderRuntimeStatusResponse;
  statusError?: unknown;
  statusErrorMessage?: string;
  notInstalled?: boolean;
  loading: boolean;
  refreshing: boolean;
  onRefresh(): void;
}

function textValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "正常" : "异常";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function Metric({ label, value }: { label: string; value: unknown }) {
  return (
    <div className={s.metric}>
      <strong>{textValue(value)}</strong>
      <span>{label}</span>
    </div>
  );
}

function HealthRows({ values }: { values: Record<string, unknown> }) {
  return (
    <div className={s.healthRows}>
      {Object.entries(values).map(([key, raw]) => {
        const record = asRecord(raw);
        const status = String(record.status ?? raw ?? "");
        const healthy = record.is_healthy !== false
          && record.has_errors !== true
          && !["error", "failed", "unhealthy"].includes(status.toLowerCase());
        return (
          <div key={key} data-healthy={healthy ? "true" : "false"}>
            {healthy ? <SysSuccessIcon size={12} /> : <SysFailIcon size={12} />}
            <span>{humanizeKey(key)}</span>
            <small>{compactHealthDetail(record.status, healthy)}</small>
          </div>
        );
      })}
    </div>
  );
}

function collectModels(value: unknown, prefix = ""): Array<{ label: string; provider: string; model: string }> {
  const record = asRecord(value);
  const model = typeof record.model === "string" ? record.model : "";
  const provider = typeof record.provider === "string" ? record.provider : "";
  const current = model || provider ? [{ label: prefix || "model", provider, model }] : [];
  return Object.entries(record).reduce<Array<{ label: string; provider: string; model: string }>>((items, [key, child]) => {
    if (key === "details") return items;
    if (child && typeof child === "object") {
      items.push(...collectModels(child, prefix ? `${prefix} · ${key}` : key));
    }
    return items;
  }, current);
}

function OpenVikingStatus({ status }: { status: MemoryProviderRuntimeStatusResponse }) {
  if (status.details?.kind !== "openviking") return null;
  const details = status.details;
  const memoryStats = details.memory_stats;
  const summary = details.summary;
  const counts = asRecord(summary.context_counts);
  const categories = asRecord(memoryStats.by_category);
  const staleness = asRecord(memoryStats.staleness);

  return (
    <div className={s.monitorStack}>
      <div className={s.metricGrid}>
        <Metric label="记忆" value={memoryStats.total_memories ?? counts.memories ?? 0} />
        <Metric label="文件" value={counts.resources ?? counts.files ?? 0} />
        <Metric label="技能" value={counts.skills ?? 0} />
        <Metric label="近期任务" value={details.tasks.length} />
      </div>

      <div className={s.monitorGrid}>
        <section className={s.monitorCard}>
          <h4><SysActivityIcon size={16} /> 就绪检查</h4>
          <HealthRows values={details.ready_checks} />
        </section>
        <section className={s.monitorCard}>
          <h4><AiDatabaseIcon size={16} /> 组件健康</h4>
          <HealthRows values={details.components} />
        </section>
      </div>

      {(Object.keys(categories).length > 0 || Object.keys(staleness).length > 0) && (
        <section className={s.monitorCard}>
          <h4><AiDatabaseIcon size={16} /> 记忆分布</h4>
          <div className={s.tagMetrics}>
            {Object.entries(categories).map(([key, value]) => <span key={key}>{humanizeKey(key)} <strong>{textValue(value)}</strong></span>)}
            {Object.entries(staleness).map(([key, value]) => <span key={`stale-${key}`}>{humanizeKey(key)} <strong>{textValue(value)}</strong></span>)}
          </div>
        </section>
      )}

      {details.model_usage.length > 0 && (
        <section className={s.monitorCard}>
          <h4><AiModelIcon size={16} /> 模型使用</h4>
          <div className={s.tableWrap}>
            <table><thead><tr><th>类型</th><th>模型</th><th>服务商</th><th>调用</th><th>Token</th></tr></thead>
              <tbody>{details.model_usage.map((item, index) => (
                <tr key={`${item.kind}-${item.model}-${index}`}><td>{item.kind}</td><td>{item.model}</td><td>{item.provider}</td><td>{item.calls}</td><td>{item.total_tokens.toLocaleString()}</td></tr>
              ))}</tbody></table>
          </div>
        </section>
      )}

      {details.queue_usage.length > 0 && (
        <section className={s.monitorCard}>
          <h4><SysActivityIcon size={16} /> 队列</h4>
          <div className={s.tableWrap}>
            <table><thead><tr><th>队列</th><th>等待</th><th>处理中</th><th>已处理</th><th>错误</th></tr></thead>
              <tbody>{details.queue_usage.map((item) => (
                <tr key={item.queue}><td>{item.queue}</td><td>{item.pending}</td><td>{item.in_progress}</td><td>{item.processed}</td><td data-error={item.errors > 0 ? "true" : undefined}>{item.errors}</td></tr>
              ))}</tbody></table>
          </div>
        </section>
      )}
    </div>
  );
}

function HindsightStatus({ status }: { status: MemoryProviderRuntimeStatusResponse }) {
  if (status.details?.kind !== "hindsight") return null;
  const details = status.details;
  const stats = details.stats;
  const runtimeConfig = asRecord(details.runtime_config);
  const models = collectModels(runtimeConfig.model_stack);

  return (
    <div className={s.monitorStack}>
      <div className={s.metricGrid}>
        <Metric label="事实" value={stats.total_nodes ?? asRecord(details.bank).fact_count ?? 0} />
        <Metric label="文档" value={stats.total_documents ?? 0} />
        <Metric label="观察记录" value={stats.total_observations ?? 0} />
        <Metric label="待处理" value={numericValue(stats.pending_operations) + numericValue(stats.pending_consolidation)} />
        <Metric label="失败" value={numericValue(stats.failed_operations) + numericValue(stats.failed_consolidation)} />
      </div>

      <div className={s.monitorGrid}>
        <section className={s.monitorCard}>
          <h4><SysActivityIcon size={16} /> API 与数据库</h4>
          <HealthRows values={details.health} />
        </section>
        <section className={s.monitorCard}>
          <h4><AiDatabaseIcon size={16} /> 当前 Bank</h4>
          <div className={s.bankSummary}>
            <strong>{details.bank_id || "—"}</strong>
            <span>{String(asRecord(details.bank).name ?? "未返回 Bank 详情")}</span>
            <small>共 {details.banks_count} 个 Bank</small>
          </div>
        </section>
      </div>

      {models.length > 0 && (
        <section className={s.monitorCard}>
          <h4><AiModelIcon size={16} /> 模型栈</h4>
          <div className={s.modelGrid}>
            {models.map((model, index) => (
              <div key={`${model.label}-${index}`}>
                <span>{humanizeKey(model.label)}</span>
                <strong>{model.model || "默认模型"}</strong>
                <small>{model.provider || "未指定服务商"}</small>
              </div>
            ))}
          </div>
        </section>
      )}

      {!details.runtime_config && status.reachable && (
        <div className={s.compatNotice}>当前版本的 Hindsight 不提供运行配置，基本状态和 Bank 统计仍可查看。</div>
      )}
    </div>
  );
}

function GenericPluginStatus({ status }: { status: MemoryProviderRuntimeStatusResponse }) {
  if (status.details?.kind !== "custom") {
    return null;
  }
  const entries = Object.entries(status.details as Record<string, unknown>).filter(
    ([key, val]) => key !== "kind" && key !== "providerKind" && val !== undefined && typeof val !== "object",
  );
  if (entries.length === 0) return null;
  return (
    <div className={s.monitorStack}>
      <div className={s.metricGrid}>
        {entries.map(([key, val]) => (
          <Metric
            key={key}
            label={humanizeMemoryDetailKey(key, status)}
            value={formatMemoryDetailValue(key, val, status)}
          />
        ))}
      </div>
    </div>
  );
}

const LOCAL_GRAPH_SAFE_STATUS_ERRORS: Readonly<Record<string, string>> = {
  uninitialized: "本机记忆库尚未初始化，将在下次对话启动时自动建立。",
  host_restarted_unbound: "宿主重启后暂为只读，将在下次会话自动恢复写入权限。",
  read_only: "当前记忆库处于只读模式，暂停写入新记录。",
  permission_denied: "本地记忆存储目录无读写权限，请检查系统目录权限后重试。",
  sqlite_corrupt: "本机记忆库校验异常，请先备份数据后重试或恢复内置记忆。",
  busy: "本机记忆库正在后台整理，请稍后刷新状态。",
  locked: "本机记忆库正在被其他任务占用，请稍后重试。",
};

// Detect POSIX absolute paths (/var/lib/..., /Volumes/..., /etc/...), home-relative (~/...),
// file:// URIs, Windows drive paths (C:\..., C:/...), UNC shares (\\host\share), and traversal (../).
const RAW_ERROR_PATH_RE =
  /(?:file:\/\/|(?:^|[^A-Za-z0-9/.])(?:~\/|\/(?:[A-Za-z0-9._-]+\/|[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8}\b|(?:etc|var|usr|opt|tmp|home|Users|Volumes|Library|System|private|root|mnt|srv|proc|dev|bin|sbin)(?:\/|$|\s|[^A-Za-z0-9._-])))|(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]|\\\\[A-Za-z0-9._-]+\\|\.\.[\\/])/i;

function formatProviderStatusNotice(
  raw: string | undefined,
  fallback: string,
  isLocalSqlite: boolean,
): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return fallback;
  // For local graph-memory provider, NEVER expose arbitrary raw status.error strings (P1-6).
  if (isLocalSqlite) {
    return LOCAL_GRAPH_SAFE_STATUS_ERRORS[trimmed.toLowerCase()] ?? fallback;
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  const looksRaw =
    !hasCjk ||
    trimmed.length > 120 ||
    /[{}[\]]|traceback|exception|error:|errno|sqlite:|local:|\.db\b/i.test(trimmed) ||
    RAW_ERROR_PATH_RE.test(trimmed);
  return looksRaw ? fallback : trimmed;
}

export function MemoryProviderStatus({
  provider,
  status,
  statusError,
  statusErrorMessage,
  notInstalled = false,
  loading,
  refreshing,
  onRefresh,
}: Props) {
  const hasStatusRealError =
    Boolean(statusError) && !isRouteUnsupportedError(statusError);
  const isWikiNotInstalled =
    !hasStatusRealError &&
    (notInstalled ||
      (!status &&
        provider === GRAPH_MEMORY_PROTOCOL.providerId &&
        isRouteUnsupportedError(statusError)));
  const resolvedStatusError =
    !status && hasStatusRealError
      ? statusErrorMessage ||
        classifyOperationError(statusError, {
          domain: "operation",
          fallbackTitle: "状态读取失败，请稍后重试",
        }).title
      : undefined;
  const state = isWikiNotInstalled
    ? { label: "未安装" as const, tone: "muted" as const }
    : resolvedStatusError
      ? { label: "运行异常" as const, tone: "error" as const }
      : memoryBackendState(status);
  const pendingBind = isPendingSessionBind(status);
  const readyInactive = isReadyLocalSqliteInactive(status);
  const isLocalSqlite = isLocalSqliteMemoryStatus(status);
  if (loading && !status) return <LoadingState variant="block" label="正在检测运行状态…" />;
  const showConsole =
    provider === "openviking" || provider === "hindsight" || Boolean(status?.console_url);
  const rawEndpoint = status?.endpoint?.trim() ?? "";
  const isLocalPathEndpoint = isLocalSqlite || /^(?:sqlite|local):/i.test(rawEndpoint);
  const endpointLabel = isLocalPathEndpoint ? "本机隔离存储" : (rawEndpoint || "未配置");

  return (
    <section className={s.statusSection}>
      <div className={s.statusToolbar}>
        <div>
          <span className={s.stateBadge} data-tone={state.tone}>{state.label}</span>
          {status?.error && status.healthy && <span className={s.partialBadge}>部分数据不可用</span>}
          <small>最后检查 {formatCheckedAt(status?.checked_at)}</small>
        </div>
        <div>
          {showConsole ? <MemoryConsoleDialog provider={provider} consoleUrl={status?.console_url} /> : null}
          <Button type="button" variant="outline" size="sm" loading={refreshing} onClick={onRefresh}>
            刷新状态
          </Button>
        </div>
      </div>

      {isWikiNotInstalled ? (
        <div
          className={s.infoNotice}
          role="status"
          data-testid="wander-memory-not-installed-notice"
        >
          {WANDER_MEMORY_NOT_INSTALLED_HINT}
        </div>
      ) : null}

      {resolvedStatusError ? (
        <div
          className={s.inlineError}
          role="alert"
          data-testid="memory-status-error"
        >
          运行状态读取失败：{resolvedStatusError}
        </div>
      ) : null}

      {status && (
        <div className={s.connectionStrip}>
          <span><strong>服务地址</strong>{endpointLabel}</span>
          <span><strong>版本</strong>{status.version || "未返回"}</span>
          {status.details?.kind === "openviking" && <span><strong>认证方式</strong>{status.details.auth_mode || "未返回"}</span>}
          {status.details?.kind === "hindsight" && <span><strong>运行模式</strong>{status.details.mode || "未返回"}</span>}
        </div>
      )}

      {pendingBind && (
        <div className={s.infoNotice} role="status" data-testid="memory-pending-bind-notice">
          个人记忆星图已启用。当前状态探针尚未绑定主会话实例，将在下次对话启动时自动挂载并恢复写入权限。
        </div>
      )}
      {!pendingBind && status?.configured && !status.reachable && (
        <div className={s.offlineNotice}>
          {formatProviderStatusNotice(
            status.error,
            "暂时连不上这个服务，请检查服务状态或本地目录权限。",
            isLocalSqlite,
          )}
        </div>
      )}
      {!pendingBind && !readyInactive && status?.reachable && !status.healthy && (
        <div className={s.inlineError}>
          {formatProviderStatusNotice(
            status.error,
            "服务报告了异常状态，请稍后刷新或查看运行日志。",
            isLocalSqlite,
          )}
        </div>
      )}
      {!pendingBind && status?.reachable && status.error && status.healthy && (
        <div className={s.compatNotice}>
          {formatProviderStatusNotice(
            status.error,
            "部分运行指标暂不可用，核心记忆功能正常。",
            isLocalSqlite,
          )}
        </div>
      )}

      {status && <OpenVikingStatus status={status} />}
      {status && <HindsightStatus status={status} />}
      {status && <GenericPluginStatus status={status} />}
    </section>
  );
}
