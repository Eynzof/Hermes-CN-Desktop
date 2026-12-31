import { Switch } from "@hermes/shared-ui";
import { ChatPinIcon } from "@hermes/icons";
import { formatTokenCount, type McpToolsStats } from "@/lib/mcp-tools";
import type { PinnedToolsStats } from "@/lib/mcp-pinning";
import s from "./mcp-tools-drawer.module.css";

export interface McpToolsDrawerMetricsProps {
  stats: McpToolsStats;
  pinnedStats: PinnedToolsStats;
  serverEnabled: boolean;
  serverDirectDraft: boolean;
  pinningReady: boolean;
  saving: boolean;
  onToggleServerDirect: (checked: boolean) => void;
}

export function McpToolsDrawerMetrics({
  stats,
  pinnedStats,
  serverEnabled,
  serverDirectDraft,
  pinningReady,
  saving,
  onToggleServerDirect,
}: McpToolsDrawerMetricsProps) {
  const masterDisabled = saving || !pinningReady || (!serverEnabled && !serverDirectDraft);

  return (
    <div className={s.metrics}>
      <div className={s.metricsRow}>
        <div className={s.metricCard}>
          <span className={s.metricLabel}>已启用工具</span>
          <span className={s.metricValue} data-testid="mcp-drawer-enabled-ratio">
            {stats.enabledCount} / {stats.total}
          </span>
          <span className={s.metricHint}>
            只读 {stats.readonlyEnabled} 项 · 写入 {stats.writeEnabled} 项
          </span>
        </div>
        <div className={s.metricCard}>
          <span className={s.metricLabel}>每次对话预计节省</span>
          <span
            className={s.metricValue}
            data-tone={stats.savedTokens > 0 ? "ok" : undefined}
            data-testid="mcp-drawer-saved-tokens"
          >
            {stats.savedTokens > 0 ? `约 ${formatTokenCount(stats.savedTokens)} Token` : "0 Token"}
          </span>
          <span className={s.metricHint}>
            当前工具上下文约 {formatTokenCount(stats.activeTokens)} Token
          </span>
        </div>
      </div>

      <div
        className={s.pinSection}
        data-direct={serverDirectDraft ? "true" : "false"}
        data-testid="mcp-drawer-pin-section"
      >
        <div className={s.pinHeaderRow}>
          <div className={s.pinMetric} data-testid="mcp-drawer-pinned-summary">
            <ChatPinIcon size={16} className={s.pinIcon} aria-hidden="true" />
            <span>
              常驻直调 <strong>{pinnedStats.pinnedCount}</strong> 项（约{" "}
              <strong>{formatTokenCount(pinnedStats.pinnedTokens)} Token</strong> 固定上下文）
            </span>
          </div>
          <label
            className={s.pinMasterToggle}
            data-disabled={masterDisabled ? "true" : undefined}
          >
            <span className={s.pinMasterLabel}>整服务常驻</span>
            <Switch
              size="sm"
              checked={serverDirectDraft}
              disabled={masterDisabled}
              aria-label="整服务常驻直调"
              onCheckedChange={onToggleServerDirect}
            />
          </label>
        </div>

        {serverDirectDraft ? (
          <div className={s.pinDirectBanner} data-testid="mcp-drawer-direct-banner">
            已开启整服务常驻：所有已启用工具每轮直接可见
          </div>
        ) : null}

        <p className={s.pinGuidance}>
          常驻工具每轮直接供模型调用，省去搜索工具往返；建议仅常驻高频工具控制上下文占用。
        </p>
        {!pinningReady ? (
          <p className={s.pinUnavailable}>
            暂未读取到当前档案配置，常驻直调开关已暂时锁定。
          </p>
        ) : null}
      </div>

      <div className={s.tokenBarWrap}>
        <div className={s.tokenBarTrack} aria-hidden="true">
          <div className={s.tokenBarUsed} style={{ width: `${stats.usedPct}%` }} />
        </div>
        <div className={s.tokenBarLegend}>
          <span>
            已占用约 {formatTokenCount(stats.activeTokens)} Token（{stats.usedPct}%）
          </span>
          <span>
            {stats.disabledCount > 0 ? `已省去 ${stats.disabledCount} 个工具定义` : "已启用全部工具"}
          </span>
        </div>
      </div>
    </div>
  );
}
