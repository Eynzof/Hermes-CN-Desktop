import { useMemo, useState, type ReactNode } from "react";
import {
  AiTerminalIcon,
  AiToolsIcon,
  CtrlChevronRightIcon,
  DocFolderOpenIcon,
  ImRefreshIcon,
  SysEnvIcon,
  SysFailIcon,
  SysHelpIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type {
  EnvironmentCheckCategory,
  EnvironmentCheckItem,
  EnvironmentCheckResult,
  EnvironmentCheckStatus,
} from "@hermes/protocol";
import { Button, LoadingState } from "@hermes/shared-ui";
import { DiagnosticCopyButton } from "@/components/ui/diagnostic-copy-button";
import { useEnvironmentCheck } from "@/hooks/use-environment-check";
import s from "./environment.module.css";

const CATEGORY_LABELS: Record<EnvironmentCheckCategory, string> = {
  core: "核心环境",
  runtime: "内置内核",
  tools: "本机工具",
  browser: "浏览器能力",
  paths: "路径",
};

const STATUS_LABELS: Record<EnvironmentCheckStatus, string> = {
  ok: "正常",
  warning: "需留意",
  error: "异常",
  unknown: "未知",
};

const CATEGORY_ORDER: EnvironmentCheckCategory[] = ["core", "runtime", "tools", "browser", "paths"];

export function summarizeEnvironmentItems(items: readonly EnvironmentCheckItem[]) {
  const errors = items.filter((item) => item.status === "error").length;
  const warnings = items.filter((item) => item.status === "warning").length;
  const requiredErrors = items.filter((item) => item.required && item.status === "error").length;
  const ok = items.filter((item) => item.status === "ok").length;
  return { errors, warnings, requiredErrors, ok, total: items.length };
}

function groupItems(items: readonly EnvironmentCheckItem[]) {
  const grouped = new Map<EnvironmentCheckCategory, EnvironmentCheckItem[]>();
  for (const item of items) {
    const list = grouped.get(item.category) ?? [];
    list.push(item);
    grouped.set(item.category, list);
  }
  return CATEGORY_ORDER.flatMap((category) => {
    const list = grouped.get(category);
    if (!list?.length) return [];
    return [{ category, items: list }];
  });
}

function formatGeneratedAt(value: number | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function diagnosticsPayload(data: EnvironmentCheckResult | undefined) {
  return JSON.stringify({ generatedAt: new Date().toISOString(), environment: data ?? null }, null, 2);
}

function hasItemDetails(item: EnvironmentCheckItem): boolean {
  return Boolean(item.version || item.path || item.details || item.recommendation);
}

function isUrlPath(value: string | undefined): boolean {
  if (!value) return false;
  return /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(value.trim());
}

function defaultExpandedForItem(item: EnvironmentCheckItem): boolean {
  return hasItemDetails(item) && (item.status === "error" || item.status === "warning");
}

function inlineVersionTag(item: EnvironmentCheckItem): string | null {
  const raw = item.version?.trim();
  if (!raw || raw.length > 24) return null;
  if (item.summary.toLowerCase().includes(raw.toLowerCase())) return null;
  return raw;
}

function groupMetaLabel(items: readonly EnvironmentCheckItem[]): string {
  const summary = summarizeEnvironmentItems(items);
  const parts = [`${summary.ok}/${summary.total} 正常`];
  if (summary.errors > 0) parts.push(`${summary.errors} 异常`);
  if (summary.warnings > 0) parts.push(`${summary.warnings} 需留意`);
  return parts.join(" · ");
}

export function EnvironmentSection({ showHeading = true }: { showHeading?: boolean }) {
  const query = useEnvironmentCheck();
  const data = query.data;
  const items = data?.items ?? [];
  const summary = summarizeEnvironmentItems(items);
  const grouped = useMemo(() => groupItems(items), [items]);
  const hasBridge = typeof window !== "undefined" && Boolean(window.hermesDesktop?.environmentCheck);
  const canOpenPath = typeof window !== "undefined" && Boolean(window.hermesDesktop?.openWorkspacePath);
  const healthy = summary.requiredErrors === 0 && summary.errors === 0;

  const [rowOverrides, setRowOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [pathsExpanded, setPathsExpanded] = useState(false);

  const expandableItems = useMemo(() => items.filter(hasItemDetails), [items]);
  const hasOverviewPaths = Boolean(data?.runtimeRoot || data?.hermesHome);

  const isItemExpanded = (item: EnvironmentCheckItem): boolean =>
    rowOverrides.has(item.id) ? Boolean(rowOverrides.get(item.id)) : defaultExpandedForItem(item);

  const allExpanded = Boolean(
    data &&
      (expandableItems.length > 0 || hasOverviewPaths) &&
      (!hasOverviewPaths || pathsExpanded) &&
      expandableItems.every((item) => isItemExpanded(item)),
  );

  const toggleItem = (id: string, currentlyExpanded: boolean) => {
    setRowOverrides((prev) => {
      const next = new Map(prev);
      next.set(id, !currentlyExpanded);
      return next;
    });
  };

  const toggleAll = () => {
    const nextExpanded = !allExpanded;
    setPathsExpanded(nextExpanded);
    setRowOverrides(() => {
      const next = new Map<string, boolean>();
      for (const item of expandableItems) {
        next.set(item.id, nextExpanded);
      }
      return next;
    });
  };

  const openPath = async (path: string | undefined) => {
    if (!path || !window.hermesDesktop?.openWorkspacePath) return;
    await window.hermesDesktop.openWorkspacePath({ path }).catch(() => undefined);
  };

  return (
    <div className={s.root}>
      {showHeading && <h2 className={s.heading}>本机环境</h2>}

      <div
        className={s.hero}
        data-ok={healthy && data ? "true" : undefined}
        data-has-error={summary.errors > 0 ? "true" : undefined}
      >
        <div className={s.heroMark}>
          {healthy ? <SysShieldOkIcon size={16} aria-hidden="true" /> : <SysEnvIcon size={16} aria-hidden="true" />}
        </div>
        <div className={s.heroBody}>
          <div className={s.heroTitleRow}>
            <h3 className={s.heroTitle}>
              {data ? (healthy ? "核心环境正常" : "有些环境项需要留意") : "正在读取环境状态…"}
            </h3>
            <span className={s.heroEyebrow}>本机环境与依赖检查</span>
          </div>
          <p className={s.heroDesc}>
            检查内核运行依赖及 Git、Node、ripgrep、ffmpeg、浏览器工具等可选组件，缺可选项不影响启动。
          </p>
        </div>
        <span
          className={s.heroBadge}
          data-tone={healthy && data ? "ok" : summary.errors > 0 ? "error" : undefined}
        >
          {data ? `${summary.ok}/${summary.total} 项正常` : query.isLoading ? "读取中" : "未连接"}
        </span>
      </div>

      <div className={s.actionBar}>
        <Button
          variant="outline"
          size="md"
          type="button"
          onClick={() => {
            setRowOverrides(new Map());
            void query.refetch();
          }}
          disabled={!hasBridge}
          loading={query.isFetching}
          leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
        >
          重新检查
        </Button>
        <DiagnosticCopyButton label="复制诊断 JSON" text={() => diagnosticsPayload(data)} />
        <Button
          variant="ghost"
          size="md"
          type="button"
          onClick={toggleAll}
          disabled={!data || (expandableItems.length === 0 && !hasOverviewPaths)}
        >
          {allExpanded ? "收起全部详情" : "展开全部详情"}
        </Button>
      </div>

      {!hasBridge && (
        <div className={s.message} data-tone="error">
          环境检查只能在桌面端使用。
        </div>
      )}
      {query.isError && (
        <div className={s.message} data-tone="error">
          环境检查失败：{query.error instanceof Error ? query.error.message : "未知错误"}
        </div>
      )}

      {data && (
        <div className={s.cards}>
          <DebugCard
            icon={<SysEnvIcon size={16} aria-hidden="true" />}
            title="环境概览"
            meta={data.currentProfile ? `当前档案：${data.currentProfile}` : undefined}
          >
            <div className={s.overviewGrid}>
              <MetricCell label="平台" value={`${data.platform}-${data.arch}`} />
              <MetricCell label="检查时间" value={formatGeneratedAt(data.generatedAtMs)} />
              <MetricCell
                label="正常"
                value={`${summary.ok}/${summary.total}`}
                tone={summary.total > 0 && summary.ok === summary.total ? "ok" : undefined}
              />
              <MetricCell
                label="必需异常"
                value={summary.requiredErrors}
                tone={summary.requiredErrors > 0 ? "error" : undefined}
              />
              <MetricCell
                label="全部问题"
                value={summary.errors}
                tone={summary.errors > 0 ? "error" : undefined}
              />
              <MetricCell
                label="需留意"
                value={summary.warnings}
                tone={summary.warnings > 0 ? "warning" : undefined}
              />
            </div>

            {hasOverviewPaths && (
              <div className={s.pathsSection}>
                <Button
                  type="button"
                  variant="plain"
                  className={s.pathsToggle}
                  aria-expanded={pathsExpanded}
                  aria-controls={pathsExpanded ? "env-overview-paths" : undefined}
                  onClick={() => setPathsExpanded((prev) => !prev)}
                >
                  <span className={s.pathsToggleLeft}>
                    <span className={s.chevronSlot} data-expanded={pathsExpanded ? "true" : undefined} aria-hidden="true">
                      <CtrlChevronRightIcon size={12} />
                    </span>
                    <span>{pathsExpanded ? "目录路径 · 点击收起" : "目录路径 · 点击展开"}</span>
                  </span>
                  <span className={s.pathsToggleHint}>内核安装目录与数据目录</span>
                </Button>
                {pathsExpanded && (
                  <div id="env-overview-paths" className={s.pathsPanel}>
                    <OverviewPathRow
                      label="内核安装目录"
                      value={data.runtimeRoot}
                      canOpenPath={canOpenPath}
                      onOpenPath={openPath}
                    />
                    <OverviewPathRow
                      label="数据目录（HERMES_HOME）"
                      value={data.hermesHome}
                      canOpenPath={canOpenPath}
                      onOpenPath={openPath}
                    />
                  </div>
                )}
              </div>
            )}
          </DebugCard>

          {grouped.map((group) => (
            <DebugCard
              key={group.category}
              icon={categoryIcon(group.category)}
              title={CATEGORY_LABELS[group.category]}
              meta={groupMetaLabel(group.items)}
            >
              <div className={s.rowList}>
                {group.items.map((item) => (
                  <EnvironmentItemRow
                    key={item.id}
                    item={item}
                    expanded={isItemExpanded(item)}
                    canOpenPath={canOpenPath}
                    onToggle={toggleItem}
                    onOpenPath={openPath}
                  />
                ))}
              </div>
            </DebugCard>
          ))}
        </div>
      )}

      {!data && query.isLoading && <LoadingState variant="block" label="正在检查本机环境…" />}
    </div>
  );
}

function EnvironmentItemRow({
  item,
  expanded,
  canOpenPath,
  onToggle,
  onOpenPath,
}: {
  item: EnvironmentCheckItem;
  expanded: boolean;
  canOpenPath: boolean;
  onToggle: (id: string, currentlyExpanded: boolean) => void;
  onOpenPath: (path: string | undefined) => Promise<void>;
}) {
  const detailsAvailable = hasItemDetails(item);
  const versionTag = inlineVersionTag(item);
  const panelId = `env-item-details-${item.id}`;

  const rowMain = (
    <span className={s.checkRowMain}>
      <span className={s.statusIcon} data-status={item.status} aria-hidden="true">
        <StatusIcon status={item.status} />
      </span>
      <span className={s.rowLabel}>{item.label}</span>
      {item.required && <span className={s.requiredTag}>必需</span>}
      {versionTag && <span className={s.versionTag}>{versionTag}</span>}
      <span className={s.rowSummary} data-status={item.status} title={item.summary}>
        {item.summary}
      </span>
    </span>
  );

  return (
    <div
      className={s.checkRowWrap}
      data-status={item.status}
      data-expanded={expanded ? "true" : undefined}
    >
      <div className={s.checkRow} data-interactive={detailsAvailable ? "true" : undefined}>
        {detailsAvailable ? (
          <Button
            type="button"
            variant="plain"
            className={s.checkRowToggle}
            aria-expanded={expanded}
            aria-controls={expanded ? panelId : undefined}
            onClick={() => onToggle(item.id, expanded)}
          >
            {rowMain}
          </Button>
        ) : (
          <div className={s.checkRowStatic}>{rowMain}</div>
        )}

        <div className={s.checkRowRight}>
          {item.path && canOpenPath && !isUrlPath(item.path) && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className={s.openPathBtn}
              aria-label={`打开${item.label}路径`}
              leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
              onClick={(event) => {
                event.stopPropagation();
                void onOpenPath(item.path);
              }}
            >
              打开路径
            </Button>
          )}
          <span className={s.statusTag} data-status={item.status}>
            {STATUS_LABELS[item.status]}
          </span>
          {detailsAvailable && (
            <span className={s.chevronSlot} data-expanded={expanded ? "true" : undefined} aria-hidden="true">
              <CtrlChevronRightIcon size={12} />
            </span>
          )}
        </div>
      </div>

      {detailsAvailable && expanded && (
        <div id={panelId} className={s.detailsPanel}>
          <dl className={s.detailsList}>
            {item.version && <DetailRow label="版本" value={item.version} mono />}
            {item.path && <DetailRow label="路径" value={item.path} mono />}
            {item.details && <DetailRow label="详情" value={item.details} mono />}
            {item.recommendation && <DetailRow label="建议" value={item.recommendation} />}
          </dl>
        </div>
      )}
    </div>
  );
}

function OverviewPathRow({
  label,
  value,
  canOpenPath,
  onOpenPath,
}: {
  label: string;
  value: string | undefined;
  canOpenPath: boolean;
  onOpenPath: (path: string | undefined) => Promise<void>;
}) {
  const display = value?.trim() ? value : "—";
  return (
    <div className={s.overviewPathRow}>
      <span className={s.overviewPathLabel}>{label}</span>
      <span className={s.overviewPathValue}>{display}</span>
      {value && canOpenPath && !isUrlPath(value) && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={s.overviewOpenPathBtn}
          aria-label={`打开${label}`}
          leadingIcon={<DocFolderOpenIcon size={12} aria-hidden="true" />}
          onClick={() => void onOpenPath(value)}
        >
          打开路径
        </Button>
      )}
    </div>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className={s.detailRow}>
      <dt>{label}</dt>
      <dd data-mono={mono ? "true" : undefined}>{value}</dd>
    </div>
  );
}

function MetricCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: "ok" | "warning" | "error";
}) {
  return (
    <div className={s.metricCell}>
      <span className={s.metricLabel}>{label}</span>
      <b className={s.metricValue} data-tone={tone}>
        {value}
      </b>
    </div>
  );
}

