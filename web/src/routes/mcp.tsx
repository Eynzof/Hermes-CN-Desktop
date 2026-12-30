import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import type { McpServer, McpTestResult } from "@hermes/protocol";
import {
  reloadMcp,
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
  type McpAddDialogInitialValues,
  type McpBatchImportSummary,
} from "@/components/mcp";
import { errText } from "@/components/mcp/parse";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { ErrorHintsCard } from "@/components/remote-config/error-hints-card";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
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

  const serversQuery = useMcpServersFull();
  const discovery = useLocalMcpDiscovery();
  const setEnabled = useSetMcpEnabled();
  const testMut = useTestMcpServer();

  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [discoveryDismissed, setDiscoveryDismissed] = useState(false);
  const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});
  const [testingName, setTestingName] = useState<string | null>(null);
  const [togglingName, setTogglingName] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const reloadSeqRef = useRef(0);

  const servers = serversQuery.data ?? [];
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
  const isError = serversQuery.isError;
  const isLoading = serversQuery.isLoading;
  const enabledCount = servers.filter((srv) => srv.enabled).length;

  const sub = isError
    ? "读取失败"
    : serversQuery.data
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

  const handleToggle = (server: McpServer) => {
    const startGen = getProfileSwitchGeneration();
    const next = !server.enabled;
    setTogglingName(server.name);
    setEnabled.mutate(
      { name: server.name, enabled: next },
      {
        onSuccess: () => {
          if (!isScopeActive(startGen)) return;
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

  const handleTest = (server: McpServer) => {
    const startGen = getProfileSwitchGeneration();
    setTestingName(server.name);
    testMut.mutate(server.name, {
      onSuccess: (res) => {
        if (!isScopeActive(startGen)) return;
        setTestResults((prev) => ({ ...prev, [server.name]: res }));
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
    Boolean(serversQuery.data) &&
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
        {!isError && serversQuery.data && (
          <span className={s.sectionCount}>{servers.length}</span>
        )}
      </div>

      {isError ? (
        <div className={s.errorState}>
          <strong>MCP 服务读取失败。</strong>
          <p>
            {serversQuery.error instanceof Error ? serversQuery.error.message : "未知错误"}
            。通常重启一下内核就能解决。
          </p>
          <Button variant="outline" size="sm" onClick={() => void serversQuery.refetch()}>
            重试
          </Button>
          <ErrorHintsCard
            source="mcp"
            message={serversQuery.error instanceof Error ? serversQuery.error.message : ""}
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
        <div className={s.list}>
          {servers.map((server) => (
            <McpServerCard
              key={`${profile}:${server.name}`}
              server={server}
              focused={server.name === focused}
              result={testResults[server.name]}
              testing={testingName === server.name}
              toggling={togglingName === server.name}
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

      {editor?.kind === "add" && (
        <McpAddDialog
          key={editor.initialValues?.url ?? "manual"}
          existingNames={existingNames}
          initialValues={editor.initialValues}
          onClose={() => setEditor(null)}
          onSaved={() => runReload("服务已添加")}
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
            setTestResults((prev) => {
              const next = { ...prev };
              delete next[editor.name];
              return next;
            });
            void runReload(`已删除 ${editor.name}`);
          }}
        />
      )}
    </SectionShell>
  );
}
