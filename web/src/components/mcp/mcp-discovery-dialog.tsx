import { useMemo, useState } from "react";
import { Badge, Button } from "@hermes/shared-ui";
import { SysLockIcon } from "@hermes/icons";
import type { DiscoveredMcpServerPreview } from "@/lib/tauri-bridge-parts/mcp-discovery";
import {
  buildMcpCreatePayload,
  createMcpServer,
  useInvalidateMcpServers,
} from "@/hooks/use-mcp";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { McpDialogShell } from "./mcp-dialog-shell";
import { errText, transportTone } from "./parse";
import s from "./mcp.module.css";

export interface McpBatchImportSummary {
  succeeded: string[];
  failed: Array<{ name: string; error: string }>;
  warnings: string[];
}

function buildDefaultSelection(
  candidates: DiscoveredMcpServerPreview[],
  existingSet: Set<string>,
): Set<string> {
  const selected = new Set<string>();
  const claimedNames = new Set<string>();
  for (const item of candidates) {
    if (existingSet.has(item.name) || claimedNames.has(item.name)) continue;
    selected.add(item.id);
    claimedNames.add(item.name);
  }
  return selected;
}

function formatTargetSummary(item: DiscoveredMcpServerPreview): string {
  if (item.transport === "http") {
    return item.url ?? "—";
  }
  return [item.command, ...(item.args ?? [])].filter(Boolean).join(" ") || "—";
}

