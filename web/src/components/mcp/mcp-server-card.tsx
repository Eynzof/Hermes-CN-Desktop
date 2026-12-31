import { useMcpOAuth } from "@/hooks/use-mcp-oauth";
import { useConfirm } from "@/lib/use-confirm";
import { Badge, Button } from "@hermes/shared-ui";
import { AiTurboIcon, ChatDeleteIcon, ChatPinIcon, SysPowerIcon, UiSlidersIcon } from "@hermes/icons";
import type { McpTestResult } from "@hermes/protocol";
import {
  formatTokenCount,
  type McpRichServer,
  type McpServerToolSummary,
} from "@/lib/mcp-tools";
import type { McpServerPinSummary } from "@/lib/mcp-pinning";
import { transportTone } from "./parse";
import s from "./mcp.module.css";

export function McpServerCard({
  server,
  focused = false,
  selected = false,
  toolSummary,
  pinSummary,
  pinning = false,
  pinningBusy = false,
  pinningReady = true,
  result,
  testing,
  reloading,
  toggling,
  onManageTools,
  onToggleServerDirect,
  onTest,
  onToggle,
  onDelete,
}: {
  server: McpRichServer;
  focused?: boolean;
  selected?: boolean;
  toolSummary?: McpServerToolSummary;
  pinSummary?: McpServerPinSummary;
  pinning?: boolean;
  pinningBusy?: boolean;
  pinningReady?: boolean;
  result?: McpTestResult;
  testing: boolean;
  reloading: boolean;
  toggling: boolean;
  onManageTools?: () => void;
  onToggleServerDirect?: () => void;
  onTest: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const oauth = useMcpOAuth(server.name);
  const { confirm } = useConfirm();
  const isPluginManaged = server.source === "plugin" || Boolean(server.plugin);
  const pluginHint = server.plugin
    ? `由插件「${server.plugin}」提供，请在插件配置中管理`
    : "由插件提供，请在插件配置中管理";
  const envCount = Object.keys(server.env ?? {}).length;
  const target =
    server.transport === "http"
      ? server.url ?? "—"
      : [server.command, ...(server.args ?? [])].filter(Boolean).join(" ") || "—";

  const hasProbedTools =
    typeof toolSummary?.total === "number" && toolSummary.total > 0;
  const isServerDirect = Boolean(pinSummary?.serverDirect);
  const pinnedToolCount = pinSummary?.pinnedCount ?? 0;
  const manageToolsLabel = hasProbedTools
    ? `管理已启用工具（${toolSummary!.enabledCount}/${toolSummary!.total}）`
    : toolSummary?.filter.mode === "exclude" && toolSummary.filter.exclude.length > 0
      ? `管理已启用工具（已屏蔽 ${toolSummary.filter.exclude.length}）`
      : toolSummary?.filter.mode === "include"
        ? `管理已启用工具（仅开 ${toolSummary.filter.include.length}）`
        : "管理已启用工具";

  return (
    <div
      className={`${s.card} ${!server.enabled ? s.cardDisabled : ""}`}
      data-focused={focused ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
    >
      <div className={s.cardMain}>
        <div className={s.cardHead}>
          <span className={s.cardName}>{server.name}</span>
          <Badge tone={transportTone(server.transport)} variant="soft" size="sm">
            {server.transport}
          </Badge>
          {isPluginManaged && (
            <Badge tone="neutral" variant="outline" size="sm">
              {server.plugin ? `插件 · ${server.plugin}` : "插件提供"}
            </Badge>
          )}
          {server.auth && (
            <Badge tone="info" variant="outline" size="sm">
              {server.auth}
            </Badge>
          )}
          {isServerDirect ? (
            <Badge
              className={s.pinBadge}
              tone={server.enabled ? "accent" : "neutral"}
              variant={server.enabled ? "soft" : "outline"}
              size="sm"
              data-testid={`mcp-card-pin-badge-${server.name}`}
            >
              <ChatPinIcon size={12} aria-hidden="true" />
              <span>常驻直调</span>
            </Badge>
          ) : pinnedToolCount > 0 ? (
            <Badge
              className={s.pinBadge}
              tone={server.enabled ? "info" : "neutral"}
              variant={server.enabled ? "soft" : "outline"}
              size="sm"
              data-testid={`mcp-card-pin-badge-${server.name}`}
            >
              <ChatPinIcon size={12} aria-hidden="true" />
              <span>常驻 {pinnedToolCount} 项</span>
            </Badge>
          ) : null}
          {!server.enabled && (
            <Badge tone="neutral" variant="outline" size="sm">
              已停用
            </Badge>
          )}
        </div>

        <div className={s.cardMetaRow}>
          <span className={s.cardMono}>{target}</span>
          {envCount > 0 && <span>{envCount} 个环境变量</span>}
          {isPluginManaged && <span>{pluginHint}</span>}
        </div>

        {toolSummary && (hasProbedTools || toolSummary.filter.mode !== "all") ? (
          <div className={s.toolStrip}>
            {hasProbedTools ? (
              <>
                <span className={s.footprintPill}>
                  工具上下文约 {formatTokenCount(toolSummary.activeTokens ?? 0)} Token / 次
                </span>
                {server.enabled &&
                (toolSummary.disabledCount ?? 0) > 0 &&
                (toolSummary.savedTokens ?? 0) > 0 ? (
                  <span className={s.savingPill}>
                    <span className={s.savingDot} aria-hidden="true" />
                    已屏蔽 {toolSummary.disabledCount} 项，每次对话省约{" "}
                    {formatTokenCount(toolSummary.savedTokens ?? 0)} Token
                  </span>
                ) : null}
              </>
            ) : toolSummary.filter.mode === "exclude" && toolSummary.filter.exclude.length > 0 ? (
              <span className={s.savingPill}>
                <span className={s.savingDot} aria-hidden="true" />
                已屏蔽 {toolSummary.filter.exclude.length} 项工具
              </span>
            ) : toolSummary.filter.mode === "include" ? (
              <span className={s.footprintPill}>
                仅启用 {toolSummary.filter.include.length} 项工具
              </span>
            ) : null}
          </div>
        ) : null}

        {oauth.message && <p role="status">{oauth.message}</p>}
        {result && (
          result.ok ? (
            <p className={s.testOk}>
              {result.tools.length === 0
                ? "连接成功，但没有发现工具"
                : `工具（${result.tools.length}）：`}
              {result.tools.length > 0 && (
                <span className={s.toolNames}>
                  {result.tools.map((t) => t.name).join("、")}
                </span>
              )}
            </p>
          ) : (
            <p className={s.testErr}>{result.error ?? "连接失败"}</p>
          )
        )}
      </div>

      <div className={s.cardActions}>
        {onToggleServerDirect ? (
          <Button
            size="sm"
            variant={isServerDirect ? "soft" : "outline"}
            tone={isServerDirect ? "accent" : "neutral"}
            loading={pinning}
            disabled={
              (!server.enabled && !isServerDirect) ||
              !pinningReady ||
              reloading ||
              toggling ||
              pinning ||
              pinningBusy
            }
            leadingIcon={pinning ? undefined : <ChatPinIcon size={12} />}
            aria-pressed={isServerDirect}
            title={
              !server.enabled && !isServerDirect
                ? "停用状态无法开启整服务常驻直调"
                : !pinningReady
                  ? "暂未读取到配置，请稍后重试"
                  : pinningBusy && !pinning
                    ? "正在保存其他服务的常驻配置，请稍候"
                    : isServerDirect
                      ? "取消整服务常驻直调，恢复按需发现"
                      : "设为整服务常驻直调：所有已启用工具每轮直接可见"
            }
            data-testid={`mcp-card-pin-toggle-${server.name}`}
            onClick={onToggleServerDirect}
          >
            {isServerDirect ? "已常驻" : "整服务常驻"}
          </Button>
        ) : null}
        {onManageTools ? (
          <Button
            size="sm"
            variant="outline"
            leadingIcon={<UiSlidersIcon size={12} />}
            disabled={reloading}
            onClick={onManageTools}
          >
            {manageToolsLabel}
          </Button>
        ) : null}
        {server.transport === "http" && server.auth !== "header" && (
          oauth.authorizing ? (
            <Button size="sm" variant="outline" onClick={() => void oauth.cancel()}>取消授权</Button>
          ) : (
            <Button size="sm" variant="outline" disabled={oauth.busy || reloading} onClick={() => void oauth.authorize().then(ok => { if (ok) onTest(); })}>
              {server.auth === "oauth" ? "重新授权" : "OAuth 授权"}
            </Button>
          )
        )}
        {!isPluginManaged && server.auth === "oauth" && !oauth.busy && (
          <Button size="sm" variant="outline" onClick={() => void confirm({
            title: "退出 MCP 登录", body: "会清除本机保存的登录信息，并停用这个服务。", confirmLabel: "退出登录", danger: true,
          }).then(ok => { if (ok) void oauth.logout(); })}>退出登录</Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          tone={server.enabled ? "success" : "neutral"}
          loading={toggling}
          leadingIcon={toggling ? undefined : <SysPowerIcon size={16} />}
          onClick={onToggle}
        >
          {server.enabled ? "停用" : "启用"}
        </Button>
        <Button
          iconOnly
          variant="ghost"
          size="sm"
          aria-label="测试连接"
          title="测试连接"
          loading={testing}
          disabled={reloading}
          onClick={onTest}
        >
          {testing ? null : <AiTurboIcon size={16} />}
        </Button>
        <Button
          iconOnly
          variant="ghost"
          tone="danger"
          size="sm"
          aria-label={isPluginManaged ? `${pluginHint}，无法删除` : "删除"}
          title={isPluginManaged ? `${pluginHint}，无法删除` : "删除"}
          disabled={isPluginManaged}
          onClick={isPluginManaged ? undefined : onDelete}
        >
          <ChatDeleteIcon size={16} />
        </Button>
      </div>
    </div>
  );
}