function StatusIcon({ status }: { status: EnvironmentCheckStatus }) {
  if (status === "ok") return <SysSuccessIcon size={12} />;
  if (status === "error") return <SysFailIcon size={12} />;
  if (status === "warning") return <SysWarnIcon size={12} />;
  return <SysHelpIcon size={12} />;
}

function categoryIcon(category: EnvironmentCheckCategory): ReactNode {
  if (category === "core" || category === "runtime") return <SysShieldOkIcon size={16} aria-hidden="true" />;
  if (category === "tools") return <AiTerminalIcon size={16} aria-hidden="true" />;
  if (category === "browser") return <AiToolsIcon size={16} aria-hidden="true" />;
  return <SysEnvIcon size={16} aria-hidden="true" />;
}

function DebugCard({
  icon,
  title,
  meta,
  children,
}: {
  icon: ReactNode;
  title: string;
  meta?: string;
  children: ReactNode;
}) {
  return (
    <section className={s.card}>
      <div className={s.cardHeader}>
        <div className={s.cardHeaderLeft}>
          <span className={s.cardIcon}>{icon}</span>
          <h3 className={s.cardTitle}>{title}</h3>
        </div>
        {meta && <span className={s.cardMeta}>{meta}</span>}
      </div>
      {children}
    </section>
  );
}
