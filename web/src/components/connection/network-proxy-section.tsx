import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import type { NetworkProxyMode } from "@hermes/protocol";
import {
  ImConnectIcon,
  ImNetworkIcon,
  ImRefreshIcon,
  ImResetIcon,
  SysShieldOkIcon,
  SysWarnIcon,
} from "@hermes/icons";
import {
  Alert,
  Badge,
  Button,
  Input,
  LoadingIndicator,
  SegmentedControl,
  Textarea,
} from "@hermes/shared-ui";
import { useNetworkProxy } from "@/hooks/use-network-proxy";
import type { NetworkProxyConfig, NetworkProxyTarget } from "@/lib/tauri-bridge";
import {
  DEFAULT_MANUAL_PROXY,
  MANUAL_SCHEME_OPTIONS,
  PROXY_MODE_OPTIONS,
  buildNetworkProxyConfig,
  describeConflictSource,
  describeExcludedTransport,
  describeSystemSource,
  parseSmartProxyAddress,
  type ManualProxyDraft,
  type ManualProxyScheme,
} from "./network-proxy-model";
import { NetworkProxyProbeFeedback } from "./network-proxy-probe-feedback";
import { NetworkProxyRestartBanner } from "./network-proxy-restart-banner";
import { NetworkProxyStackMatrix } from "./network-proxy-stack-matrix";
import s from "./network-proxy-section.module.css";

type DraftTestTargetChoice = "both" | NetworkProxyTarget;

const TEST_TARGET_OPTIONS: ReadonlyArray<{ value: DraftTestTargetChoice; label: string }> = [
  { value: "both", label: "双目标" },
  { value: "duckduckgo", label: "DuckDuckGo" },
  { value: "xai", label: "xAI API" },
];

const MODE_BADGE_LABELS: Record<NetworkProxyMode, string> = {
  system: "跟随系统",
  manual: "手动配置",
  direct: "直连",
};

const AUTO_BYPASS_NETWORK_NOTE =
  "本机与常见内网地址（localhost、127.0.0.0/8、10/172.16/192.168、100.64.0.0/10、*.local）已自动直连，无需手动填写；容器宿主机与本地模型（Ollama、LM Studio 等）同样默认直连。";

function RouterHashObserver({ onTargetHash }: { onTargetHash: () => void }) {
  const location = useLocation();
  const onTargetHashRef = useRef(onTargetHash);
  onTargetHashRef.current = onTargetHash;
  useEffect(() => {
    if (location.hash === "#network-proxy") {
      onTargetHashRef.current();
    }
  }, [location.key, location.hash]);
  return null;
}

function configToDraft(config: NetworkProxyConfig): {
  mode: NetworkProxyMode;
  manual: ManualProxyDraft;
  bypassText: string;
} {
  return {
    mode: config.mode,
    manual: {
      scheme: config.manual.scheme,
      host: config.manual.host,
      port: String(config.manual.port),
    },
    bypassText: config.bypass.join("\n"),
  };
}

