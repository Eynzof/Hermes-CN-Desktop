import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useStore } from "jotai";
import { useSearchParams } from "react-router-dom";
import { Button, LoadingState } from "@hermes/shared-ui";
import {
  ChatSearchIcon,
  CtrlPlusIcon,
  ImGatewayIcon,
  ImRefreshIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { McpTestResult } from "@hermes/protocol";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import {
  reloadMcp,
  useInvalidateMcpServers,
  useLocalMcpDiscovery,
  useMcpServersFull,
  useSetMcpEnabled,
  useTestMcpServer,
} from "@/hooks/use-mcp";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  McpAddDialog,
  McpDeleteDialog,
  McpDirectoryPanel,
  McpDiscoveryBanner,
  McpDiscoveryImportDialog,
  McpServerCard,
  McpToolsDrawer,
  type McpAddDialogInitialValues,
  type McpBatchImportSummary,
} from "@/components/mcp";
import { errText } from "@/components/mcp/parse";
import drawerStyles from "@/components/mcp/mcp-tools-drawer.module.css";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { ErrorHintsCard } from "@/components/remote-config/error-hints-card";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import {
  buildInitialToolDraftMap,
  computeMcpToolsStats,
  formatTokenCount,
  isMcpToolsSchemaError,
  normalizeMcpToolFilter,
  useMcpServersRich,
  type McpRichServer,
  type McpRichToolInfo,
  type McpServerToolSummary,
  type NormalizedMcpToolFilter,
} from "@/lib/mcp-tools";
import {
  applyPinningPatchToConfig,
  buildServerDirectPinPatch,
  countServerPinnedTools,
  isServerPinnedDirect,
  mcpPrefixedToolName,
  readToolSearchPinningConfig,
  type McpServerPinSummary,
} from "@/lib/mcp-pinning";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { SectionShell } from "./section-shell";
import s from "./mcp.module.css";

// The v1.0 kernel no longer ships the official MCP catalog (/api/mcp/catalog is
// empty and install returns 410), so servers are added by hand or imported from
// local tools after explicit user confirmation.
type Editor =
  | { kind: "add"; initialValues?: McpAddDialogInitialValues }
  | { kind: "delete"; name: string }
  | { kind: "import" };

type Notice = { tone: "ok" | "warn" | "err"; text: string };

function formatImportNotice(summary: McpBatchImportSummary): { tone: "ok" | "warn"; text: string } {
  const okCount = summary.succeeded.length;
  const failCount = summary.failed.length;
  const namesPreview =
    summary.succeeded.length <= 3
      ? summary.succeeded.join("、")
      : `${summary.succeeded.slice(0, 3).join("、")} 等 ${okCount} 个`;

  if (failCount > 0) {
    const failNames = summary.failed.map((f) => `${f.name}（${f.error}）`).join("；");
    return {
      tone: "warn",
      text: `已导入 ${okCount} 个服务（${namesPreview}），${failCount} 个未成功：${failNames}`,
    };
  }
  if (summary.warnings.length > 0) {
    return {
      tone: "warn",
      text: `已导入 ${okCount} 个服务（${namesPreview}）。注意：${summary.warnings.join("；")}`,
    };
  }
  return {
    tone: "ok",
    text: `已导入 ${okCount} 个 MCP 服务（${namesPreview}）`,
  };
}

export function McpRoute() {
  const profile = useActiveProfileName();
  return <McpRouteInner key={profile} profile={profile} />;
}

