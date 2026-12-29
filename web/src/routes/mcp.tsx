import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "jotai";
import { useSearchParams } from "react-router-dom";
import { Button, LoadingState } from "@hermes/shared-ui";
import { CtrlPlusIcon, ImGatewayIcon, ImRefreshIcon } from "@hermes/icons";
import type { McpServer, McpTestResult } from "@hermes/protocol";
import {
  reloadMcp,
  useMcpServersFull,
  useSetMcpEnabled,
  useTestMcpServer,
} from "@/hooks/use-mcp";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { McpAddDialog, McpDeleteDialog, McpServerCard } from "@/components/mcp";
import { errText } from "@/components/mcp/parse";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { SectionShell } from "./section-shell";
import s from "./mcp.module.css";

// The v1.0 kernel no longer ships the official MCP catalog (/api/mcp/catalog is
// empty and install returns 410), so servers are added by hand only.
type Editor = { kind: "add" } | { kind: "delete"; name: string };

type Notice = { tone: "ok" | "warn" | "err"; text: string };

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
  const setEnabled = useSetMcpEnabled();
  const testMut = useTestMcpServer();

  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});
  const [testingName, setTestingName] = useState<string | null>(null);
  const [togglingName, setTogglingName] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  const servers = serversQuery.data ?? [];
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
  const runReload = useCallback(async (okText: string) => {
    const startGen = getProfileSwitchGeneration();
    setReloading(true);
    try {
      const r = await reloadMcp(profile);
      if (!isScopeActive(startGen)) return;
      // 正常返回 { status: "reloaded" }；若服务端开了确认门则返回
      // confirm_required（理论上 confirm:true 已跳过）。其余已解析的返回都按成功处理。
      if (r?.status === "confirm_required") {
        setNotice({
          tone: "warn",
          text: "配置已保存，将在重启内核或开始新对话后生效。",
        });
      } else {
        setNotice({ tone: "ok", text: okText });
      }
    } catch {
      if (!isScopeActive(startGen)) return;
      setNotice({
        tone: "warn",
        text: "配置已保存，但没能立即生效，重启内核或开始新对话后会生效。",
      });
    } finally {
      if (isScopeActive(startGen)) setReloading(false);
    }
  }, [isScopeActive, profile]);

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

  return (
    <SectionShell title="MCP 服务" sub={sub}>
      <ContentActionStrip
        lead="MCP（Model Context Protocol）服务可以给 Hermes 接入外部工具。在这里可以添加、启停和测试服务。改动会立即生效，不用手动改配置或重启。"
        actions={
          !isError ? (
            <>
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

      {notice && (
        <div className={s.notice} data-tone={notice.tone}>
          <span>{notice.text}</span>
          <button type="button" className={s.noticeDismiss} onClick={() => setNotice(null)}>
            知道了
          </button>
        </div>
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
        </div>
      ) : isLoading ? (
        <LoadingState variant="block" label="正在加载 MCP 服务…" />
      ) : servers.length === 0 ? (
        <div className={s.emptyState}>
          还没有 MCP 服务。点上方“添加服务”。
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

      {editor?.kind === "add" && (
        <McpAddDialog
          existingNames={servers.map((srv) => srv.name)}
          onClose={() => setEditor(null)}
          onSaved={() => runReload("服务已添加")}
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
