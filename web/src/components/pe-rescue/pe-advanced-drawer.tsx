import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChatCopyIcon, CtrlChevronDownIcon, ImRefreshIcon } from "@hermes/icons";
import type { OfflineLogTailResult, RuntimeInfo } from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import { enterDemoMode } from "@/demo/flag";
import { canGiveFeedback } from "@/lib/feedback";
import { formatOperationError } from "@/lib/error-normalizer";
import {
  clearQuarantinedRuntimeVersion,
  copyTextToClipboard,
  readOfflineLogTail,
  switchProxyToDirectOffline,
} from "@/lib/pe-rescue-bridge";
import { runtime } from "@/lib/runtime";
import type { NetworkProxyStatus } from "@/lib/tauri-bridge";
import { trackDemoModeEntryClick } from "@/lib/telemetry-hooks";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { openFeedback } from "@/stores/feedback";
import s from "./pe-rescue.module.css";

interface PeAdvancedDrawerProps {
  runtimeInfo: RuntimeInfo | null;
  proxyStatus: NetworkProxyStatus | null;
  onRefreshState: () => Promise<void>;
}

type LogSourceOption = "auto" | "gateway" | "errors" | "desktop";

const LOG_SOURCES: ReadonlyArray<{ id: LogSourceOption; label: string }> = [
  { id: "auto", label: "自动" },
  { id: "gateway", label: "网关" },
  { id: "errors", label: "错误" },
  { id: "desktop", label: "桌面" },
];

function proxyModeLabel(status: NetworkProxyStatus | null): string {
  if (!status) return "跟随系统代理";
  if (status.config.mode === "direct") return "直连";
  if (status.config.mode === "manual") return "手动代理";
  return "跟随系统代理";
}

