import { useMcpOAuth } from "@/hooks/use-mcp-oauth";
import { useConfirm } from "@/lib/use-confirm";
import { Badge, Button } from "@hermes/shared-ui";
import { AiTurboIcon, ChatDeleteIcon, SysPowerIcon } from "@hermes/icons";
import type { McpServer, McpTestResult } from "@hermes/protocol";
import { transportTone } from "./parse";
import s from "./mcp.module.css";

export function McpServerCard({
  server,
  focused = false,
  result,
  testing,
  reloading,
  toggling,
  onTest,
  onToggle,
  onDelete,
}: {
  server: McpServer;
  focused?: boolean;
  result?: McpTestResult;
  testing: boolean;
  reloading: boolean;
  toggling: boolean;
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

  return (
    <div className={`${s.card} ${!server.enabled ? s.cardDisabled : ""}`} data-focused={focused ? "true" : undefined}>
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
        {!isPluginManaged && server.transport === "http" && server.auth !== "header" && (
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
          disabled={isPluginManaged}
          title={isPluginManaged ? `${pluginHint}，无法在此启停` : undefined}
          leadingIcon={toggling ? undefined : <SysPowerIcon size={16} />}
          onClick={isPluginManaged ? undefined : onToggle}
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
