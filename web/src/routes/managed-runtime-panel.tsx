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
  UiSlidersIcon,
} from "@hermes/icons";
import type { RuntimeControlResult, UpdateConfig, UpdateCredentialStatus } from "@hermes/protocol";
import { Alert, Button, LoadingIndicator, Select } from "@hermes/shared-ui";
import { gatewayRestartButtonLabel, gatewayRestartTitle } from "@/lib/gateway-restart";
import { resolveManagedRuntimePresentation } from "@/lib/managed-runtime-presentation";
import { runVerifiedConnectionSwitch } from "@/lib/connection-fence";
import { useConfirm } from "@/lib/use-confirm";
import { redactSummary } from "@/lib/debug-redact";
import { runtime } from "@/lib/runtime";
import {
  DEFAULT_RELEASE_MANIFEST_URL,
  DEFAULT_RUNTIME_BASE_URL,
  defaultUpdateConfig,
  getUpdateCredentialStatus,
  getUpdateConfig,
  hasUpdateConfigBridge,
  importUpdateInvitation,
  normalizeUpdateConfig,
  setUpdateConfig,
  validateUpdateConfig,
} from "@/lib/update-config";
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

export function ManagedRuntimePanel({ compact = false, advancedUpdates = false }: { compact?: boolean; advancedUpdates?: boolean }) {
  const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
  const queryClient = useContext(QueryClientContext);
  const [control, setControl] = useState<RuntimeControlResult | null>(null);
  const [busy, setBusy] = useState<RuntimeAction | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const { confirm } = useConfirm();
  const attached = runtime.isAttached();

  // --- Signed shell update (target bundled Core checked by compatibility matrix) ---
  const updates = useSoftwareUpdate();
  const hotUpdate = useHotUpdateBackend();
  const runtimeInfoQuery = useRuntimeInfo();
  const isLocalSource =
    runtimeInfoQuery.data?.current?.source === "local-source";
  const [updateSourceOpen, setUpdateSourceOpen] = useState(false);
  const [cfgDraft, setCfgDraft] = useState<UpdateConfig>(() => defaultUpdateConfig());
  const [cfgLoaded, setCfgLoaded] = useState(false);
  const [cfgSaving, setCfgSaving] = useState(false);
  const [cfgError, setCfgError] = useState<string | null>(null);
  const [invitationText, setInvitationText] = useState("");
  const [credentialStatus, setCredentialStatus] = useState<UpdateCredentialStatus | null>(null);
  const updateBridgeReady = Boolean(
    desktop?.appUpdateCheck && desktop?.appUpdateDownload && desktop?.appUpdateInstall,
  );
  // Track B UI hot update — a pure web-asset swap, independent of the kernel.
  const uiBridgeReady = Boolean(desktop?.uiCheckUpdate && desktop?.uiInstallUpdate && desktop?.uiRollback);
  const managed = runtime.isManaged();

  const loadUpdateConfig = useCallback(async () => {
    if (!hasUpdateConfigBridge()) return;
    try {
      const snapshot = await getUpdateConfig();
      setCfgDraft(normalizeUpdateConfig(snapshot.config));
      setCfgError(snapshot.configError ?? null);
      if (window.hermesDesktop?.getUpdateCredentialStatus) {
        setCredentialStatus(await getUpdateCredentialStatus());
      }
      setCfgLoaded(true);
    } catch (error) {
      setCfgError(formatOperationError(error, "读取更新配置"));
    }
  }, []);

  const handleCheckUpdate = () => updates.check("app");
  const handleInstallUpdate = () => updates.download();

  const handleImportInvitation = useCallback(async () => {
    setCfgSaving(true);
    setCfgError(null);
    try {
      const saved = await importUpdateInvitation(invitationText);
      setCfgDraft(normalizeUpdateConfig(saved.config));
      setInvitationText("");
      setCredentialStatus(await getUpdateCredentialStatus());
      await updates.check();
      setMessage({ tone: "ok", text: "邀请配置已导入，令牌已保存到系统凭据库" });
    } catch (error) {
      const msg = formatOperationError(error, "导入邀请配置");
      setCfgError(msg);
      setMessage({ tone: "error", text: msg });
    } finally {
      setCfgSaving(false);
    }
  }, [invitationText, updates.check]);

  const handleSaveUpdateConfig = useCallback(async (testConnection: boolean) => {
    setCfgSaving(true);
    setCfgError(null);
    try {
      const saved = await setUpdateConfig(cfgDraft);
      setCfgDraft(normalizeUpdateConfig(saved.config));
      setCfgError(saved.configError ?? null);
      setMessage({ tone: "ok", text: "更新源已保存" });
      const result = await updates.check();
      if (testConnection) {
        setMessage({
          tone: result.phase === "error" ? "error" : "ok",
          text: result.phase === "error" ? `连接失败：${result.error?.detail ?? "未知错误"}` : "更新源已保存，连接正常",
        });
      }
    } catch (error) {
      const msg = formatOperationError(error, "保存更新源");
      setCfgError(msg);
      setMessage({ tone: "error", text: msg });
    } finally {
      setCfgSaving(false);
    }
  }, [cfgDraft, updates.check]);

  const cfgValidationError = validateUpdateConfig(cfgDraft);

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

  const handleUiCheckUpdate = () => updates.check("ui");
  const handleUiInstallUpdate = () => updates.download();

  const handleUiRollback = useCallback(async () => {
    const ok = await confirm({
      title: "回退界面版本",
      body: "会退回到上一个界面版本（本机已保存，不需要联网）。确定继续吗？",
      confirmLabel: "回退",
      danger: true,
    });
    if (!ok) return;
    setMessage(null);
    try {
      const result = await updates.rollback("ui");
      if (result.phase === "error") {
        setMessage({
          tone: "error",
          text: result.error ? formatOperationError(result.error, "界面回退") : "界面回退失败",
        });
        return;
      }
      setMessage({ tone: "ok", text: "界面已回退，正在刷新…" });
    } catch (error) {
      setMessage({ tone: "error", text: formatOperationError(error, "界面回退") });
    }
  }, [updates.rollback, confirm]);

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
      {!advancedUpdates && <>
      <div className={s.header}>
        <div>
          <p className={s.eyebrow}>内置内核管理</p>
          <h3>安装、启停和卸载都由你决定</h3>
          <p>
            停止后，下次打开桌面端也保持停止状态。卸载只删除内核文件和缓存，模型配置、对话、档案和连接设置都会保留。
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
      </>}

      {advancedUpdates && (isLocalSource || updateBridgeReady) && (
        <div className={s.actions}>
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
          {updateBridgeReady && (
            <>
              <Button
                variant="outline"
                onClick={() => void handleCheckUpdate()}
                disabled={anyBusy || updates.busy}
              >
                {updates.busy ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} />}
                检查桌面应用更新
              </Button>
              <Button
                variant="solid"
                tone="accent"
                onClick={() => void handleInstallUpdate()}
                disabled={
                  anyBusy || updates.busy || !updates.state.targets.some((target) => target.kind === "app")
                }
              >
                {updates.busy ? <LoadingIndicator size="xs" /> : <DocDownloadIcon size={12} />}
                下载桌面应用更新
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setUpdateSourceOpen((v) => !v);
                  if (!cfgLoaded) void loadUpdateConfig();
                }}
                disabled={anyBusy}
              >
                <UiSlidersIcon size={12} />
                更新源设置
              </Button>
            </>
          )}
        </div>
      )}

      {advancedUpdates && uiBridgeReady && (
        <div className={s.actions}>
          <Button
            variant="outline"
            onClick={() => void handleUiCheckUpdate()}
            disabled={anyBusy || updates.busy}
          >
            {updates.busy ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} />}
            检查界面更新
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={() => void handleUiInstallUpdate()}
            disabled={anyBusy || updates.busy || !updates.state.targets.some((target) => target.kind === "ui")}
          >
            {updates.busy ? <LoadingIndicator size="xs" /> : <DocDownloadIcon size={12} />}
            下载界面更新
          </Button>
          <Button
            variant="ghost"
            onClick={() => void handleUiRollback()}
            disabled={anyBusy || updates.busy}
          >
            {updates.busy ? <LoadingIndicator size="xs" /> : <ImResetIcon size={12} />}
            回退界面
          </Button>
        </div>
      )}

      {advancedUpdates && updateSourceOpen && (
        <div className={s.updateSource}>
          <h3 className={s.updateSourceTitle}>更新渠道</h3>
          <p className={s.updateSourceHint}>nightly 构建仍使用原来的分发渠道，请选择对应的渠道和邀请配置。切换渠道不会自动降级。</p>
          <p className={s.updateSourceHint}>
            更新清单来自 Cloudflare，安装包优先从 Cloudflare 缓存下载，必要时改从 GitHub 下载。令牌只保存在系统凭据库，不会写进 update-config.json。
          </p>
          <label className={s.fieldLabel}>
            更新渠道（channel）
            <Select
              className={s.fieldInput}
              value={cfgDraft.channel}
              onChange={(e) => setCfgDraft((c) => ({ ...c, channel: e.target.value }))}
            >
              {[["stable", "正式版（stable）"], ["beta", "测试版（beta）"], ["canary", "预览版（canary）"], ["prototype", "内部测试（prototype）"]].map(([ch, label]) => (
                <option key={ch} value={ch}>{label}</option>
              ))}
            </Select>
          </label>
          <h3 className={s.updateSourceTitle}>更新源与连接</h3>
          <label className={s.fieldLabel}>
            shellUpdaterEndpoint（Tauri 动态检查端点）
            <input
              className={s.fieldInput}
              value={cfgDraft.shellUpdaterEndpoint}
              onChange={(e) => setCfgDraft((c) => ({ ...c, shellUpdaterEndpoint: e.target.value }))}
              placeholder="https://staging.example.workers.dev/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}"
            />
          </label>
          <label className={s.fieldLabel}>
            releaseManifestUrl（旧清单兼容保留）
            <input
              className={s.fieldInput}
              value={cfgDraft.releaseManifestUrl}
              onChange={(e) => setCfgDraft((c) => ({ ...c, releaseManifestUrl: e.target.value }))}
              placeholder={DEFAULT_RELEASE_MANIFEST_URL}
            />
          </label>
          <label className={s.fieldLabel}>
            runtimeBaseUrl（内核 runtime 基址）
            <input
              className={s.fieldInput}
              value={cfgDraft.runtimeBaseUrl}
              onChange={(e) => setCfgDraft((c) => ({ ...c, runtimeBaseUrl: e.target.value }))}
              placeholder={DEFAULT_RUNTIME_BASE_URL}
            />
          </label>
          <label className={s.fieldLabel}>
            runtimeManifestUrl（可选，完整覆盖）
            <input
              className={s.fieldInput}
              value={cfgDraft.runtimeManifestUrl}
              onChange={(e) => setCfgDraft((c) => ({ ...c, runtimeManifestUrl: e.target.value }))}
              placeholder="留空则根据 baseUrl 和渠道自动生成"
            />
          </label>
          <label className={s.fieldLabel}>
            timeoutSeconds
            <input
              className={s.fieldInput}
              type="number"
              min={1}
              max={300}
              value={cfgDraft.timeoutSeconds}
              onChange={(e) => setCfgDraft((c) => ({ ...c, timeoutSeconds: Number(e.target.value) }))}
            />
          </label>
          <h3 className={s.updateSourceTitle}>内测配置</h3>
          <label className={s.fieldLabel}>
            deviceId（非密钥）
            <input
              className={s.fieldInput}
              value={cfgDraft.deviceId}
              onChange={(e) => setCfgDraft((c) => ({ ...c, deviceId: e.target.value }))}
              placeholder="正式版首次检查时自动生成；内测版由邀请配置提供"
            />
          </label>
          <label className={s.fieldLabel}>
            一次性邀请配置（JSON）
            <textarea
              className={s.fieldInput}
              rows={5}
              value={invitationText}
              onChange={(e) => setInvitationText(e.target.value)}
              placeholder='{"schemaVersion":1,"endpoint":"https://.../v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}","channel":"canary","deviceId":"...","token":"..."}'
            />
          </label>
          <p className={s.updateSourceHint}>
            凭据状态：{credentialStatus?.configured ? "已配置（系统凭据库）" : "未配置或无法读取"}
          </p>
          {(cfgError || cfgValidationError) && (
            <Alert tone="error" size="sm">{cfgError ?? cfgValidationError}</Alert>
          )}
          <div className={s.actions}>
            <Button
              variant="outline"
              onClick={() => void handleImportInvitation()}
              disabled={anyBusy || cfgSaving || !invitationText.trim()}
            >
              导入邀请配置
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleSaveUpdateConfig(false)}
              disabled={anyBusy || cfgSaving || Boolean(cfgValidationError)}
            >
              {cfgSaving ? <LoadingIndicator size="xs" /> : null}
              保存
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleSaveUpdateConfig(true)}
              disabled={anyBusy || cfgSaving || Boolean(cfgValidationError) || updates.busy}
            >
              {updates.busy ? <LoadingIndicator size="xs" /> : null}
              保存并测试连接
            </Button>
          </div>
        </div>
      )}

      {message && <Alert tone={message.tone} size="sm">{message.text}</Alert>}
    </section>
  );
}
