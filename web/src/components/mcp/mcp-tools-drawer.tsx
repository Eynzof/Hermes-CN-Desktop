import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Drawer, LoadingState } from "@hermes/shared-ui";
import { ChatSearchIcon, CtrlCloseIcon, ImRefreshIcon } from "@hermes/icons";
import {
  buildInitialToolDraftMap,
  buildMcpToolsUpdatePayload,
  classifyMcpToolRole,
  computeMcpToolsStats,
  countDirtyTools,
  isUnsupportedMcpToolsEndpointError,
  normalizeMcpToolFilter,
  probeMcpServerTools,
  saveMcpServerToolsFilter,
  type McpRichServer,
  type McpRichToolInfo,
  type McpToolsStats,
  type NormalizedMcpToolFilter,
} from "@/lib/mcp-tools";
import {
  buildDrawerPinningPatch,
  buildInitialPinnedDraftMap,
  computePinnedToolsStats,
  countDirtyDrawerChanges,
  EMPTY_TOOL_SEARCH_PINNING_CONFIG,
  isServerPinnedDirect,
  patchMcpPinningConfig,
  type ToolSearchPinningConfig,
} from "@/lib/mcp-pinning";
import { McpToolRow } from "./mcp-tool-row";
import { McpToolsDrawerMetrics } from "./mcp-tools-drawer-metrics";
import { errText, transportTone } from "./parse";
import s from "./mcp-tools-drawer.module.css";

type ToolFilterTab = "all" | "enabled" | "pinned" | "disabled";

export interface McpDrawerSaveMeta {
  filterChanged: boolean;
  pinningChanged: boolean;
  pinningPatch: Record<string, unknown> | null;
  serverDirect: boolean;
  pinnedCount: number;
  pinnedTokens: number;
}