export function McpDiscoveryImportDialog({
  candidates,
  existingNames,
  profile,
  isScopeActive,
  onClose,
  onImported,
}: {
  candidates: DiscoveredMcpServerPreview[];
  existingNames: string[];
  profile: string;
  isScopeActive: (startGen: number) => boolean;
  onClose: () => void;
  onImported: (summary: McpBatchImportSummary) => void;
}) {
  const invalidateServers = useInvalidateMcpServers();

  const existingSet = useMemo(() => new Set(existingNames), [existingNames]);

  const { importableNamesCount, duplicateNames } = useMemo(() => {
    const nameCounts = new Map<string, number>();
    const importable = new Set<string>();
    for (const item of candidates) {
      nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
      if (!existingSet.has(item.name)) {
        importable.add(item.name);
      }
    }
    const dups = new Set<string>();
    for (const [name, count] of nameCounts) {
      if (count > 1) dups.add(name);
    }
    return { importableNamesCount: importable.size, duplicateNames: dups };
  }, [candidates, existingSet]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() =>
    buildDefaultSelection(candidates, existingSet),
  );
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Derive valid selection from current candidates & existingSet so live refreshes
  // never leave already-configured or removed IDs selected or submittable.
  const effectiveSelectedIds = useMemo(() => {
    const valid = new Set<string>();
    const claimedNames = new Set<string>();
    for (const item of candidates) {
      if (existingSet.has(item.name)) continue;
      if (!selectedIds.has(item.id)) continue;
      if (claimedNames.has(item.name)) continue;
      valid.add(item.id);
      claimedNames.add(item.name);
    }
    return valid;
  }, [candidates, existingSet, selectedIds]);

  const selectedCount = effectiveSelectedIds.size;
  const allImportableSelected =
    importableNamesCount > 0 && selectedCount >= importableNamesCount;

  const toggleItem = (item: DiscoveredMcpServerPreview) => {
    if (existingSet.has(item.name) || importing) return;
    setSelectedIds(() => {
      const next = new Set(effectiveSelectedIds);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        // Keep at most one selected candidate per server name to prevent 409 collisions.
        for (const other of candidates) {
          if (other.name === item.name && other.id !== item.id) {
            next.delete(other.id);
          }
        }
        next.add(item.id);
      }
      return next;
    });
  };

  const handleToggleAll = () => {
    if (importing) return;
    if (allImportableSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(buildDefaultSelection(candidates, existingSet));
    }
  };

  const handleImport = async () => {
    const ids = candidates.filter((c) => effectiveSelectedIds.has(c.id)).map((c) => c.id);
    if (ids.length === 0) return;

    const bridge = window.hermesDesktop?.mcpDiscovery;
    if (!bridge) {
      setError("当前环境不支持本机 MCP 导入。");
      return;
    }

    const startGen = getProfileSwitchGeneration();
    setError(null);
    setImporting(true);

    try {
      const resolved = await bridge.resolve(ids);
      if (!isScopeActive(startGen)) return;

      const succeeded: string[] = [];
      const failed: Array<{ name: string; error: string }> = [];
      const warnings: string[] = [];

      for (const missingId of resolved.missingIds) {
        const candidate = candidates.find((c) => c.id === missingId);
        failed.push({
          name: candidate?.name ?? missingId,
          error: "源配置文件已变更，未能读取该服务",
        });
      }

      for (const server of resolved.servers) {
        if (!isScopeActive(startGen)) return;
        try {
          const payload = buildMcpCreatePayload(server);
          await createMcpServer(payload, profile);
          succeeded.push(server.name);
          if (server.warnings?.length) {
            for (const warn of server.warnings) {
              warnings.push(`${server.name}：${warn}`);
            }
          }
        } catch (err) {
          failed.push({ name: server.name, error: errText(err) });
        }
      }

      if (!isScopeActive(startGen)) return;

      if (succeeded.length > 0) {
        await invalidateServers();
        if (!isScopeActive(startGen)) return;
        onImported({ succeeded, failed, warnings });
        onClose();
      } else {
        const detail = failed.map((item) => `${item.name}（${item.error}）`).join("；");
        setError(detail ? `导入失败：${detail}` : "未能导入所选服务，请重试。");
      }
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setError(errText(err));
    } finally {
      if (isScopeActive(startGen)) {
        setImporting(false);
      }
    }
  };

  return (
    <McpDialogShell
      open
      title="从本机其他工具导入 MCP 服务"
      busy={importing}
      dialogClassName={s.discoveryDialog}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={importing}>
            取消
          </Button>
          <Button
            variant="solid"
            tone="accent"
            loading={importing}
            disabled={selectedCount === 0 || importing}
            onClick={() => void handleImport()}
          >
            导入所选（{selectedCount} 个）
          </Button>
        </>
      }
    >
      <p className={s.intro}>
        以下服务从本机其他工具的配置文件只读扫描得到，敏感字段已脱敏。确认后才会将所选服务写入当前档案。
      </p>

      <div className={s.discoveryToolbar}>
        <span className={s.discoverySummary}>
          共扫描到 {candidates.length} 项，其中 {importableNamesCount} 个可导入
        </span>
        {importableNamesCount > 0 && (
          <Button
            variant="ghost"
            size="sm"
            disabled={importing}
            onClick={handleToggleAll}
          >
            {allImportableSelected ? "取消全选" : "全选可导入"}
          </Button>
        )}
      </div>

      <div className={s.discoveryList}>
        {candidates.map((item) => {
          const isExisting = existingSet.has(item.name);
          const isChecked = !isExisting && effectiveSelectedIds.has(item.id);
          const isVariant = !isExisting && duplicateNames.has(item.name);
          const sources = item.sourceTools?.length ? item.sourceTools : [item.sourceTool];
          const kvBadges = [
            ...(item.envKeys ?? []).map((entry, idx) => ({
              uid: `env:${idx}:${entry.key}`,
              entry,
            })),
            ...(item.headerKeys ?? []).map((entry, idx) => ({
              uid: `hdr:${idx}:${entry.key}`,
              entry,
            })),
          ];

          return (
            <label
              key={item.id}
              className={`${s.discoveryRow} ${isExisting ? s.discoveryRowDisabled : ""} ${
                isChecked ? s.discoveryRowSelected : ""
              }`}
            >
              <input
                type="checkbox"
                className={s.discoveryCheckbox}
                checked={isChecked}
                disabled={isExisting || importing}
                onChange={() => toggleItem(item)}
                aria-label={`${item.name}（${sources.join(" / ")}）`}
              />
              <div className={s.discoveryRowMain}>
                <div className={s.cardHead}>
                  <span className={s.cardName}>{item.name}</span>
                  <Badge tone={transportTone(item.transport)} variant="soft" size="sm">
                    {item.transport}
                  </Badge>
                  {sources.map((tool) => (
                    <Badge key={tool} tone="neutral" variant="outline" size="sm">
                      {tool}
                    </Badge>
                  ))}
                  {isExisting && (
                    <Badge tone="neutral" variant="soft" size="sm">
                      已存在
                    </Badge>
                  )}
                </div>

                <div className={s.cardMono}>{formatTargetSummary(item)}</div>

                {kvBadges.length > 0 && (
                  <div className={s.discoveryEnvRow}>
                    {kvBadges.map(({ uid, entry }) => (
                      <span
                        key={uid}
                        className={s.discoveryEnvChip}
                        data-sensitive={entry.sensitive ? "true" : undefined}
                      >
                        {entry.sensitive && <SysLockIcon size={12} />}
                        <span>
                          {entry.sensitive
                            ? `${entry.key} · ${entry.preview}`
                            : `${entry.key}=${entry.preview}`}
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {isExisting && (
                  <span className={s.discoveryHint}>与当前配置同名，将跳过</span>
                )}
                {!isExisting && isVariant && (
                  <span className={s.discoveryHint}>
                    多个工具中存在同名但配置不同的服务，每次只能导入其中一项
                  </span>
                )}
                {!isExisting && item.hasUnsupportedCustomHeaders && (
                  <span className={s.discoveryWarn}>
                    含自定义 HTTP 请求头，导入后请按需补充
                  </span>
                )}
              </div>
            </label>
          );
        })}
      </div>

      {error && <div className={s.formError}>{error}</div>}
    </McpDialogShell>
  );
}
