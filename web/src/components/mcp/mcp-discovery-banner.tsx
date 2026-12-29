import { useMemo } from "react";
import { Badge, Button } from "@hermes/shared-ui";
import { AiMcpIcon } from "@hermes/icons";
import type { DiscoveredMcpServerPreview } from "@/lib/tauri-bridge-parts/mcp-discovery";
import s from "./mcp.module.css";

export function McpDiscoveryBanner({
  candidates,
  onOpenDialog,
  onDismiss,
}: {
  candidates: DiscoveredMcpServerPreview[];
  onOpenDialog: () => void;
  onDismiss: () => void;
}) {
  const { importableCount, sourceTools } = useMemo(() => {
    const names = new Set<string>();
    const tools: string[] = [];
    const seenTools = new Set<string>();
    for (const item of candidates) {
      names.add(item.name);
      const list = item.sourceTools?.length ? item.sourceTools : [item.sourceTool];
      for (const tool of list) {
        if (tool && !seenTools.has(tool)) {
          seenTools.add(tool);
          tools.push(tool);
        }
      }
    }
    return { importableCount: names.size, sourceTools: tools };
  }, [candidates]);

  if (importableCount === 0) return null;

  return (
    <div className={s.discoveryBanner} role="region" aria-label="本机 MCP 服务发现">
      <div className={s.discoveryBannerMain}>
        <div className={s.discoveryBannerTitleRow}>
          <span className={s.discoveryBannerIcon} aria-hidden="true">
            <AiMcpIcon size={16} />
          </span>
          <strong className={s.discoveryBannerTitle}>
            在本机发现 {importableCount} 个可导入的 MCP 服务
          </strong>
        </div>
        <div className={s.discoveryBannerPills}>
          <span className={s.discoveryBannerSourceLabel}>来源：</span>
          {sourceTools.map((tool) => (
            <Badge key={tool} tone="neutral" variant="soft" size="sm">
              {tool}
            </Badge>
          ))}
        </div>
      </div>

      <div className={s.discoveryBannerActions}>
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          暂不导入
        </Button>
        <Button variant="solid" tone="accent" size="sm" onClick={onOpenDialog}>
          选择导入…
        </Button>
      </div>
    </div>
  );
}