export function NetworkProxySection() {
  const inRouter = useInRouterContext();
  const sectionRef = useRef<HTMLElement | null>(null);
  const [highlighted, setHighlighted] = useState(false);

  const proxy = useNetworkProxy();
  const {
    desktopSupported,
    backendReady,
    connectionMode,
    desktopStatus,
    configSyncSeq,
    desktopLoading,
    desktopError,
    configCorrupt,
    coreState,
    hasCoreConflicts,
    restartRequired,
    restartDismissed,
    canRevertToRunning,
    desktopTestResults,
    testingDesktop,
    saving,
    restarting,
    resetting,
    coreProbeResults,
    probingCoreTarget,
    coreProbeError,
    actionMessage,
    actionError,
    refresh,
    testDraft,
    saveConfig,
    restartManagedGateway,
    revertToRunningGatewayConfig,
    dismissRestartPrompt,
    resetToSystem,
    applyEmergencyDirect,
    probeCore,
  } = proxy;

  const [mode, setMode] = useState<NetworkProxyMode>("system");
  const [manualDraft, setManualDraft] = useState<ManualProxyDraft>({
    scheme: DEFAULT_MANUAL_PROXY.scheme,
    host: DEFAULT_MANUAL_PROXY.host,
    port: String(DEFAULT_MANUAL_PROXY.port),
  });
  const [bypassText, setBypassText] = useState("");
  const [testTargetChoice, setTestTargetChoice] = useState<DraftTestTargetChoice>("both");
  const syncedKeyRef = useRef<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!desktopStatus) return;
    const syncKey = `${desktopStatus.savedVersion}:${configSyncSeq}`;
    if (syncedKeyRef.current === syncKey) return;
    syncedKeyRef.current = syncKey;
    const next = configToDraft(desktopStatus.config);
    setMode(next.mode);
    setManualDraft(next.manual);
    setBypassText(next.bypassText);
  }, [desktopStatus, configSyncSeq]);

  const highlightAndScroll = useCallback(() => {
    sectionRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    setHighlighted(true);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlighted(false);
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (inRouter || typeof window === "undefined") return;
    const checkHash = () => {
      if (window.location.hash === "#network-proxy" || window.location.hash.endsWith("#network-proxy")) {
        highlightAndScroll();
      }
    };
    checkHash();
    window.addEventListener("hashchange", checkHash);
    return () => window.removeEventListener("hashchange", checkHash);
  }, [inRouter, highlightAndScroll]);

  const built = useMemo(
    () =>
      buildNetworkProxyConfig({
        mode,
        manualDraft,
        bypassText,
        fallbackManual: desktopStatus?.config.manual ?? DEFAULT_MANUAL_PROXY,
        fallbackBypass: desktopStatus?.config.bypass ?? [],
      }),
    [bypassText, desktopStatus?.config.bypass, desktopStatus?.config.manual, manualDraft, mode],
  );

  const busy = saving || restarting || resetting || testingDesktop;
  const activeModeSummary =
    PROXY_MODE_OPTIONS.find((item) => item.value === mode)?.summary ?? "";

  const hasTestFailure = desktopTestResults.some(
    (item) =>
      item.status === "proxy_unreachable" ||
      item.status === "protocol_mismatch" ||
      item.status === "proxy_auth_required" ||
      item.status === "tls_error" ||
      item.status === "timeout",
  );
  const showEmergencyDirect = configCorrupt || hasTestFailure || !backendReady;

  const handleHostChange = (raw: string) => {
    if (raw.includes("://") || (!raw.includes("@") && raw.includes(":"))) {
      const parsed = parseSmartProxyAddress(raw);
      if (parsed.ok && (parsed.scheme || parsed.port)) {
        setManualDraft((prev) => ({
          scheme: parsed.scheme ?? prev.scheme,
          host: parsed.host,
          port: parsed.port ?? prev.port,
        }));
        return;
      }
    }
    setManualDraft((prev) => ({ ...prev, host: raw }));
  };

  const handleTestDraft = () => {
    if (!built.ok) return;
    const targets: NetworkProxyTarget[] =
      testTargetChoice === "both" ? ["duckduckgo", "xai"] : [testTargetChoice];
    void testDraft(built.config, targets);
  };

  const handleSave = () => {
    if (!built.ok) return;
    void saveConfig(built.config, { restartGateway: false });
  };

  const statusBadgeText = !desktopSupported
    ? "只读"
    : desktopLoading && !desktopStatus
      ? "读取中"
      : configCorrupt
        ? "配置待修复"
        : desktopStatus
          ? MODE_BADGE_LABELS[desktopStatus.config.mode]
          : "跟随系统";

  return (
    <section
      id="network-proxy"
      ref={sectionRef}
      className={s.section}
      data-testid="network-proxy-section"
      data-tour="connection-network-proxy"
      data-highlighted={highlighted ? "true" : undefined}
      aria-label="网络代理"
    >
      {inRouter ? <RouterHashObserver onTargetHash={highlightAndScroll} /> : null}

      <div className={s.card}>
        <div className={s.cardHeader}>
          <div className={s.cardHeading}>
            <div className={s.titleRow}>
              <ImNetworkIcon size={16} aria-hidden="true" />
              <h3 className={s.cardTitle}>网络代理</h3>
              <Badge tone={configCorrupt ? "danger" : "neutral"} size="sm">
                {statusBadgeText}
              </Badge>
            </div>
            <p className={s.cardSub}>
              统一管理桌面端与内置内核的网络代理，本机连接与本地模型始终直连。
            </p>
          </div>
          {desktopSupported ? (
            <div className={s.headerActions}>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                leadingIcon={<ImRefreshIcon size={12} aria-hidden="true" />}
                onClick={() => void refresh()}
              >
                刷新状态
              </Button>
            </div>
          ) : null}
        </div>

        {!desktopSupported ? (
          <Alert tone="info" size="sm" data-testid="proxy-web-degraded-note">
            <p>
              当前处于浏览器模式，全局网络代理只能在桌面端应用中修改。如已连接新版内核，可在下方查看各功能代理支持情况。
            </p>
          </Alert>
        ) : null}

        {desktopSupported && connectionMode === "remote" ? (
          <Alert tone="info" size="sm" data-testid="proxy-remote-scope-note">
            <p>
              当前连接远程服务器上的 Hermes。本页代理设置仅作用于本机桌面端对外请求，不会修改远程服务器上的内核网络配置。
            </p>
          </Alert>
        ) : null}

        {desktopSupported && connectionMode === "local" ? (
          <Alert tone="info" size="sm" data-testid="proxy-local-scope-note">
            <p>
              当前连接本机外部 Hermes。本页代理设置仅作用于桌面端对外请求，外部内核需在其自身启动环境中配置代理。
            </p>
          </Alert>
        ) : null}

        {desktopSupported ? (
          <>
            <NetworkProxyRestartBanner
              configCorrupt={configCorrupt}
              desktopError={desktopError}
              restartRequired={restartRequired}
              restartDismissed={restartDismissed}
              canRevertToRunning={canRevertToRunning}
              savedVersion={desktopStatus?.savedVersion}
              gatewayVersion={desktopStatus?.gatewayVersion}
              gatewayError={actionError ? null : desktopStatus?.gatewayError}
              busy={busy}
              restarting={restarting}
              resetting={resetting}
              onRestartNow={() => void restartManagedGateway()}
              onDismissRestart={dismissRestartPrompt}
              onRevertToRunning={() => void revertToRunningGatewayConfig()}
              onResetToSystem={() => void resetToSystem({ restartGateway: false })}
              onEmergencyDirect={() => void applyEmergencyDirect({ restartGateway: false })}
            />

            {desktopLoading && !desktopStatus && !configCorrupt ? (
              <div className={s.infoValue}>
                <LoadingIndicator size="xs" />
                <span className={s.mutedNote}>正在读取桌面端代理配置…</span>
              </div>
            ) : (
              <>
                <div className={s.modeBlock}>
                  <SegmentedControl<NetworkProxyMode>
                    size="md"
                    ariaLabel="网络代理模式"
                    value={mode}
                    onValueChange={setMode}
                    options={PROXY_MODE_OPTIONS.map((item) => ({
                      value: item.value,
                      label: item.label,
                      disabled: busy,
                    }))}
                  />
                  <p className={s.modeSummary}>{activeModeSummary}</p>
                </div>

                {mode === "system" && desktopStatus ? (
                  <div className={s.infoBox} data-testid="proxy-system-summary">
                    <div className={s.infoRow}>
                      <span className={s.infoLabel}>系统代理来源</span>
                      <span className={s.infoValue}>
                        <span>{describeSystemSource(desktopStatus.system.source)}</span>
                        <Badge
                          tone={desktopStatus.system.configured ? "success" : "neutral"}
                          size="sm"
                        >
                          {desktopStatus.system.configured ? "已检测到" : "未配置"}
                        </Badge>
                        {desktopStatus.system.scheme ? (
                          <Badge tone="neutral" variant="outline" size="sm">
                            {desktopStatus.system.scheme.toUpperCase()}
                          </Badge>
                        ) : null}
                      </span>
                    </div>
                    {desktopStatus.system.pacOrComplex ? (
                      <Alert tone="info" size="sm" data-testid="proxy-pac-notice">
                        <p>
                          检测到 PAC 或多协议系统代理，部分内核链路可能无法自动继承，可改用手动代理。
                        </p>
                      </Alert>
                    ) : null}
                  </div>
                ) : null}

                {mode === "manual" ? (
                  <>
                    <div className={s.field}>
                      <span className={s.fieldLabel}>代理协议</span>
                      <SegmentedControl<ManualProxyScheme>
                        size="sm"
                        className={s.segmentedInline}
                        ariaLabel="代理协议"
                        value={manualDraft.scheme}
                        onValueChange={(nextScheme) =>
                          setManualDraft((prev) => ({ ...prev, scheme: nextScheme }))
                        }
                        options={MANUAL_SCHEME_OPTIONS.map((item) => ({
                          value: item.value,
                          label: item.label,
                          disabled: busy,
                        }))}
                      />
                      <p className={s.fieldHint}>
                        暂不支持需要账号密码的代理；本地混合端口（如 Clash 7890 / 7897）通常选择 HTTP。
                      </p>
                    </div>

                    <div className={s.manualGrid}>
                      <label className={s.field}>
                        <span className={s.fieldLabel}>代理主机</span>
                        <Input
                          mono
                          aria-label="代理主机"
                          value={manualDraft.host}
                          placeholder="127.0.0.1 或粘贴 http://127.0.0.1:7890"
                          invalid={!built.ok && built.field === "host"}
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(e) => handleHostChange(e.target.value)}
                        />
                      </label>
                      <label className={s.field}>
                        <span className={s.fieldLabel}>代理端口</span>
                        <Input
                          mono
                          aria-label="代理端口"
                          inputMode="numeric"
                          value={manualDraft.port}
                          placeholder="7890"
                          invalid={!built.ok && built.field === "port"}
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(e) =>
                            setManualDraft((prev) => ({ ...prev, port: e.target.value }))
                          }
                        />
                      </label>
                    </div>

                    <div className={s.infoBox}>
                      <div className={s.loopbackRow}>
                        <Badge tone="success" variant="soft" size="sm">
                          <SysShieldOkIcon size={12} aria-hidden="true" />
                          本机回环与内网本地模型始终直连
                        </Badge>
                      </div>
                      <p className={s.fieldHint}>{AUTO_BYPASS_NETWORK_NOTE}</p>
                    </div>

                    <details className={s.bypassDetails} open={bypassText.trim().length > 0}>
                      <summary className={s.bypassSummary}>
                        <span>自定义绕过规则（可选）</span>
                        <span className={s.mutedNote}>逗号或换行分隔</span>
                      </summary>
                      <div className={s.bypassBody}>
                        <Textarea
                          mono
                          rows={3}
                          aria-label="自定义绕过规则"
                          placeholder={"例如 .corp.example\n203.0.113.10"}
                          value={bypassText}
                          invalid={!built.ok && built.field === "bypass"}
                          disabled={busy}
                          spellCheck={false}
                          onChange={(e) => setBypassText(e.target.value)}
                        />
                        <p className={s.fieldHint}>
                          支持域名、域名后缀（如 .corp.example 或 *.internal）与 IP 地址，最多 128 条；本机与常见内网地址（含 100.64.0.0/10、*.local）已自动直连，无需手动填写。
                        </p>
                      </div>
                    </details>
                  </>
                ) : null}

                {!built.ok ? (
                  <div
                    className={s.fieldError}
                    data-testid="proxy-validation-error"
                    role="status"
                    aria-live="polite"
                  >
                    <SysWarnIcon size={16} aria-hidden="true" />
                    <span>{built.message}</span>
                  </div>
                ) : null}

                {desktopStatus && desktopStatus.conflicts.length > 0 && mode !== "system" ? (
                  <Alert tone="warning" size="sm" title="检测到环境中的代理变量">
                    <p>
                      以下环境变量可能覆盖本页代理设置（仅展示名称与来源）：
                    </p>
                    <div className={s.conflictList}>
                      {desktopStatus.conflicts.map((item) => (
                        <span key={`${item.source}-${item.key}`} className={s.conflictKey}>
                          <span>{item.key}</span>
                          <span className={s.conflictSource}>
                            （{describeConflictSource(item.source)}）
                          </span>
                        </span>
                      ))}
                    </div>
                  </Alert>
                ) : null}

                <div className={s.toolbar}>
                  <div className={s.toolbarGroup}>
                    <SegmentedControl<DraftTestTargetChoice>
                      size="sm"
                      ariaLabel="测试目标"
                      value={testTargetChoice}
                      onValueChange={setTestTargetChoice}
                      options={TEST_TARGET_OPTIONS.map((item) => ({
                        value: item.value,
                        label: item.label,
                        disabled: busy,
                      }))}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={testingDesktop}
                      disabled={busy || !built.ok}
                      leadingIcon={<ImConnectIcon size={12} aria-hidden="true" />}
                      onClick={handleTestDraft}
                    >
                      测试代理连通性
                    </Button>
                  </div>

                  <div className={s.toolbarGroup}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={resetting}
                      disabled={busy}
                      leadingIcon={<ImResetIcon size={12} aria-hidden="true" />}
                      onClick={() => void resetToSystem({ restartGateway: false })}
                    >
                      恢复默认（跟随系统）
                    </Button>
                    {showEmergencyDirect && !configCorrupt ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={resetting}
                        disabled={busy}
                        onClick={() => void applyEmergencyDirect({ restartGateway: false })}
                      >
                        设为直连（应急恢复）
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="solid"
                      tone="accent"
                      size="sm"
                      loading={saving}
                      disabled={busy || !built.ok}
                      onClick={handleSave}
                    >
                      保存代理配置
                    </Button>
                  </div>
                </div>

                <NetworkProxyProbeFeedback
                  results={desktopTestResults}
                  sourceLabel="desktop"
                  testId="desktop-proxy-test-results"
                />

                {actionMessage ? (
                  <Alert tone="success" size="sm" data-testid="proxy-action-success">
                    <p>{actionMessage}</p>
                  </Alert>
                ) : null}

                {actionError ? (
                  <Alert tone="danger" size="sm" data-testid="proxy-action-error">
                    <p>{actionError}</p>
                  </Alert>
                ) : null}

                {desktopStatus && desktopStatus.excludedTransports.length > 0 ? (
                  <p className={s.mutedNote}>
                    适用范围说明：
                    {desktopStatus.excludedTransports.map(describeExcludedTransport).join("、")}
                    保持各自独立网络路径。
                  </p>
                ) : null}
              </>
            )}
          </>
        ) : null}
      </div>

      <NetworkProxyStackMatrix
        coreState={coreState}
        hasCoreConflicts={hasCoreConflicts}
        coreProbeResults={coreProbeResults}
        probingCoreTarget={probingCoreTarget}
        coreProbeError={coreProbeError}
        onRefresh={() => void refresh()}
        onProbeCore={(target) => void probeCore(target)}
      />
    </section>
  );
}