function McpRouteInner({ profile }: { profile: string }) {
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );

  const queryClient = useContext(QueryClientContext);
  const configQuery = useConfig(true, profile);
  const patchConfig = usePatchConfig(profile);
  const serversQuery = useMcpServersFull();
  const invalidateMcpServers = useInvalidateMcpServers();
  const isToolsSchemaMismatch =
    serversQuery.isError && isMcpToolsSchemaError(serversQuery.error);
  const richServersQuery = useMcpServersRich(profile, isToolsSchemaMismatch);
  const discovery = useLocalMcpDiscovery();
  const setEnabled = useSetMcpEnabled();
  const testMut = useTestMcpServer();

  const syncRichQueuedRef = useRef(false);
  const refreshRichServers = useCallback(() => {
    if (!queryClient || syncRichQueuedRef.current) return;
    syncRichQueuedRef.current = true;
    queueMicrotask(() => {
      syncRichQueuedRef.current = false;
      if (!mountedRef.current) return;
      void queryClient.invalidateQueries({ queryKey: ["mcp-servers-rich", profile] });
    });
  }, [profile, queryClient]);

  useEffect(() => {
    if (!queryClient) return;
    return queryClient.getQueryCache().subscribe((event) => {
      if (!mountedRef.current) return;
      const key = event.query.queryKey;
      if (!Array.isArray(key) || key[0] !== "mcp-servers-full") return;
      if (key.length > 1 && key[1] !== profile) return;
      // Note: TanStack Query v5 keeps `state.isInvalidated === true` across failed
      // refetches (ZodError), so subsequent `invalidateQueries(["mcp-servers-full"])`
      // calls skip `"invalidate"` and go straight to `"fetch"`. Listening to both
      // (coalesced via microtask) guarantees `["mcp-servers-rich", profile]` always refreshes.
      if (
        event.type === "removed" ||
        (event.type === "updated" &&
          (event.action.type === "invalidate" ||
            event.action.type === "fetch" ||
            event.action.type === "success"))
      ) {
        refreshRichServers();
      }
    });
  }, [profile, queryClient, refreshRichServers]);

  const [editor, setEditor] = useState<Editor | null>(null);
  const [drawerServerName, setDrawerServerName] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [discoveryDismissed, setDiscoveryDismissed] = useState(false);
  const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});
  const [toolsByServer, setToolsByServer] = useState<Record<string, McpRichToolInfo[]>>({});
  const [toolFilterOverrides, setToolFilterOverrides] = useState<
    Record<string, NormalizedMcpToolFilter>
  >({});
  const [testingName, setTestingName] = useState<string | null>(null);
  const [togglingName, setTogglingName] = useState<string | null>(null);
  const [pinningName, setPinningName] = useState<string | null>(null);
  const pinningInFlightRef = useRef<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const reloadSeqRef = useRef(0);

  const servers: McpRichServer[] = useMemo(
    () => (isToolsSchemaMismatch ? (richServersQuery.data ?? []) : (serversQuery.data ?? [])),
    [isToolsSchemaMismatch, richServersQuery.data, serversQuery.data],
  );
  const serversReady = isToolsSchemaMismatch
    ? Boolean(richServersQuery.data)
    : Boolean(serversQuery.data);
  const existingNames = useMemo(() => servers.map((srv) => srv.name), [servers]);
  const existingNameSet = useMemo(() => new Set(existingNames), [existingNames]);
  const unimportedCandidates = useMemo(
    () => discovery.servers.filter((item) => !existingNameSet.has(item.name)),
    [discovery.servers, existingNameSet],
  );
  // 从占用分析跳过来：滚到那个服务并标出来。
  const focused = useSearchParams()[0].get("server");
  const focusedFound = Boolean(focused) && servers.some((server) => server.name === focused);
  useEffect(() => {
    if (!focusedFound) return;
    document.querySelector('[data-focused="true"]')?.scrollIntoView({ block: "center" });
  }, [focused, focusedFound]);
  const isError = isToolsSchemaMismatch ? richServersQuery.isError : serversQuery.isError;
  const isLoading =
    serversQuery.isLoading ||
    (isToolsSchemaMismatch &&
      !richServersQuery.data &&
      (richServersQuery.isLoading || (!richServersQuery.isFetched && !richServersQuery.isError)));
  const loadError = isToolsSchemaMismatch ? richServersQuery.error : serversQuery.error;
  const enabledCount = servers.filter((srv) => srv.enabled).length;

  const toolSummaryByServer = useMemo(() => {
    const map: Record<string, McpServerToolSummary> = {};
    for (const srv of servers) {
      const filter = toolFilterOverrides[srv.name] ?? normalizeMcpToolFilter(srv);
      const cachedTools = toolsByServer[srv.name];
      if (cachedTools && cachedTools.length > 0) {
        const draft = buildInitialToolDraftMap(cachedTools, filter);
        const st = computeMcpToolsStats(cachedTools, draft);
        map[srv.name] = {
          total: st.total,
          enabledCount: st.enabledCount,
          disabledCount: st.disabledCount,
          activeTokens: st.activeTokens,
          savedTokens: st.savedTokens,
          filter,
        };
      } else {
        map[srv.name] = { filter };
      }
    }
    return map;
  }, [servers, toolFilterOverrides, toolsByServer]);

  const pinningConfig = useMemo(
    () => readToolSearchPinningConfig(configQuery.data),
    [configQuery.data],
  );
  const pinningReady = Boolean(configQuery.data) && !configQuery.isError;

  const pinSummaryByServer = useMemo(() => {
    const map: Record<string, McpServerPinSummary> = {};
    const claimedWireNames = new Set<string>();
    const unprobedServerNames: string[] = [];

    for (const srv of servers) {
      const probedTools = toolsByServer[srv.name];
      if (probedTools && probedTools.length > 0) {
        for (const tool of probedTools) {
          claimedWireNames.add(mcpPrefixedToolName(srv.name, tool.name));
        }
      } else {
        unprobedServerNames.push(srv.name);
      }
    }

    for (const srv of servers) {
      const probedTools = toolsByServer[srv.name];
      if (probedTools && probedTools.length > 0) {
        map[srv.name] = countServerPinnedTools(srv.name, pinningConfig, {
          tools: probedTools,
          filter: toolSummaryByServer[srv.name]?.filter,
        });
      } else {
        map[srv.name] = countServerPinnedTools(srv.name, pinningConfig, {
          filter: toolSummaryByServer[srv.name]?.filter,
          allServerNames: unprobedServerNames,
          claimedWireNames,
        });
      }
    }
    return map;
  }, [pinningConfig, servers, toolSummaryByServer, toolsByServer]);

  const totalSavedTokens = useMemo(() => {
    let saved = 0;
    for (const srv of servers) {
      if (!srv.enabled) continue;
      saved += toolSummaryByServer[srv.name]?.savedTokens ?? 0;
    }
    return saved;
  }, [servers, toolSummaryByServer]);

  const drawerServer = useMemo(
    () => (drawerServerName ? (servers.find((srv) => srv.name === drawerServerName) ?? null) : null),
    [drawerServerName, servers],
  );

  const sub = isError
    ? "读取失败"
    : serversReady
      ? `已启用 ${enabledCount} / ${servers.length}`
      : isLoading
        ? "加载中…"
        : "—";

  // 增删改后调用官方 reload.mcp 让改动即时生效；失败不阻断操作，仅降级提示。
  // 批量导入时先立即展示导入结果摘要，再异步触发 reload 并更新状态，避免死 stdio
  // 命令阻塞结果通知 60–90 秒（LOW-01）。
  const runReload = useCallback(
    async (
      okText: string,
      okTone: "ok" | "warn" = "ok",
      options?: { showImmediate?: boolean },
    ) => {
      const startGen = getProfileSwitchGeneration();
      const seq = ++reloadSeqRef.current;
      if (options?.showImmediate) {
        setNotice({ tone: okTone, text: `${okText}。正在后台重新载入 MCP 服务…` });
      }
      setReloading(true);
      try {
        const r = await reloadMcp(profile);
        if (!isScopeActive(startGen) || reloadSeqRef.current !== seq) return;
        // 正常返回 { status: "reloaded" }；若服务端开了确认门则返回
        // confirm_required（理论上 confirm:true 已跳过）。其余已解析的返回都按成功处理。
        if (r?.status === "confirm_required") {
          setNotice({
            tone: "warn",
            text: `${okText}。配置已保存，将在重启内核或开始新对话后生效。`,
          });
        } else {
          setNotice({ tone: okTone, text: okText });
        }
      } catch {
        if (!isScopeActive(startGen) || reloadSeqRef.current !== seq) return;
        setNotice({
          tone: "warn",
          text: `${okText}。配置已保存，但没能立即生效，重启内核或开始新对话后会生效。`,
        });
      } finally {
        if (isScopeActive(startGen) && reloadSeqRef.current === seq) {
          setReloading(false);
        }
      }
    },
    [isScopeActive, profile],
  );

  const handleManualScan = async () => {
    const startGen = getProfileSwitchGeneration();
    setDiscoveryDismissed(false);
    try {
      const fresh = await discovery.rescan();
      if (!isScopeActive(startGen) || !fresh) return;
      if (fresh.isolated) {
        setNotice({ tone: "warn", text: "当前处于隔离模式，已关闭本机 MCP 扫描。" });
        return;
      }
      if (!fresh.enabled || fresh.servers.length === 0) {
        setNotice({ tone: "ok", text: "未在本机其他工具中发现可导入的 MCP 服务。" });
        return;
      }
      const freshUnimported = fresh.servers.filter((item) => !existingNameSet.has(item.name));
      if (freshUnimported.length === 0) {
        setNotice({ tone: "ok", text: "本机已发现的 MCP 服务均已在当前档案中配置。" });
        return;
      }
      setEditor({ kind: "import" });
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setNotice({ tone: "err", text: `扫描本机 MCP 失败：${errText(err)}` });
    }
  };

  const handleToggleServerDirect = useCallback(
    async (server: McpRichServer) => {
      if (!pinningReady || pinningInFlightRef.current) return;
      const startGen = getProfileSwitchGeneration();
      const nextDirect = !isServerPinnedDirect(server.name, pinningConfig);
      const patch = buildServerDirectPinPatch(server.name, nextDirect, pinningConfig);
      if (!patch) return;

      pinningInFlightRef.current = server.name;
      setPinningName(server.name);
      try {
        const res = await patchConfig.mutateAsync(patch);
        if (!isScopeActive(startGen)) return;
        if (
          res &&
          typeof res === "object" &&
          "ok" in res &&
          (res as { ok?: unknown }).ok === false
        ) {
          throw new Error("内核未确认保存常驻直调配置");
        }
        queryClient?.setQueryData<Record<string, unknown>>(["config", profile], (prev) =>
          applyPinningPatchToConfig(prev, patch),
        );
        setNotice({
          tone: "ok",
          text: nextDirect
            ? `已开启 ${server.name} 整服务常驻直调，新对话中该服务的已启用工具将每轮直接可见。`
            : `已取消 ${server.name} 整服务常驻直调，新对话中将恢复按需发现。`,
        });
      } catch (err) {
        if (!isScopeActive(startGen)) return;
        setNotice({ tone: "err", text: `更新 ${server.name} 常驻状态失败：${errText(err)}` });
      } finally {
        if (pinningInFlightRef.current === server.name) {
          pinningInFlightRef.current = null;
        }
        if (isScopeActive(startGen)) {
          setPinningName((cur) => (cur === server.name ? null : cur));
        }
      }
    },
    [isScopeActive, patchConfig, pinningConfig, pinningReady, profile, queryClient],
  );

  const handleToggle = (server: McpRichServer) => {
    const startGen = getProfileSwitchGeneration();
    const next = !server.enabled;
    setTogglingName(server.name);
    setEnabled.mutate(
      { name: server.name, enabled: next },
      {
        onSuccess: () => {
          if (!isScopeActive(startGen)) return;
          refreshRichServers();
          void runReload(`已${next ? "启用" : "停用"} ${server.name}`);
        },
        onError: (err) => {
          if (!isScopeActive(startGen)) return;
          setNotice({ tone: "err", text: errText(err) });
        },
        onSettled: () => {
          if (isScopeActive(startGen)) setTogglingName(null);
        },
      },
    );
  };

  const handleTest = (server: McpRichServer) => {
    const startGen = getProfileSwitchGeneration();
    setTestingName(server.name);
    testMut.mutate(server.name, {
      onSuccess: (res) => {
        if (!isScopeActive(startGen)) return;
        setTestResults((prev) => ({ ...prev, [server.name]: res }));
        if (res.ok && res.tools.length > 0) {
          setToolsByServer((prev) =>
            prev[server.name]?.some((t) => typeof t.schema_chars === "number")
              ? prev
              : { ...prev, [server.name]: res.tools },
          );
        }
        if (!res.ok) setNotice({ tone: "err", text: `${server.name}：${res.error ?? "连接失败"}` });
      },
      onError: (err) => {
        if (!isScopeActive(startGen)) return;
        const error = errText(err);
        setTestResults((prev) => ({ ...prev, [server.name]: { ok: false, error, tools: [] } }));
        setNotice({ tone: "err", text: error });
      },
      onSettled: () => {
        if (isScopeActive(startGen)) setTestingName(null);
      },
    });
  };

  const showDiscoveryBanner =
    !isError &&
    serversReady &&
    discovery.enabled &&
    !discoveryDismissed &&
    unimportedCandidates.length > 0;

  return (
    <SectionShell title="MCP 服务" sub={sub}>
      <ContentActionStrip
        lead="MCP（Model Context Protocol）服务可以给 Hermes 接入外部工具。在这里可以添加、启停和测试服务。改动会立即生效，不用手动改配置或重启。"
        actions={
          !isError ? (
            <>
              {discovery.enabled && (
                <Button
                  variant="outline"
                  size="md"
                  leadingIcon={<ChatSearchIcon size={16} />}
                  loading={discovery.isRescanning}
                  onClick={() => void handleManualScan()}
                >
                  {discovery.hasScanned ? "重新扫描" : "扫描本机"}
                </Button>
              )}
              <Button
                variant="outline"
                size="md"
                leadingIcon={<ImRefreshIcon size={16} />}
                loading={reloading}
                onClick={() => runReload("已重新载入 MCP")}
              >
                重新载入
              </Button>
              <Button
                variant="solid"
                tone="accent"
                size="md"
                leadingIcon={<CtrlPlusIcon size={16} />}
                onClick={() => setEditor({ kind: "add" })}
              >
                添加服务
              </Button>
            </>
          ) : undefined
        }
      />

      {showDiscoveryBanner && (
        <McpDiscoveryBanner
          candidates={unimportedCandidates}
          onOpenDialog={() => setEditor({ kind: "import" })}
          onDismiss={() => setDiscoveryDismissed(true)}
        />
      )}

      <PlacementSlot
        slot="mcp.directory"
        requireVerified
        configured={servers.length > 0}
        className={s.slot}
        onApplyPreset={(preset) => {
          if (preset.kind === "mcp_template") {
            setEditor({
              kind: "add",
              initialValues: {
                name: preset.name,
                transport: "http",
                url: preset.url,
                docsUrl: preset.docsUrl,
              },
            });
          }
        }}
      />

      {notice && (
        <>
          <div className={s.notice} data-tone={notice.tone}>
            {notice.tone === "ok" ? (
              <SysSuccessIcon size={16} className={s.noticeIcon} aria-hidden="true" />
            ) : notice.tone === "err" ? (
              <SysFailIcon size={16} className={s.noticeIcon} aria-hidden="true" />
            ) : (
              <SysWarnIcon size={16} className={s.noticeIcon} aria-hidden="true" />
            )}
            <span>{notice.text}</span>
            <button type="button" className={s.noticeDismiss} onClick={() => setNotice(null)}>
              知道了
            </button>
          </div>
          {notice.tone === "err" ? (
            <ErrorHintsCard source="mcp" message={notice.text} className={s.slot} />
          ) : null}
        </>
      )}

      {/* ── 我的 MCP 服务 ── */}
      <div className={s.sectionHead}>
        <ImGatewayIcon size={16} />
        <span className={s.sectionTitle}>我的 MCP 服务</span>
        {!isError && serversReady && (
          <span className={s.sectionCount}>{servers.length}</span>
        )}
        {!isError && totalSavedTokens > 0 ? (
          <span className={drawerStyles.sectionSummary}>
            已启用服务合计每次对话节省约 <strong>{formatTokenCount(totalSavedTokens)} Token</strong>
          </span>
        ) : null}
      </div>

      {isError ? (
        <div className={s.errorState}>
          <strong>MCP 服务读取失败。</strong>
          <p>
            {loadError instanceof Error ? loadError.message : "未知错误"}
            。通常重启一下内核就能解决。
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void (isToolsSchemaMismatch ? richServersQuery.refetch() : serversQuery.refetch())}
          >
            重试
          </Button>
          <ErrorHintsCard
            source="mcp"
            message={loadError instanceof Error ? loadError.message : ""}
          />
        </div>
      ) : isLoading ? (
        <LoadingState variant="block" label="正在加载 MCP 服务…" />
      ) : servers.length === 0 ? (
        <div className={s.emptyState}>
          {showDiscoveryBanner
            ? "还没有配置 MCP 服务。可以从上方导入本机已发现的服务，或点“添加服务”手动配置。"
            : "还没有 MCP 服务。点上方“添加服务”。"}
        </div>
      ) : (
        <div className={s.list} data-tour="mcp-server-list">
          {servers.map((server) => (
            <McpServerCard
              key={`${profile}:${server.name}`}
              server={server}
              focused={server.name === focused}
              selected={drawerServerName === server.name}
              toolSummary={toolSummaryByServer[server.name]}
              pinSummary={pinSummaryByServer[server.name]}
              pinning={pinningName === server.name}
              pinningBusy={Boolean(pinningName)}
              pinningReady={pinningReady}
              result={testResults[server.name]}
              testing={testingName === server.name}
              toggling={togglingName === server.name}
              onManageTools={() => setDrawerServerName(server.name)}
              onToggleServerDirect={() => void handleToggleServerDirect(server)}
              onTest={() => handleTest(server)}
              reloading={reloading}
              onToggle={() => handleToggle(server)}
              onDelete={() => setEditor({ kind: "delete", name: server.name })}
            />
          ))}
        </div>
      )}

      <McpDirectoryPanel
        onPrefillRemote={(initialValues) => setEditor({ kind: "add", initialValues })}
      />

      <McpToolsDrawer
        open={Boolean(drawerServer)}
        server={drawerServer}
        profile={profile}
        initialTools={drawerServer ? toolsByServer[drawerServer.name] : undefined}
        initialFilter={drawerServer ? toolSummaryByServer[drawerServer.name]?.filter : undefined}
        pinningConfig={pinningConfig}
        pinningReady={pinningReady}
        onSavePinning={(patch) => patchConfig.mutateAsync(patch)}
        onFilterCommitted={(name, nextFilter, loadedTools) => {
          const nextToolsField =
            nextFilter.mode === "include"
              ? { include: nextFilter.include, exclude: null }
              : nextFilter.mode === "exclude"
                ? { include: null, exclude: nextFilter.exclude }
                : null;
          if (queryClient && servers.length > 0) {
            const updatedServers = servers.map((srv) =>
              srv.name === name ? { ...srv, tools: nextToolsField } : srv,
            );
            queryClient.setQueryData<McpRichServer[]>(
              ["mcp-servers-full", profile],
              updatedServers,
            );
            queryClient.setQueryData<McpRichServer[]>(
              ["mcp-servers-rich", profile],
              updatedServers,
            );
          }
          setToolFilterOverrides((prev) => ({ ...prev, [name]: nextFilter }));
          setToolsByServer((prev) => ({ ...prev, [name]: loadedTools }));
          void invalidateMcpServers();
          refreshRichServers();
        }}
        onClose={() => setDrawerServerName(null)}
        onToolsLoaded={(name, loadedTools) => {
          setToolsByServer((prev) => ({ ...prev, [name]: loadedTools }));
        }}
        onSaved={(name, nextFilter, loadedTools, stats, meta) => {
          if (meta?.pinningPatch) {
            queryClient?.setQueryData<Record<string, unknown>>(["config", profile], (prev) =>
              applyPinningPatchToConfig(prev, meta.pinningPatch!),
            );
          }
          setToolsByServer((prev) => ({ ...prev, [name]: loadedTools }));
          setDrawerServerName(null);

          if (meta && !meta.filterChanged && meta.pinningChanged) {
            const pinSummaryText = meta.serverDirect
              ? `已为 ${name} 开启整服务常驻直调（共 ${meta.pinnedCount} 项工具），将在新对话中生效。`
              : meta.pinnedCount > 0
                ? `已保存 ${name} 常驻直调配置（常驻 ${meta.pinnedCount} 项，约 ${formatTokenCount(meta.pinnedTokens)} Token 固定上下文），将在新对话中生效。`
                : `已清除 ${name} 的常驻直调工具，新对话中将恢复按需发现。`;
            setNotice({ tone: "ok", text: pinSummaryText });
            return;
          }

          const nextToolsField =
            nextFilter.mode === "include"
              ? { include: nextFilter.include, exclude: null }
              : nextFilter.mode === "exclude"
                ? { include: null, exclude: nextFilter.exclude }
                : null;
          if (queryClient && servers.length > 0) {
            const updatedServers = servers.map((srv) =>
              srv.name === name ? { ...srv, tools: nextToolsField } : srv,
            );
            queryClient.setQueryData<McpRichServer[]>(
              ["mcp-servers-full", profile],
              updatedServers,
            );
            queryClient.setQueryData<McpRichServer[]>(
              ["mcp-servers-rich", profile],
              updatedServers,
            );
          }
          setToolFilterOverrides((prev) => ({ ...prev, [name]: nextFilter }));
          void invalidateMcpServers();
          refreshRichServers();
          const baseMsg =
            stats.savedTokens > 0
              ? `已保存 ${name} 工具配置（启用 ${stats.enabledCount}/${stats.total}），每次新对话预计节省约 ${formatTokenCount(stats.savedTokens)} Token`
              : `已保存 ${name} 工具配置，当前全部 ${stats.total} 个工具均已启用`;
          const msg = meta?.pinningChanged
            ? `${baseMsg}，常驻直调配置已同步更新`
            : baseMsg;
          void runReload(msg);
        }}
      />

      {editor?.kind === "add" && (
        <McpAddDialog
          key={editor.initialValues?.url ?? "manual"}
          existingNames={existingNames}
          initialValues={editor.initialValues}
          onClose={() => setEditor(null)}
          onSaved={() => {
            refreshRichServers();
            void runReload("服务已添加");
          }}
        />
      )}
      {editor?.kind === "import" && (
        <McpDiscoveryImportDialog
          candidates={discovery.servers}
          existingNames={existingNames}
          profile={profile}
          isScopeActive={isScopeActive}
          onClose={() => setEditor(null)}
          onImported={(summary) => {
            setDiscoveryDismissed(true);
            refreshRichServers();
            const { tone, text } = formatImportNotice(summary);
            void runReload(text, tone, { showImmediate: true });
          }}
        />
      )}
      {editor?.kind === "delete" && (
        <McpDeleteDialog
          name={editor.name}
          onClose={() => setEditor(null)}
          onDeleted={() => {
            const deletedName = editor.name;
            setTestResults((prev) => {
              const next = { ...prev };
              delete next[deletedName];
              return next;
            });
            setToolsByServer((prev) => {
              if (!(deletedName in prev)) return prev;
              const next = { ...prev };
              delete next[deletedName];
              return next;
            });
            setToolFilterOverrides((prev) => {
              if (!(deletedName in prev)) return prev;
              const next = { ...prev };
              delete next[deletedName];
              return next;
            });
            setDrawerServerName((current) => (current === deletedName ? null : current));
            refreshRichServers();
            void runReload(`已删除 ${deletedName}`);
          }}
        />
      )}
    </SectionShell>
  );
}
