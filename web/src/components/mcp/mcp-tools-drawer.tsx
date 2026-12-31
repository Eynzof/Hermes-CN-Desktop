import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Drawer, LoadingState, Switch } from "@hermes/shared-ui";
import { ChatSearchIcon, CtrlCloseIcon, ImRefreshIcon } from "@hermes/icons";
import {
  buildInitialToolDraftMap,
  buildMcpToolsUpdatePayload,
  classifyMcpToolRole,
  computeMcpToolsStats,
  countDirtyTools,
  estimateToolTokens,
  formatTokenCount,
  isUnsupportedMcpToolsEndpointError,
  normalizeMcpToolFilter,
  probeMcpServerTools,
  saveMcpServerToolsFilter,
  type McpRichServer,
  type McpRichToolInfo,
  type McpToolsStats,
  type NormalizedMcpToolFilter,
} from "@/lib/mcp-tools";
import { errText, transportTone } from "./parse";
import s from "./mcp-tools-drawer.module.css";

type ToolFilterTab = "all" | "enabled" | "disabled";

export interface McpToolsDrawerProps {
  open: boolean;
  server: McpRichServer | null;
  profile: string;
  initialTools?: McpRichToolInfo[];
  initialFilter?: NormalizedMcpToolFilter;
  onClose: () => void;
  onToolsLoaded?: (serverName: string, tools: McpRichToolInfo[]) => void;
  onSaved: (
    serverName: string,
    nextFilter: NormalizedMcpToolFilter,
    tools: McpRichToolInfo[],
    stats: McpToolsStats,
  ) => void;
}

function hasRichToolMetadata(tools: readonly McpRichToolInfo[] | undefined): boolean {
  if (!tools || tools.length === 0) return false;
  return tools.some(
    (t) => typeof t.schema_chars === "number" || Boolean(t.annotations),
  );
}

