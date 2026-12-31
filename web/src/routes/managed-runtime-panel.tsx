import { useCallback, useContext, useEffect, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { QueryClientContext } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import {
  ChatDeleteIcon,
  ChatPlayIcon,
  ChatStopIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  ImDriveIcon,
  ImRefreshIcon,
  ImResetIcon,
  SysOfflineIcon,
} from "@hermes/icons";
import type { RuntimeControlResult } from "@hermes/protocol";
import { Alert, Button, LoadingIndicator } from "@hermes/shared-ui";
import { gatewayRestartButtonLabel, gatewayRestartTitle } from "@/lib/gateway-restart";
import { resolveManagedRuntimePresentation } from "@/lib/managed-runtime-presentation";
import { runVerifiedConnectionSwitch } from "@/lib/connection-fence";
import { useConfirm } from "@/lib/use-confirm";
import { redactSummary } from "@/lib/debug-redact";
import { runtime } from "@/lib/runtime";
import { useHotUpdateBackend } from "@/hooks/use-hot-update-backend";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import s from "./managed-runtime-panel.module.css";

type RuntimeAction =
  | "refresh"
  | "install"
  | "start"
  | "stop"
  | "uninstall"
  | "reinstall"
  | "rollback"
  | "switch";

function StandaloneGatewayRestartButton({ disabled }: { disabled: boolean }) {
  const gatewayRestart = useGatewayRestartAction();
  return (
    <Button
      variant="outline"
      onClick={() => void gatewayRestart.restart()}
      disabled={disabled || gatewayRestart.locked}
      title={gatewayRestartTitle(gatewayRestart.phase, gatewayRestart.message)}
      aria-busy={gatewayRestart.busy}
    >
      {gatewayRestart.busy ? <LoadingIndicator size="xs" /> : <ImResetIcon size={12} />}
      {gatewayRestart.phase === "idle" ? "重启网关" : gatewayRestartButtonLabel(gatewayRestart.phase)}
    </Button>
  );
}

export function ManagedRuntimePanel({ compact = false }: { compact?: boolean }) {
  const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
  const queryClient = useContext(QueryClientContext);
  const [control, setControl] = useState<RuntimeControlResult | null>(null);
  const [busy, setBusy] = useState<RuntimeAction | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const { confirm } = useConfirm();
  const attached = runtime.isAttached();

  const updates = useSoftwareUpdate();
  const hotUpdate = useHotUpdateBackend();
  const runtimeInfoQuery = useRuntimeInfo();
  const isLocalSource =
    runtimeInfoQuery.data?.current?.source === "local-source";
  const managed = runtime.isManaged();

  const handleHotUpdateBackend = useCallback(async () => {
    const ok = await confirm({
      title: "热更新内核（本地源码）",
      body: "会从本地 Core 源码仓库拉取最新代码，重新装进开发内核，然后自动重启内核。确定继续吗？",
      confirmLabel: "热更新",
      danger: false,
    });
    if (!ok) return;
    setMessage(null);
    try {
      const result = await hotUpdate.mutateAsync({});
      if (!result.ok) {
        setMessage({ tone: "error", text: result.error ?? "热更新失败" });
        return;
      }
      setMessage({
        tone: "ok",
        text: `内核已热更新${result.commit ? `（${result.commit.slice(0, 12)}）` : ""}，内核已重启`,
      });
    } catch (error) {
      setMessage({ tone: "error", text: formatOperationError(error, "热更新内核") });
    }
  }, [hotUpdate, confirm]);

  const adopt = useCallback((result: RuntimeControlResult) => {
    setControl(result);
    runtime.applyRuntimeControlResult(result);
    if (!result.ok) {
      setMessage({ tone: "error", text: result.error ?? "内核操作失败" });
    }
    return result;
  }, []);

  const refresh = useCallback(async () => {
    if (!desktop?.getDesktopControlState) return;
    setBusy("refresh");
    try {
      adopt(await desktop.getDesktopControlState());
    } catch (error) {
      setMessage({ tone: "error", text: formatOperationError(error, "刷新内核状态", "connection") });
    } finally {
      setBusy(null);
    }
  }, [adopt, desktop]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (
    action: RuntimeAction,
    execute: (() => Promise<RuntimeControlResult>) | undefined,
    success: string,
  ) => {
    if (!execute) return;
    setBusy(action);
    setMessage(null);
    try {
      const result = adopt(await execute());
      if (!result.ok) return;
      setMessage({ tone: "ok", text: success });
      if ((action === "start" || action === "reinstall") && result.backendReady) {
        window.setTimeout(() => window.location.reload(), 350);
      }
      if ((action === "stop" || action === "uninstall") && runtime.isManaged()) {
        window.setTimeout(() => window.location.reload(), 350);
      }
    } catch (error) {
      setMessage({ tone: "error", text: formatOperationError(error, "操作内置内核", "connection") });
    } finally {
      setBusy(null);
    }
  };

  const switchToManaged = async () => {
    if (!desktop?.applyConnectionConfig) return;
    setBusy("switch");
    setMessage(null);
    try {
      const outcome = await runVerifiedConnectionSwitch({
        targetMode: "managed",
        apply: () => desktop.applyConnectionConfig!({ mode: "managed" }),
        getConnectionConfig: desktop.getConnectionConfig?.bind(desktop),
      });
      if (outcome.outcome === "switched") {
        setMessage({ tone: "ok", text: "内置内核已启动，正在切换…" });
        window.setTimeout(() => window.location.reload(), 350);
      } else if (outcome.outcome === "ambiguous_reload") {
        const detail = outcome.error
          ? formatOperationError(outcome.error, "切换内置内核", "connection")
          : outcome.result?.error;
        setMessage({ tone: "error", text: detail ? `${detail}（底层连接可能已切换，正在重新加载…）` : "底层连接状态已变更，正在重新加载界面…" });
        window.setTimeout(() => window.location.reload(), 350);
      } else {
        const detail = outcome.error
          ? formatOperationError(outcome.error, "切换内置内核", "connection")
          : outcome.result?.error ?? "切换内置内核失败";
        setMessage({ tone: "error", text: detail });
      }
    } finally {
      setBusy(null);
    }
  };

  const lifecycle = control?.lifecycleState ?? window.__HERMES_RUNTIME__?.managedRuntimeLifecycleState ?? "stopped";
  const installed = control?.installed ?? lifecycle !== "uninstalled";
  const running = control?.running ?? lifecycle === "running";
  const desiredState = control?.desiredState ?? window.__HERMES_RUNTIME__?.managedRuntimeDesiredState ?? "stopped";
  const presentation = resolveManagedRuntimePresentation({
    installed,
    running,
    attached,
    lifecycleState: lifecycle,
    desiredState,
    bundledAvailable: Boolean(runtimeInfoQuery.data?.packaged),
  });
  const anyBusy = busy !== null || updates.busy;
  const standaloneOfflineKernel =
    typeof window !== "undefined" && window.__HERMES_RUNTIME__?.backendReady === false;

  const info = runtimeInfoQuery.data;
  const root = info?.runtimeRoot;
  const previousVersion = info?.current?.previousRuntimeVersion;
  // No process record exists after a deliberate stop. The managed desktop
  // keeps its data beside versions/ in runtimeRoot, including portable builds.
  const defaultHome = root
    ? `${root.replace(/[\\/]+$/, "")}${root.includes("\\") ? "\\" : "/"}hermes-home`
    : undefined;
  const dataHome = (managed && info?.process?.hermesHome) || defaultHome;
  const canOpenFolder = Boolean(desktop?.openWorkspacePath) && !(attached && runtime.isRemote());

  async function openFolder(path: string | undefined) {
    if (!path || !canOpenFolder || !desktop?.openWorkspacePath) return;
    setMessage(null);
    try {
      const result = await desktop.openWorkspacePath({ path });
      if (!result.ok) setMessage({ tone: "error", text: redactSummary(result.body || "打开目录失败") });
    } catch (error) {
      setMessage({ tone: "error", text: redactSummary(formatOperationError(error, "打开目录")) });
    }
  }

  async function restoreRuntime() {
    if (!managed || !previousVersion || anyBusy) return;
    if (!await confirm({
      title: "恢复上一版内核",
      body: `将恢复到 ${previousVersion}，配置和对话会保留。已停止的内核会保持停止。`,
      confirmLabel: "恢复上一版",
    })) return;

    setBusy("rollback");
    setMessage(null);
    try {
      const result = await updates.rollback("runtime");
      if (result.error || result.phase !== "completed") {
        setMessage({
          tone: "error",
          text: redactSummary(result.error ? formatOperationError(result.error, "恢复上一版内核") : "内核恢复未完成"),
        });
        return;
      }
      setMessage({ tone: "ok", text: `已恢复到内核 ${previousVersion}。` });
    } catch (error) {
      setMessage({ tone: "error", text: redactSummary(formatOperationError(error, "恢复上一版内核")) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={s.panel} data-compact={compact ? "true" : undefined}>
      <div className={s.header}>
        <div>
          <p className={s.eyebrow}>内置内核管理</p>
          <h3>安装、启停和卸载都由你决定</h3>
          <p>
            内置内核随桌面应用安装包强绑定交付。停止后，下次打开桌面端也保持停止状态；卸载只删除内核文件和缓存，模型配置、对话、档案和连接设置都会保留。
          </p>
        </div>
        <span
          className={s.status}
          data-running={running ? "true" : undefined}
          data-lifecycle={presentation.lifecycleState}
        >
          {presentation.statusLabel}
        </span>
      </div>

      {presentation.unavailable && (
        <div className={s.uninstalledState} role="status">
          <span className={s.uninstalledIcon} aria-hidden="true">
            <SysOfflineIcon size={24} />
          </span>
          <div>
            <strong>{presentation.explicitlyUninstalled ? "内置内核已卸载" : "内置内核尚未安装"}</strong>
            <span>
              {presentation.explicitlyUninstalled
                ? "内核文件已删除，模型配置、对话、档案和连接设置都还在。"
                : "安装后才能启动或切换到内置内核。"}
            </span>
          </div>
        </div>
      )}

      {attached && !presentation.unavailable && (
        <Alert tone="info" size="sm">
          当前正在使用外部 Hermes。安装或重装只会准备好内核文件，不会启动它；要用时再点“启动并切换到内置内核”。
        </Alert>
      )}

      <div className={s.actions}>
        {presentation.showInstall && (
          <Button
            variant="solid"
            tone="accent"
            onClick={() => void run("install", desktop?.installManagedRuntime?.bind(desktop), "内置内核已就绪，暂未启动。")}
            disabled={anyBusy}
          >
            {busy === "install" ? (
              <LoadingIndicator size="xs" />
            ) : presentation.useBundledIcon ? (
              <ImDriveIcon size={12} />
            ) : (
              <DocDownloadIcon size={12} />
            )}
            {presentation.installLabel}
          </Button>
        )}
        {presentation.showStart && (
          <Button
            variant="solid"
            tone="accent"
            onClick={() => void run("start", desktop?.startManagedRuntime?.bind(desktop), "内置内核已启动。")}
            disabled={anyBusy}
          >
            {busy === "start" ? <LoadingIndicator size="xs" /> : <ChatPlayIcon size={12} />}
            启动内核
          </Button>
        )}
        {presentation.showStop && (
          <Button
            variant="outline"
            onClick={() => void run("stop", desktop?.stopManagedRuntime?.bind(desktop), "内置内核已停止。")}
            disabled={anyBusy}
          >
            {busy === "stop" ? <LoadingIndicator size="xs" /> : <ChatStopIcon size={12} />}
            停止内核
          </Button>
        )}
        {standaloneOfflineKernel && presentation.showStop && queryClient && (
          <StandaloneGatewayRestartButton disabled={anyBusy} />
        )}
        {presentation.showSwitch && (
          <Button variant="solid" tone="accent" onClick={() => void switchToManaged()} disabled={anyBusy}>
            {busy === "switch" ? <LoadingIndicator size="xs" /> : <ChatPlayIcon size={12} />}
            启动并切换到内置内核
          </Button>
        )}
        {presentation.showReinstall && (
          <Button
            variant="outline"
            onClick={() => void run("reinstall", desktop?.reinstallManagedRuntime?.bind(desktop), attached ? "内核文件已重装，未启动。" : "内置内核已重装。")}
            disabled={anyBusy}
          >
            {busy === "reinstall" ? <LoadingIndicator size="xs" /> : <ImResetIcon size={12} />}
            重装内核
          </Button>
        )}
        {managed && isLocalSource && desktop?.hotUpdateBackend && (
          <Button
            variant="outline"
            onClick={() => void handleHotUpdateBackend()}
            disabled={anyBusy || hotUpdate.isPending}
          >
            {hotUpdate.isPending ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} />}
            热更新内核（开发用）
          </Button>
        )}
        {presentation.showUninstall && (
          <Button
            variant="outline"
            tone="danger"
            onClick={() => {
              void (async () => {
                const ok = await confirm({
                  title: "卸载内置内核",
                  body: "确定卸载内置内核吗？模型配置、对话、档案和连接设置都会保留。",
                  confirmLabel: "卸载",
                  danger: true,
                });
                if (!ok) return;
                void run("uninstall", desktop?.uninstallManagedRuntime?.bind(desktop), "内置内核已卸载，你的数据都还在。");
              })();
            }}
            disabled={anyBusy}
          >
            {busy === "uninstall" ? <LoadingIndicator size="xs" /> : <ChatDeleteIcon size={12} />}
            卸载内核
          </Button>
        )}
        <Button variant="ghost" onClick={() => {
          void refresh();
          if (standaloneOfflineKernel && desktop?.getRuntimeInfo) void runtimeInfoQuery.refetch();
        }} disabled={anyBusy}>
          {busy === "refresh" ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} />}
          刷新
        </Button>
      </div>

      {standaloneOfflineKernel && (
        <>
          {info?.lastError && <Alert tone="error" size="sm">{redactSummary(info.lastError)}</Alert>}
          <div className={s.actions}>
            <Button variant="outline" disabled={!canOpenFolder || !dataHome} onClick={() => void openFolder(dataHome)}>
              <DocFolderOpenIcon size={12} />打开数据目录
            </Button>
            <Button variant="outline" disabled={!canOpenFolder || !root} onClick={() => void openFolder(root)}>
              <DocFolderOpenIcon size={12} />打开内核目录
            </Button>
            {previousVersion && (
              <Button variant="outline" disabled={anyBusy || !managed} onClick={() => void restoreRuntime()}>
                {busy === "rollback" ? <LoadingIndicator size="xs" /> : <ImResetIcon size={12} />}
                恢复上一版内核
              </Button>
            )}
          </div>
        </>
      )}

      <Link to="/updates" className={s.updatePageLink}>软件更新 →</Link>

      {message && <Alert tone={message.tone} size="sm">{message.text}</Alert>}
    </section>
  );
}