export interface McpToolsDrawerProps {
  open: boolean;
  server: McpRichServer | null;
  profile: string;
  initialTools?: McpRichToolInfo[];
  initialFilter?: NormalizedMcpToolFilter;
  pinningConfig?: ToolSearchPinningConfig;
  pinningReady?: boolean;
  onSavePinning?: (patch: Record<string, unknown>) => Promise<unknown>;
  onFilterCommitted?: (
    serverName: string,
    nextFilter: NormalizedMcpToolFilter,
    tools: McpRichToolInfo[],
  ) => void;
  onClose: () => void;
  onToolsLoaded?: (serverName: string, tools: McpRichToolInfo[]) => void;
  onSaved: (
    serverName: string,
    nextFilter: NormalizedMcpToolFilter,
    tools: McpRichToolInfo[],
    stats: McpToolsStats,
    meta?: McpDrawerSaveMeta,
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
  pinningConfig = EMPTY_TOOL_SEARCH_PINNING_CONFIG,
  pinningReady = true,
  onSavePinning,
  onFilterCommitted,
  onClose,
  onToolsLoaded,
  onSaved,
}: McpToolsDrawerProps) {
  const [tools, setTools] = useState<McpRichToolInfo[]>(initialTools ?? []);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baselineMap, setBaselineMap] = useState<Record<string, boolean>>({});
  const [draftMap, setDraftMap] = useState<Record<string, boolean>>({});
  const [pinnedBaselineMap, setPinnedBaselineMap] = useState<Record<string, boolean>>({});
  const [pinnedDraftMap, setPinnedDraftMap] = useState<Record<string, boolean>>({});
  const [serverDirectBaseline, setServerDirectBaseline] = useState(false);
  const [serverDirectDraft, setServerDirectDraft] = useState(false);
  const [search, setSearch] = useState("");
  const [filterTab, setFilterTab] = useState<ToolFilterTab>("all");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const sessionSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const baselineMapRef = useRef<Record<string, boolean>>({});
  const pinnedBaselineMapRef = useRef<Record<string, boolean>>({});
  const serverDirectBaselineRef = useRef(false);
  const pinningConfigRef = useRef(pinningConfig);
  pinningConfigRef.current = pinningConfig;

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
      targetName: string,
      nextTools: McpRichToolInfo[],
      filter: NormalizedMcpToolFilter,
      preserveDirty = false,
    ) => {
      const nextBaseline = buildInitialToolDraftMap(nextTools, filter);
      const prevBaseline = baselineMapRef.current;
      baselineMapRef.current = nextBaseline;

      const nextPinnedBaseline = buildInitialPinnedDraftMap(
        targetName,
        nextTools,
        pinningConfigRef.current,
      );
      const prevPinnedBaseline = pinnedBaselineMapRef.current;
      pinnedBaselineMapRef.current = nextPinnedBaseline;

      setTools(nextTools);
      setBaselineMap(nextBaseline);
      setPinnedBaselineMap(nextPinnedBaseline);
      if (!preserveDirty) {
        setDraftMap(nextBaseline);
        setPinnedDraftMap(nextPinnedBaseline);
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
      setPinnedDraftMap((prevDraft) => {
        const merged: Record<string, boolean> = {};
        for (const tool of nextTools) {
          const hasPrevDraft = Object.prototype.hasOwnProperty.call(prevDraft, tool.name);
          const hasPrevBase = Object.prototype.hasOwnProperty.call(prevPinnedBaseline, tool.name);
          const wasDirty =
            hasPrevDraft &&
            (!hasPrevBase ||
              Boolean(prevDraft[tool.name]) !== Boolean(prevPinnedBaseline[tool.name]));
          merged[tool.name] = wasDirty
            ? Boolean(prevDraft[tool.name])
            : Boolean(nextPinnedBaseline[tool.name]);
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
        applyDiscoveredTools(targetName, res.tools, filter, preserveDirty);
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

    const initialDirect = isServerPinnedDirect(serverName, pinningConfigRef.current);
    serverDirectBaselineRef.current = initialDirect;
    setServerDirectBaseline(initialDirect);
    setServerDirectDraft(initialDirect);

    if (initialTools && initialTools.length > 0) {
      applyDiscoveredTools(serverName, initialTools, activeFilter, false);
      // If cached list came from an older probe without schema_chars/annotations,
      // silently enrich while preserving any user edits made before enrichment settles.
      if (!hasRichToolMetadata(initialTools)) {
        void loadTools(serverName, activeFilter, false, true);
      }
    } else {
      baselineMapRef.current = {};
      pinnedBaselineMapRef.current = {};
      setTools([]);
      setBaselineMap({});
      setDraftMap({});
      setPinnedBaselineMap({});
      setPinnedDraftMap({});
      void loadTools(serverName, activeFilter, false, false);
    }
    return () => {
      reqSeqRef.current += 1;
      sessionSeqRef.current += 1;
    };
    // Intentionally scoped to drawer open + target server identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serverName, profile]);

  const pinningSyncKey = useMemo(() => {
    if (!serverName) return "";
    const direct = isServerPinnedDirect(serverName, pinningConfig) ? "1" : "0";
    return `${direct}:${pinningConfig.alwaysLoad.join("\0")}`;
  }, [pinningConfig, serverName]);

  // Sync pinning baselines if config finishes loading or refreshes after drawer opens,
  // without clobbering any unsaved edits the user already made.
  useEffect(() => {
    if (!open || !serverName || saving) return;
    const nextDirect = isServerPinnedDirect(serverName, pinningConfig);
    const prevDirectBase = serverDirectBaselineRef.current;
    serverDirectBaselineRef.current = nextDirect;
    setServerDirectBaseline(nextDirect);
    setServerDirectDraft((prevDraft) =>
      prevDraft === prevDirectBase ? nextDirect : prevDraft,
    );

    if (tools.length === 0) return;
    const nextPinnedBaseline = buildInitialPinnedDraftMap(serverName, tools, pinningConfig);
    const prevPinnedBase = pinnedBaselineMapRef.current;
    pinnedBaselineMapRef.current = nextPinnedBaseline;
    setPinnedBaselineMap(nextPinnedBaseline);
    setPinnedDraftMap((prevDraft) => {
      const merged: Record<string, boolean> = {};
      for (const tool of tools) {
        const hasPrevDraft = Object.prototype.hasOwnProperty.call(prevDraft, tool.name);
        const hasPrevBase = Object.prototype.hasOwnProperty.call(prevPinnedBase, tool.name);
        const wasDirty =
          hasPrevDraft &&
          hasPrevBase &&
          Boolean(prevDraft[tool.name]) !== Boolean(prevPinnedBase[tool.name]);
        merged[tool.name] = wasDirty
          ? Boolean(prevDraft[tool.name])
          : Boolean(nextPinnedBaseline[tool.name]);
      }
      return merged;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serverName, pinningSyncKey]);

  const stats = useMemo(() => computeMcpToolsStats(tools, draftMap), [tools, draftMap]);
  const pinnedStats = useMemo(
    () => computePinnedToolsStats(tools, draftMap, pinnedDraftMap, serverDirectDraft),
    [draftMap, pinnedDraftMap, serverDirectDraft, tools],
  );
  const dirtyCount = useMemo(
    () =>
      countDirtyDrawerChanges(
        tools,
        baselineMap,
        draftMap,
        pinnedBaselineMap,
        pinnedDraftMap,
        serverDirectBaseline,
        serverDirectDraft,
      ),
    [
      baselineMap,
      draftMap,
      pinnedBaselineMap,
      pinnedDraftMap,
      serverDirectBaseline,
      serverDirectDraft,
      tools,
    ],
  );

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tools.filter((tool) => {
      const enabled = Boolean(draftMap[tool.name]);
      const effectivelyPinned = enabled && (serverDirectDraft || Boolean(pinnedDraftMap[tool.name]));
      if (filterTab === "enabled" && !enabled) return false;
      if (filterTab === "disabled" && enabled) return false;
      if (filterTab === "pinned" && !effectivelyPinned) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q)
      );
    });
  }, [draftMap, filterTab, pinnedDraftMap, search, serverDirectDraft, tools]);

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
    setPinnedDraftMap({ ...pinnedBaselineMap });
    setServerDirectDraft(serverDirectBaseline);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (!server || saving) return;
    const targetName = server.name;
    const targetProfile = profile;
    const saveSeq = sessionSeqRef.current;
    const snapshotTools = tools;
    const snapshotBaseline = { ...baselineMap };
    const snapshotDraft = { ...draftMap };
    const snapshotPinnedDraft = { ...pinnedDraftMap };
    const snapshotServerDirect = serverDirectDraft;
    const snapshotPinning = pinningConfigRef.current;
    const snapshotStats = computeMcpToolsStats(snapshotTools, snapshotDraft);
    const snapshotPinnedStats = computePinnedToolsStats(
      snapshotTools,
      snapshotDraft,
      snapshotPinnedDraft,
      snapshotServerDirect,
    );

    const filterChanged = countDirtyTools(snapshotTools, snapshotBaseline, snapshotDraft) > 0;
    const pinningPatch = pinningReady
      ? buildDrawerPinningPatch({
          serverName: targetName,
          tools: snapshotTools,
          baselineEnabledMap: snapshotBaseline,
          enabledDraftMap: snapshotDraft,
          pinnedDraftMap: snapshotPinnedDraft,
          serverDirectDraft: snapshotServerDirect,
          currentPinning: snapshotPinning,
        })
      : null;
    const shouldSavePinning = pinningPatch !== null;
    const shouldSaveFilter = filterChanged || !shouldSavePinning;

    setSaving(true);
    setSaveError(null);
    let committedFilter = activeFilter;
    let filterSavedNow = false;

    try {
      if (shouldSaveFilter) {
        const payload = buildMcpToolsUpdatePayload(snapshotTools, snapshotDraft, targetProfile);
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
        committedFilter = normalizeMcpToolFilter({ tools: res.tools ?? payload });
        const nextBaseline = buildInitialToolDraftMap(snapshotTools, committedFilter);
        baselineMapRef.current = nextBaseline;
        setBaselineMap(nextBaseline);
        setDraftMap(nextBaseline);
        filterSavedNow = true;
        if (shouldSavePinning) {
          onFilterCommitted?.(targetName, committedFilter, snapshotTools);
        }
      }

      if (shouldSavePinning && pinningPatch) {
        try {
          const pinRes = onSavePinning
            ? await onSavePinning(pinningPatch)
            : await patchMcpPinningConfig(pinningPatch, targetProfile);
          if (!mountedRef.current || sessionSeqRef.current !== saveSeq) return;
          if (
            pinRes &&
            typeof pinRes === "object" &&
            "ok" in pinRes &&
            (pinRes as { ok?: unknown }).ok === false
          ) {
            throw new Error("内核未确认保存常驻直调配置");
          }
        } catch (pinErr) {
          if (!mountedRef.current || sessionSeqRef.current !== saveSeq) return;
          const detail = errText(pinErr);
          setSaveError(
            filterSavedNow
              ? `工具启用范围已保存，但常驻直调配置保存失败：${detail}。可直接重新点击保存重试。`
              : `保存常驻直调配置失败：${detail}`,
          );
          return;
        }

        const nextPinnedBaseline: Record<string, boolean> = {};
        for (const tool of snapshotTools) {
          nextPinnedBaseline[tool.name] = Boolean(
            snapshotDraft[tool.name] && snapshotPinnedDraft[tool.name],
          );
        }
        pinnedBaselineMapRef.current = nextPinnedBaseline;
        serverDirectBaselineRef.current = snapshotServerDirect;
        setPinnedBaselineMap(nextPinnedBaseline);
        setPinnedDraftMap(nextPinnedBaseline);
        setServerDirectBaseline(snapshotServerDirect);
        setServerDirectDraft(snapshotServerDirect);
      }

      onSaved(targetName, committedFilter, snapshotTools, snapshotStats, {
        filterChanged: shouldSaveFilter,
        pinningChanged: shouldSavePinning,
        pinningPatch,
        serverDirect: snapshotServerDirect,
        pinnedCount: snapshotPinnedStats.pinnedCount,
        pinnedTokens: snapshotPinnedStats.pinnedTokens,
      });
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

              <McpToolsDrawerMetrics
                stats={stats}
                pinnedStats={pinnedStats}
                serverEnabled={server.enabled}
                serverDirectDraft={serverDirectDraft}
                pinningReady={pinningReady}
                saving={saving}
                onToggleServerDirect={(checked) => setServerDirectDraft(checked)}
              />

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
                        ["pinned", "已常驻"],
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
                    {filterTab === "pinned" && !search.trim()
                      ? "暂无常驻直调的工具，可点击工具右侧图钉图标或开启上方整服务常驻。"
                      : "没有匹配的工具，请调整关键词或筛选状态。"}
                  </div>
                ) : (
                  filteredTools.map((tool) => (
                    <McpToolRow
                      key={tool.name}
                      tool={tool}
                      enabled={Boolean(draftMap[tool.name])}
                      pinned={Boolean(pinnedDraftMap[tool.name])}
                      serverDirect={serverDirectDraft}
                      pinningReady={pinningReady}
                      saving={saving}
                      onToggleEnabled={(checked) => {
                        setDraftMap((prev) => ({ ...prev, [tool.name]: checked }));
                      }}
                      onTogglePinned={() => {
                        setPinnedDraftMap((prev) => ({
                          ...prev,
                          [tool.name]: !prev[tool.name],
                        }));
                      }}
                    />
                  ))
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