function resolveDataDir(info: RuntimeInfo | null): string | null {
  const fromProcess = info?.process?.hermesHome?.trim();
  if (fromProcess) return fromProcess;
  const root = info?.runtimeRoot?.trim();
  if (!root) return null;
  const sep = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${sep}hermes-home`;
}

export function PeAdvancedDrawer({
  runtimeInfo,
  proxyStatus,
  onRefreshState,
}: PeAdvancedDrawerProps) {
  const navigate = useNavigate();
  const confirmApi = useOptionalConfirm();
  const [open, setOpen] = useState(false);
  const [logSource, setLogSource] = useState<LogSourceOption>("auto");
  const [logTail, setLogTail] = useState<OfflineLogTailResult | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [busyTool, setBusyTool] = useState<string | null>(null);
  const [toolNotice, setToolNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [quietNotice, setQuietNotice] = useState("");

  const loadLogTail = useCallback(async (source: LogSourceOption) => {
    setLogLoading(true);
    try {
      const result = await readOfflineLogTail({
        source,
        maxLines: 60,
        redactPaths: true,
      });
      setLogTail(result);
    } catch (error) {
      setLogTail(null);
      setToolNotice({ tone: "warn", text: formatOperationError(error, "读取离线日志") });
    } finally {
      setLogLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadLogTail(logSource);
  }, [open, logSource, loadLogTail]);

  async function askConfirm(title: string, body: string, confirmLabel: string): Promise<boolean> {
    if (!confirmApi) return true;
    return confirmApi.confirm({ title, body, confirmLabel, danger: true });
  }

  async function handleExportDiagnostics() {
    const exporter = window.hermesDesktop?.exportDebugBundle;
    if (!exporter) {
      setQuietNotice("导出诊断文件仅在桌面端可用。");
      return;
    }
    setBusyTool("export");
    setQuietNotice("");
    try {
      const result = await exporter();
      setQuietNotice(`已导出脱敏诊断文件（共 ${result.includedFiles} 个文件），已打开所在文件夹。`);
    } catch (error) {
      setQuietNotice(formatOperationError(error, "导出诊断文件"));
    } finally {
      setBusyTool(null);
    }
  }

  async function handleCopyLog() {
    if (!logTail?.content) return;
    const ok = await copyTextToClipboard(logTail.content);
    setToolNotice(
      ok
        ? { tone: "ok", text: "已复制最近脱敏日志。" }
        : { tone: "warn", text: "未能写入剪贴板，请选中日志内容手动复制。" },
    );
  }

  async function handleOpenDataFolder() {
    const target = resolveDataDir(runtimeInfo);
    const opener = window.hermesDesktop?.openWorkspacePath;
    if (!target || !opener) {
      setToolNotice({ tone: "warn", text: "暂未定位到数据目录位置。" });
      return;
    }
    setBusyTool("folder");
    try {
      const res = await opener({ path: target });
      setToolNotice(
        res.ok
          ? { tone: "ok", text: "已打开数据与日志文件夹。" }
          : { tone: "warn", text: "无法打开数据文件夹，请检查目录权限。" },
      );
    } catch (error) {
      setToolNotice({ tone: "warn", text: formatOperationError(error, "打开数据文件夹") });
    } finally {
      setBusyTool(null);
    }
  }

  async function handleRollback() {
    const targetLabel =
      runtimeInfo?.lastGood?.runtimeVersion ??
      runtimeInfo?.current?.previousRuntimeVersion;
    const confirmed = await askConfirm(
      "回退到上一稳定版本",
      `将退回到 ${targetLabel ?? "上一稳定版本"}，聊天记录、记忆与设置不受影响。确定继续吗？`,
      "确认回退",
    );
    if (!confirmed) return;
    setBusyTool("rollback");
    setToolNotice(null);
    try {
      if (window.hermesDesktop?.rollbackRuntime) {
        const res = await window.hermesDesktop.rollbackRuntime();
        if (!res.ok) {
          setToolNotice({ tone: "warn", text: "回退未能完成，请重试或尝试重新安装运行组件。" });
          return;
        }
      } else if (window.hermesDesktop?.softwareUpdateRollback) {
        const state = await window.hermesDesktop.softwareUpdateRollback("runtime");
        if (state.phase === "error") {
          setToolNotice({ tone: "warn", text: "回退未能完成，请重试或尝试重新安装运行组件。" });
          return;
        }
      }
      await onRefreshState();
      setToolNotice({ tone: "ok", text: "已回退到上一稳定版本，可以点上方「直接重试」重新打开。" });
    } catch (error) {
      setToolNotice({ tone: "warn", text: formatOperationError(error, "回退版本") });
    } finally {
      setBusyTool(null);
    }
  }

  async function handleClearQuarantine(version: string) {
    setBusyTool(`quarantine:${version}`);
    setToolNotice(null);
    try {
      await clearQuarantinedRuntimeVersion(version);
      await onRefreshState();
      setToolNotice({ tone: "ok", text: `已解除版本 ${version} 的故障隔离标记，可重新尝试启动。` });
    } catch (error) {
      setToolNotice({ tone: "warn", text: formatOperationError(error, "解除版本隔离") });
    } finally {
      setBusyTool(null);
    }
  }

  async function handleSwitchDirectAndRestart() {
    setBusyTool("direct");
    setToolNotice(null);
    try {
      await switchProxyToDirectOffline(proxyStatus);
      const start = window.hermesDesktop?.startManagedRuntime;
      if (start) {
        const res = await start();
        runtime.applyRuntimeControlResult(res);
        setToolNotice(
          res.ok && res.backendReady
            ? { tone: "ok", text: "已切回直连并成功启动，正在打开工作台…" }
            : { tone: "warn", text: "已切回直连网络，但内核暂时还没启动成功。" },
        );
      } else {
        setToolNotice({ tone: "ok", text: "已切回直连网络。" });
      }
      await onRefreshState();
    } catch (error) {
      setToolNotice({ tone: "warn", text: formatOperationError(error, "切回直连并重启") });
    } finally {
      setBusyTool(null);
    }
  }

  async function handleReinstall() {
    const confirmed = await askConfirm(
      "重新安装运行组件",
      "会重新部署当前版本的内置内核文件，不会影响你的聊天记录、记忆和设置。确定继续吗？",
      "重新安装",
    );
    if (!confirmed) return;
    const reinstall = window.hermesDesktop?.reinstallManagedRuntime;
    if (!reinstall) return;
    setBusyTool("reinstall");
    setToolNotice(null);
    try {
      const res = await reinstall();
      runtime.applyRuntimeControlResult(res);
      await onRefreshState();
      setToolNotice(
        res.ok && res.backendReady
          ? { tone: "ok", text: "运行组件已重新安装并启动成功。" }
          : { tone: "warn", text: "重新安装未能自动恢复，请查看日志或使用 AI 排查说明。" },
      );
    } catch (error) {
      setToolNotice({ tone: "warn", text: formatOperationError(error, "重新安装运行组件") });
    } finally {
      setBusyTool(null);
    }
  }

  const canRollback = Boolean(
    runtimeInfo?.lastGood || runtimeInfo?.current?.previousRuntimeVersion,
  );
  const badVersions = runtimeInfo?.badVersions ?? [];
  const currentVersion = runtimeInfo?.current?.runtimeVersion ?? "未安装";
  const lastGoodVersion =
    runtimeInfo?.lastGood?.runtimeVersion ?? runtimeInfo?.current?.previousRuntimeVersion;
  const exitCodeDisplay =
    runtimeInfo?.lastExitCode !== undefined ? String(runtimeInfo.lastExitCode) : "未捕获";

  return (
    <>
      <div className={s.quietBar}>
        <div className={s.quietLinks}>
          <Button
            variant="ghost"
            size="sm"
            loading={busyTool === "export"}
            onClick={() => void handleExportDiagnostics()}
          >
            导出诊断文件
          </Button>
          {canGiveFeedback() && (
            <>
              <span className={s.quietSep} aria-hidden="true">·</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  openFeedback({
                    category: "startup_failure",
                    description: "应用启动时无法连接内置内核。",
                  })
                }
              >
                一键反馈
              </Button>
            </>
          )}
          <span className={s.quietSep} aria-hidden="true">·</span>
          <Button
            variant="ghost"
            size="sm"
            data-testid="offline-enter-demo-btn"
            onClick={() => {
              trackDemoModeEntryClick();
              void enterDemoMode({
                returnPath: "/",
                enteredFromGuide: false,
                hadConfiguredModel: false,
              });
            }}
          >
            体验演示模式
          </Button>
        </div>

        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          trailingIcon={
            <CtrlChevronDownIcon
              size={12}
              className={`${s.chevron} ${open ? s.chevronOpen : ""}`}
              aria-hidden="true"
            />
          }
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? "收起技术详情与高级工具" : "查看技术详情与高级工具"}
        </Button>
      </div>

      {quietNotice && (
        <div role="status" className={s.notice}>
          {quietNotice}
        </div>
      )}

      {open && (
        <section className={s.advancedPanel} aria-label="技术详情与高级工具">
          <div className={s.advHead}>
            <strong className={s.advHeadTitle}>技术详情与高级工具</strong>
            <div className={s.advHeadControls}>
              {LOG_SOURCES.map((src) => (
                <Button
                  key={src.id}
                  variant={logSource === src.id ? "soft" : "ghost"}
                  size="xs"
                  active={logSource === src.id}
                  onClick={() => setLogSource(src.id)}
                >
                  {src.label}
                </Button>
              ))}
              <Button
                variant="outline"
                size="xs"
                loading={logLoading}
                leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
                onClick={() => void loadLogTail(logSource)}
              >
                刷新
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={!logTail?.content}
                leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
                onClick={() => void handleCopyLog()}
              >
                复制日志
              </Button>
            </div>
          </div>

          <div className={s.advMetaRow}>
            <span>
              组件版本：{currentVersion}
              {lastGoodVersion ? `（上一稳定版本 ${lastGoodVersion} 可回退）` : ""}
            </span>
            <span>当前代理：{proxyModeLabel(proxyStatus)}</span>
            <span>退出码：{exitCodeDisplay}</span>
          </div>

          {badVersions.map((entry) => (
            <div key={entry.runtimeVersion} className={s.quarantineRow}>
              <span>
                版本 {entry.runtimeVersion} 已被标记为故障隔离
                {runtimeInfo?.supervisorPaused ? "，自动重启已暂停" : ""}
              </span>
              <Button
                variant="outline"
                size="xs"
                loading={busyTool === `quarantine:${entry.runtimeVersion}`}
                disabled={busyTool !== null}
                onClick={() => void handleClearQuarantine(entry.runtimeVersion)}
              >
                解除版本隔离
              </Button>
            </div>
          ))}

          {toolNotice && (
            <div
              role="status"
              className={`${s.notice} ${toolNotice.tone === "ok" ? s.noticeOk : s.noticeWarn}`}
            >
              {toolNotice.text}
            </div>
          )}

          <div>
            <div className={s.advLogMeta}>
              <span>
                {logTail?.ok
                  ? `日志文件：${logTail.fileName}（已脱敏，共 ${logTail.lineCount} 行）`
                  : "离线日志尾部"}
              </span>
            </div>
            <pre className={s.advLog}>
              {logLoading
                ? "正在读取离线日志…"
                : logTail?.ok && logTail.content
                  ? logTail.content
                  : "暂未找到可读取的离线日志文件。"}
            </pre>
          </div>

          <div className={s.advActions}>
            <Button
              variant="outline"
              size="sm"
              loading={busyTool === "folder"}
              disabled={busyTool !== null}
              onClick={() => void handleOpenDataFolder()}
            >
              打开数据文件夹
            </Button>
            {canRollback && (
              <Button
                variant="outline"
                size="sm"
                loading={busyTool === "rollback"}
                disabled={busyTool !== null}
                onClick={() => void handleRollback()}
              >
                回退到上一稳定版本
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              loading={busyTool === "direct"}
              disabled={busyTool !== null}
              onClick={() => void handleSwitchDirectAndRestart()}
            >
              切回直连并重启
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busyTool !== null}
              onClick={() => navigate("/connection")}
            >
              切换连接方式
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={busyTool === "reinstall"}
              disabled={busyTool !== null}
              onClick={() => void handleReinstall()}
            >
              重新安装运行组件
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
