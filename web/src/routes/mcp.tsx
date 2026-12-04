import { useCallback, useState } from "react";
import { Button, LoadingState } from "@hermes/shared-ui";
import { Package, Plus, RefreshCw, Server } from "lucide-react";
import type { McpCatalogEntry, McpServer, McpTestResult } from "@hermes/protocol";
import {
  reloadMcp,
  useInstallCatalogEntry,
  useMcpCatalog,
  useMcpServersFull,
  useSetMcpEnabled,
  useTestMcpServer,
} from "@/hooks/use-mcp";
import {
  McpAddDialog,
  McpCatalogCard,
  McpDeleteDialog,
  McpInstallDialog,
  McpServerCard,
} from "@/components/mcp";
import { errText } from "@/components/mcp/parse";
import { SectionShell } from "./section-shell";
import s from "./mcp.module.css";

type Editor =
  | { kind: "add" }
  | { kind: "install"; entry: McpCatalogEntry }
  | { kind: "delete"; name: string };

type Notice = { tone: "ok" | "warn" | "err"; text: string };

export function McpRoute() {
  const serversQuery = useMcpServersFull();
  const catalogQuery = useMcpCatalog();
  const setEnabled = useSetMcpEnabled();
  const testMut = useTestMcpServer();
  const installMut = useInstallCatalogEntry();

  const [editor, setEditor] = useState<Editor | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});
  const [testingName, setTestingName] = useState<string | null>(null);
  const [togglingName, setTogglingName] = useState<string | null>(null);
  const [installingName, setInstallingName] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  const servers = serversQuery.data ?? [];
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
    setReloading(true);
    try {
      const r = await reloadMcp();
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
      setNotice({
        tone: "warn",
        text: "配置已保存，但没能立即生效，重启内核或开始新对话后会生效。",
      });
    } finally {
      setReloading(false);
    }
  }, []);

  const handleToggle = (server: McpServer) => {
    const next = !server.enabled;
    setTogglingName(server.name);
    setEnabled.mutate(
      { name: server.name, enabled: next },
      {
        onSuccess: () => runReload(`已${next ? "启用" : "停用"} ${server.name}`),
        onError: (err) => setNotice({ tone: "err", text: errText(err) }),
        onSettled: () => setTogglingName(null),
      },
    );
  };

  const handleTest = (server: McpServer) => {
    setTestingName(server.name);
    testMut.mutate(server.name, {
      onSuccess: (res) => {
        setTestResults((prev) => ({ ...prev, [server.name]: res }));
        if (!res.ok) setNotice({ tone: "err", text: `${server.name}：${res.error ?? "连接失败"}` });
      },
      onError: (err) => {
        const error = errText(err);
        setTestResults((prev) => ({ ...prev, [server.name]: { ok: false, error, tools: [] } }));
        setNotice({ tone: "err", text: error });
      },
      onSettled: () => setTestingName(null),
    });
  };

  const handleInstallClick = (entry: McpCatalogEntry) => {
    if (entry.required_env.length > 0) {
      setEditor({ kind: "install", entry });
      return;
    }
    setInstallingName(entry.name);
    installMut.mutate(
      { name: entry.name, enable: true },
      {
        onSuccess: (res) =>
          res.background
            ? setNotice({ tone: "ok", text: `${entry.name} 正在后台安装…` })
            : runReload(`已安装 ${entry.name}`),
        onError: (err) => setNotice({ tone: "err", text: errText(err) }),
        onSettled: () => setInstallingName(null),
      },
    );
  };

  const catalog = catalogQuery.data?.entries ?? [];
  const diagnosticsByName: Record<string, string[]> = {};
  (catalogQuery.data?.diagnostics ?? []).forEach((d) => {
    (diagnosticsByName[d.name] ??= []).push(d.message);
  });

  return (
    <SectionShell
      title="MCP 服务"
      sub={sub}
      right={
        !isError ? (
          <span style={{ display: "inline-flex", gap: 8 }}>
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<RefreshCw size={16} />}
              loading={reloading}
              onClick={() => runReload("已重新载入 MCP")}
            >
              重新载入
            </Button>
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              leadingIcon={<Plus size={16} />}
              onClick={() => setEditor({ kind: "add" })}
            >
              添加服务
            </Button>
          </span>
        ) : undefined
      }
    >
      <p className={s.desc}>
        MCP（Model Context Protocol）服务可以给 Hermes 接入外部工具。在这里可以添加、启停和测试服务，或从官方目录一键安装。改动会立即生效，不用手动改配置或重启。
      </p>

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
        <Server size={16} />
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
        </div>
      ) : isLoading ? (
        <LoadingState variant="block" label="正在加载 MCP 服务…" />
      ) : servers.length === 0 ? (
        <div className={s.emptyState}>
          还没有 MCP 服务。点右上角的“添加服务”，或从下方目录一键安装。
        </div>
      ) : (
        <div className={s.list}>
          {servers.map((server) => (
            <McpServerCard
              key={server.name}
              server={server}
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

      {/* ── 服务目录 ── */}
      <div className={s.sectionHead}>
        <Package size={16} />
        <span className={s.sectionTitle}>服务目录</span>
        {catalogQuery.data && <span className={s.sectionCount}>{catalog.length}</span>}
      </div>
      <p className={s.sectionDesc}>官方审核过的 MCP 服务，可以一键安装。</p>

      {catalogQuery.isError ? (
        <div className={s.emptyState}>目录暂时无法加载。</div>
      ) : catalogQuery.isLoading ? (
        <LoadingState variant="block" label="正在加载 MCP 目录…" />
      ) : catalog.length === 0 ? (
        <div className={s.emptyState}>目录里暂时没有内容。</div>
      ) : (
        <div className={s.list}>
          {catalog.map((entry) => (
            <McpCatalogCard
              key={entry.name}
              entry={entry}
              diagnostics={diagnosticsByName[entry.name] ?? []}
              installing={installingName === entry.name}
              onInstall={() => handleInstallClick(entry)}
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
      {editor?.kind === "install" && (
        <McpInstallDialog
          entry={editor.entry}
          onClose={() => setEditor(null)}
          onInstalled={(background) =>
            background
              ? setNotice({ tone: "ok", text: `${editor.entry.name} 正在后台安装…` })
              : runReload(`已安装 ${editor.entry.name}`)
          }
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
