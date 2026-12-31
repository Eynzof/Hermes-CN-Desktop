import { Badge, Button, Switch } from "@hermes/shared-ui";
import { ChatPinIcon, ChatPinOffIcon } from "@hermes/icons";
import {
  classifyMcpToolRole,
  estimateToolTokens,
  formatTokenCount,
  type McpRichToolInfo,
} from "@/lib/mcp-tools";
import s from "./mcp-tools-drawer.module.css";

export interface McpToolRowProps {
  tool: McpRichToolInfo;
  enabled: boolean;
  pinned: boolean;
  serverDirect: boolean;
  pinningReady: boolean;
  saving: boolean;
  onToggleEnabled: (checked: boolean) => void;
  onTogglePinned: () => void;
}

export function McpToolRow({
  tool,
  enabled,
  pinned,
  serverDirect,
  pinningReady,
  saving,
  onToggleEnabled,
  onTogglePinned,
}: McpToolRowProps) {
  const role = classifyMcpToolRole(tool);
  const tokens = estimateToolTokens(tool);
  const roleTone =
    role === "readonly" ? "info" : role === "destructive" ? "danger" : "warning";
  const roleLabel =
    role === "readonly" ? "只读" : role === "destructive" ? "高危写入" : "写入";
  const isEffectiveSinglePin = enabled && !serverDirect && pinned;

  return (
    <div
      className={s.toolRow}
      role="listitem"
      data-enabled={enabled}
      data-pinned={enabled && (serverDirect || pinned) ? "true" : "false"}
      data-testid={`mcp-tool-row-${tool.name}`}
    >
      <div className={s.toolMain}>
        <div className={s.toolHead}>
          <span className={s.toolName}>{tool.name}</span>
          <Badge tone={roleTone} variant="soft" size="sm">
            {roleLabel}
          </Badge>
          {isEffectiveSinglePin ? (
            <Badge tone="accent" variant="soft" size="sm" className={s.inlinePinBadge}>
              常驻
            </Badge>
          ) : null}
          <span className={s.toolTokens}>~{formatTokenCount(tokens)} Token</span>
        </div>
        <p className={s.toolDesc}>{tool.description || "该工具未提供额外说明"}</p>
      </div>

      <div className={s.toolControls}>
        {!enabled ? (
          <Button
            type="button"
            iconOnly
            size="sm"
            variant="ghost"
            tone="neutral"
            disabled
            aria-label={`工具 ${tool.name} 已停用，启用后才可设为常驻直调`}
            title="已停用的工具无法设为常驻直调，请先启用该工具"
            data-testid={`mcp-tool-pin-${tool.name}`}
          >
            <ChatPinOffIcon size={16} />
          </Button>
        ) : serverDirect ? (
          <Button
            type="button"
            size="xs"
            variant="soft"
            tone="accent"
            disabled
            leadingIcon={<ChatPinIcon size={12} />}
            aria-label={`${tool.name} 已随服务常驻`}
            title="已随整服务常驻直调；如需单独管理，请先关闭上方整服务常驻开关"
            data-testid={`mcp-tool-pin-${tool.name}`}
          >
            已随服务常驻
          </Button>
        ) : (
          <Button
            type="button"
            iconOnly
            size="sm"
            variant={pinned ? "soft" : "ghost"}
            tone={pinned ? "accent" : "neutral"}
            disabled={saving || !pinningReady}
            aria-pressed={pinned}
            aria-label={pinned ? `取消常驻工具 ${tool.name}` : `常驻工具 ${tool.name}`}
            title={
              !pinningReady
                ? "暂未读取到配置，请稍后重试"
                : pinned
                  ? "已常驻直调，点击取消"
                  : "设为常驻直调（每轮直接可见）"
            }
            data-testid={`mcp-tool-pin-${tool.name}`}
            onClick={onTogglePinned}
          >
            <ChatPinIcon size={16} />
          </Button>
        )}

        <Switch
          size="md"
          checked={enabled}
          disabled={saving}
          aria-label={`切换工具 ${tool.name}`}
          onCheckedChange={onToggleEnabled}
        />
      </div>
    </div>
  );
}