export function McpToolsDrawer({
  open,
  server,
  profile,
  initialTools,
  initialFilter,
  onClose,
  onToolsLoaded,
  onSaved,
}: McpToolsDrawerProps) {
  const [tools, setTools] = useState<McpRichToolInfo[]>(initialTools ?? []);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baselineMap, setBaselineMap] = useState<Record<string, boolean>>({});
  const [draftMap, setDraftMap] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [filterTab, setFilterTab] = useState<ToolFilterTab>("all");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const sessionSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const baselineMapRef = useRef<Record<string, boolean>>({});
  const serverName = server?.name ?? null;
  const activeFilter = useMemo<NormalizedMcpToolFilter>(
    () =>
      initialFilter ??
      (server ? normalizeMcpToolFilter(server) : { mode: "all", include: [], exclude: [] }),
    [initialFilter, server],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
      sessionSeqRef.current += 1;
    };
  }, []);

  const applyDiscoveredTools = useCallback(
    (
      nextTools: McpRichToolInfo[],
      filter: NormalizedMcpToolFilter,
      preserveDirty = false,
    ) => {
      const nextBaseline = buildInitialToolDraftMap(nextTools, filter);
      const prevBaseline = baselineMapRef.current;
      baselineMapRef.current = nextBaseline;
      setTools(nextTools);
      setBaselineMap(nextBaseline);
      if (!preserveDirty) {
        setDraftMap(nextBaseline);
        return;
      }
      setDraftMap((prevDraft) => {
        const merged: Record<string, boolean> = {};
        for (const tool of nextTools) {
          const hasPrevDraft = Object.prototype.hasOwnProperty.call(prevDraft, tool.name);
          const hasPrevBase = Object.prototype.hasOwnProperty.call(prevBaseline, tool.name);
          const wasDirty =
            hasPrevDraft &&
            (!hasPrevBase || Boolean(prevDraft[tool.name]) !== Boolean(prevBaseline[tool.name]));
          merged[tool.name] = wasDirty
            ? Boolean(prevDraft[tool.name])
            : Boolean(nextBaseline[tool.name]);
        }
        return merged;
      });
    },
    [],
  );

  const loadTools = useCallback(
    async (
      targetName: string,
      filter: NormalizedMcpToolFilter,
      refresh: boolean,
      preserveDirty = false,
    ) => {
      const seq = ++reqSeqRef.current;
      const sessionSeq = sessionSeqRef.current;
      setLoading(true);
      setLoadError(null);
      setSaveError(null);
      try {
        const res = await probeMcpServerTools(targetName, profile, { refresh });
        if (!mountedRef.current || reqSeqRef.current !== seq || sessionSeqRef.current !== sessionSeq) {
          return;
        }
        if (!res.ok) {
          setLoadError(res.error || "无法读取该 MCP 服务的工具列表");
          return;
        }
        applyDiscoveredTools(res.tools, filter, preserveDirty);
        onToolsLoaded?.(targetName, res.tools);
      } catch (err) {
        if (!mountedRef.current || reqSeqRef.current !== seq || sessionSeqRef.current !== sessionSeq) {
          return;
        }
        setLoadError(errText(err));
      } finally {
        if (mountedRef.current && reqSeqRef.current === seq && sessionSeqRef.current === sessionSeq) {
          setLoading(false);
        }
      }
    },
    [applyDiscoveredTools, onToolsLoaded, profile],
  );

  useEffect(() => {
    sessionSeqRef.current += 1;
    setSaving(false);
    if (!open || !serverName) return;
    setSearch("");
    setFilterTab("all");
    setSaveError(null);
    setLoadError(null);

    if (initialTools && initialTools.length > 0) {
      applyDiscoveredTools(initialTools, activeFilter, false);
      // If cached list came from an older probe without schema_chars/annotations,
      // silently enrich while preserving any user edits made before enrichment settles.
      if (!hasRichToolMetadata(initialTools)) {
        void loadTools(serverName, activeFilter, false, true);
      }
    } else {
      baselineMapRef.current = {};
      setTools([]);
      setBaselineMap({});
      setDraftMap({});
      void loadTools(serverName, activeFilter, false, false);
    }
    return () => {
      reqSeqRef.current += 1;
      sessionSeqRef.current += 1;
    };
    // Intentionally scoped to drawer open + target server identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serverName, profile]);

  const stats = useMemo(() => computeMcpToolsStats(tools, draftMap), [tools, draftMap]);
  const dirtyCount = useMemo(
    () => countDirtyTools(tools, baselineMap, draftMap),
    [baselineMap, draftMap, tools],
  );

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tools.filter((tool) => {
      const enabled = Boolean(draftMap[tool.name]);
      if (filterTab === "enabled" && !enabled) return false;
      if (filterTab === "disabled" && enabled) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q)
      );
    });
  }, [draftMap, filterTab, search, tools]);

  const endpoint = server
    ? server.transport === "http"
      ? server.url ?? "—"
      : [server.command, ...(server.args ?? [])].filter(Boolean).join(" ") || "—"
    : "";

  const handleSelectAll = () => {
    const next: Record<string, boolean> = {};
    for (const tool of tools) next[tool.name] = true;
    setDraftMap(next);
  };

  const handleSelectReadOnly = () => {
    const next: Record<string, boolean> = {};
    for (const tool of tools) {
      next[tool.name] = classifyMcpToolRole(tool) === "readonly";
    }
    setDraftMap(next);
  };

  const handleSelectNone = () => {
    const next: Record<string, boolean> = {};
    for (const tool of tools) next[tool.name] = false;
    setDraftMap(next);
  };

  const handleReset = () => {
    setDraftMap({ ...baselineMap });
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!server || saving) return;
    const targetName = server.name;
    const targetProfile = profile;
    const saveSeq = sessionSeqRef.current;
    const snapshotTools = tools;
    const snapshotDraft = { ...draftMap };
    const snapshotStats = computeMcpToolsStats(snapshotTools, snapshotDraft);
    const payload = buildMcpToolsUpdatePayload(snapshotTools, snapshotDraft, targetProfile);
    setSaving(true);
    setSaveError(null);
    try {
      const res = await saveMcpServerToolsFilter(targetName, payload, targetProfile);
      if (!mountedRef.current || sessionSeqRef.current !== saveSeq) return;
      if (!res.ok) {
        const rawErr = (res as { error?: unknown }).error;
        const message =
          typeof rawErr === "string" && rawErr.trim()
            ? rawErr.trim()
            : "保存工具配置失败，内核未确认生效";
        throw new Error(message);
      }
      const nextFilter = normalizeMcpToolFilter({ tools: res.tools ?? payload });
      const nextBaseline = buildInitialToolDraftMap(snapshotTools, nextFilter);
      baselineMapRef.current = nextBaseline;
      setBaselineMap(nextBaseline);
      setDraftMap(nextBaseline);
      onSaved(targetName, nextFilter, snapshotTools, snapshotStats);
    } catch (err) {
      if (!mountedRef.current || sessionSeqRef.current !== saveSeq) return;
      if (isUnsupportedMcpToolsEndpointError(err)) {
        setSaveError("当前内核版本暂不支持按工具粒度保存过滤规则，请升级内核后再试。");
      } else {
        setSaveError(errText(err));
      }
    } finally {
      if (mountedRef.current && sessionSeqRef.current === saveSeq) {
        setSaving(false);
      }
    }
  };

  return (
    <Drawer.Root
      open={open && Boolean(server)}
      onOpenChange={(next) => {
        if (!next && !saving) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Overlay className={s.overlay} />
        <Drawer.Content
          side="right"
          className={s.panel}
          aria-describedby={undefined}
          data-testid="mcp-tools-drawer"
          onEscapeKeyDown={(event) => {
            if (saving) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (saving) event.preventDefault();
          }}
        >
          {server ? (
            <>
              <header className={s.head}>
                <div className={s.titleGroup}>
                  <div className={s.titleRow}>
                    <Drawer.Title asChild>
                      <h2 className={s.title}>管理已启用工具</h2>
                    </Drawer.Title>
                    <Badge tone="info" variant="soft" size="sm">
                      {server.name}
                    </Badge>
                    <Badge tone={transportTone(server.transport)} variant="outline" size="sm">
                      {server.transport}
                    </Badge>
                  </div>
                  <div className={s.endpoint} title={endpoint}>
                    {endpoint}
                  </div>
                </div>
                <div className={s.headActions}>
                  <Button
                    iconOnly
                    variant="ghost"
                    size="sm"
                    aria-label="刷新工具列表"
                    title="刷新工具列表"
                    loading={loading}
                    disabled={saving}
                    onClick={() => void loadTools(server.name, activeFilter, true, tools.length > 0)}
                  >
                    {loading ? null : <ImRefreshIcon size={16} />}
                  </Button>
                  <Button
                    iconOnly
                    variant="ghost"
                    size="sm"
                    aria-label="关闭抽屉"
                    title="关闭抽屉"
                    disabled={saving}
                    onClick={onClose}
                  >
                    <CtrlCloseIcon size={16} />
                  </Button>
                </div>
              </header>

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
                      {stats.savedTokens > 0
                        ? `约 ${formatTokenCount(stats.savedTokens)} Token`
                        : "0 Token"}
                    </span>
                    <span className={s.metricHint}>
                      当前工具上下文约 {formatTokenCount(stats.activeTokens)} Token
                    </span>
                  </div>
                </div>

                <div className={s.tokenBarWrap}>
                  <div className={s.tokenBarTrack} aria-hidden="true">
                    <div
                      className={s.tokenBarUsed}
                      style={{ width: `${stats.usedPct}%` }}
                    />
                  </div>
                  <div className={s.tokenBarLegend}>
                    <span>
                      已占用约 {formatTokenCount(stats.activeTokens)} Token（{stats.usedPct}%）
                    </span>
                    <span>
                      {stats.disabledCount > 0
                        ? `已省去 ${stats.disabledCount} 个工具定义`
                        : "已启用全部工具"}
                    </span>
                  </div>
                </div>
              </div>

              <div className={s.controls}>
                <div className={s.searchBox}>
                  <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
                  <input
                    type="text"
                    className={s.searchInput}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="搜索工具名称或说明…"
                    aria-label="搜索工具"
                  />
                  {search ? (
                    <button
                      type="button"
                      className={s.searchClear}
                      aria-label="清空工具搜索"
                      onClick={() => setSearch("")}
                    >
                      <CtrlCloseIcon size={12} />
                    </button>
                  ) : null}
                </div>

                <div className={s.batchRow}>
                  <div className={s.batchButtons}>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={loading || tools.length === 0 || saving}
                      onClick={handleSelectAll}
                    >
                      全选
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={loading || tools.length === 0 || saving}
                      onClick={handleSelectReadOnly}
                    >
                      仅保留只读工具
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={loading || tools.length === 0 || saving}
                      onClick={handleSelectNone}
                    >
                      全部取消
                    </Button>
                  </div>

                  <div className={s.filterSeg} role="group" aria-label="工具状态筛选">
                    {(
                      [
                        ["all", "全部"],
                        ["enabled", "已启用"],
                        ["disabled", "已屏蔽"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={s.filterBtn}
                        data-active={filterTab === value}
                        onClick={() => setFilterTab(value)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {loadError && tools.length > 0 ? (
                <div className={s.saveErrorBar}>
                  <Alert
                    tone="danger"
                    size="sm"
                    layout="inline"
                    role="alert"
                    actions={(
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={loading || saving}
                        onClick={() => void loadTools(server.name, activeFilter, true, true)}
                      >
                        重试
                      </Button>
                    )}
                  >
                    刷新工具列表失败：{loadError}
                  </Alert>
                </div>
              ) : null}

              <div className={s.list} role="list" aria-label={`${server.name} 工具列表`}>
                {loading && tools.length === 0 ? (
                  <LoadingState variant="block" label="正在读取该 MCP 服务的工具列表…" />
                ) : loadError && tools.length === 0 ? (
                  <Alert
                    tone="danger"
                    size="sm"
                    title="读取工具列表失败"
                    actions={(
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => void loadTools(server.name, activeFilter, true, tools.length > 0)}
                      >
                        重试
                      </Button>
                    )}
                  >
                    {loadError}
                  </Alert>
                ) : tools.length === 0 ? (
                  <div className={s.emptyPane}>
                    当前 MCP 服务未返回任何工具。可确认服务配置正常后点击右上角刷新重试。
                  </div>
                ) : filteredTools.length === 0 ? (
                  <div className={s.emptyPane}>
                    没有匹配的工具，请调整关键词或筛选状态。
                  </div>
                ) : (
                  filteredTools.map((tool) => {
                    const enabled = Boolean(draftMap[tool.name]);
                    const role = classifyMcpToolRole(tool);
                    const tokens = estimateToolTokens(tool);
                    const roleTone =
                      role === "readonly"
                        ? "info"
                        : role === "destructive"
                          ? "danger"
                          : "warning";
                    const roleLabel =
                      role === "readonly"
                        ? "只读"
                        : role === "destructive"
                          ? "高危写入"
                          : "写入";
                    return (
                      <div
                        key={tool.name}
                        className={s.toolRow}
                        role="listitem"
                        data-enabled={enabled}
                        data-testid={`mcp-tool-row-${tool.name}`}
                      >
                        <div className={s.toolMain}>
                          <div className={s.toolHead}>
                            <span className={s.toolName}>{tool.name}</span>
                            <Badge tone={roleTone} variant="soft" size="sm">
                              {roleLabel}
                            </Badge>
                            <span className={s.toolTokens}>
                              ~{formatTokenCount(tokens)} Token
                            </span>
                          </div>
                          <p className={s.toolDesc}>
                            {tool.description || "该工具未提供额外说明"}
                          </p>
                        </div>
                        <Switch
                          size="md"
                          checked={enabled}
                          disabled={saving}
                          aria-label={`切换工具 ${tool.name}`}
                          onCheckedChange={(checked) => {
                            setDraftMap((prev) => ({ ...prev, [tool.name]: checked }));
                          }}
                        />
                      </div>
                    );
                  })
                )}
              </div>

              {saveError ? (
                <div className={s.saveErrorBar}>
                  <Alert tone="danger" size="sm" layout="inline" role="alert">
                    {saveError}
                  </Alert>
                </div>
              ) : null}

              <footer className={s.foot}>
                <div className={s.dirtyHint} data-dirty={dirtyCount > 0}>
                  <span>
                    {dirtyCount > 0 ? `有 ${dirtyCount} 项未保存更改` : "与当前生效配置一致"}
                  </span>
                  {dirtyCount > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={saving}
                      onClick={handleReset}
                    >
                      还原
                    </Button>
                  ) : null}
                </div>
                <div className={s.footActions}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    onClick={onClose}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    variant="solid"
                    tone="accent"
                    size="sm"
                    loading={saving}
                    disabled={loading || saving || tools.length === 0}
                    onClick={() => void handleSave()}
                  >
                    保存生效
                  </Button>
                </div>
              </footer>
            </>
          ) : null}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
