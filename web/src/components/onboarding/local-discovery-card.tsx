import { useState } from "react";
import {
  AiTerminalIcon,
  ChatCopyIcon,
  ImDriveIcon,
  ImRefreshIcon,
  SysKeyIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type {
  DiscoveredEnvKey,
  DiscoveredGatewayStatus,
  DiscoveredLocalGateway,
} from "@hermes/protocol";
import { Alert, Button } from "@hermes/shared-ui";
import { CopyButton } from "@/components/ui/copy-button";
import { useConfig, useSaveConfig } from "@/hooks/use-config";
import { useEnvVars, useSetEnv } from "@/hooks/use-env";
import { useGateway } from "@/hooks/use-gateway";
import { useLocalGatewaysDiscovery } from "@/hooks/use-local-gateways";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import { rememberLastUsedModel } from "@/lib/last-used-model";
import { classifyOperationError, formatOperationError } from "@/lib/error-normalizer";
import {
  buildEnvKeyConfigUpdate,
  buildLocalGatewayConfigUpdate,
  resolveEnvKeyTargetPreset,
} from "@/lib/local-gateway-apply";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { writeProviderEnv } from "@/lib/provider-settings-write";
import s from "./local-discovery-card.module.css";

export interface LocalDiscoveryConnectedSummary {
  providerId: string;
  providerName: string;
  model: string;
  routeCount: number;
}

export interface LocalDiscoveryCardProps {
  backendReady: boolean;
  variant: "onboarding" | "settings";
  onConnected?: (summary: LocalDiscoveryConnectedSummary) => void;
  onPrefillCustomEndpoint?: (endpoint: { baseUrl: string; label: string }) => void;
}

const STATUS_LABELS: Record<DiscoveredGatewayStatus, string> = {
  ready: "已就绪",
  context_too_small: "上下文不足",
  stopped: "未启动",
};

const API_MODE_SHORT_LABELS: Record<string, string> = {
  anthropic_messages: "Anthropic",
  codex_responses: "Responses",
  chat_completions: "OpenAI",
};

export function LocalDiscoveryCard(props: LocalDiscoveryCardProps) {
  const discovery = useLocalGatewaysDiscovery(true);
  if (!discovery.hasBridge) return null;
  return <LocalDiscoveryContent {...props} discovery={discovery} />;
}

function LocalDiscoveryContent({
  discovery: { data, isFetching, refetch },
  backendReady,
  variant,
  onConnected,
  onPrefillCustomEndpoint,
}: LocalDiscoveryCardProps & { discovery: ReturnType<typeof useLocalGatewaysDiscovery> }) {
  const { catalog } = useProviderCatalog();
  const { data: config } = useConfig(backendReady);
  const saveConfig = useSaveConfig();
  const setEnv = useSetEnv();
  const { data: envVars } = useEnvVars();
  const { setRuntimeModel } = useGateway();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "success" | "danger"; message: string } | null>(
    null,
  );

  const gateways = data?.gateways ?? [];
  const envKeys = data?.envKeys ?? [];
  const installedClis = (data?.cliTools ?? []).filter((tool) => tool.installed);
  const hasDiscoveries = gateways.length > 0 || envKeys.length > 0 || installedClis.length > 0;

  if (variant === "onboarding" && !hasDiscoveries) {
    return null;
  }

  const busy = busyKey !== null;

  const handleConnectGateway = async (gateway: DiscoveredLocalGateway) => {
    setFeedback(null);
    if (!backendReady || !config) {
      setFeedback({ tone: "danger", message: "本地引擎尚未就绪，请稍候再试。" });
      return;
    }

    const gen = getProfileSwitchGeneration();
    setBusyKey(`gw:${gateway.id}`);
    try {
      if (!envVars) throw new Error("环境变量尚未读取成功，请刷新后重试。");
      const plan = buildLocalGatewayConfigUpdate(config, gateway, catalog.providers, envVars);
      if (!plan) {
        setFeedback({ tone: "danger", message: `${gateway.label} 暂未返回可用模型，请改用「填入接口地址」。` });
        return;
      }
      if (!await writeProviderEnv(plan, setEnv.mutateAsync, () => isCurrentProfileGeneration(gen))) return;
      await saveConfig.mutateAsync(plan.nextConfig);
      if (!isCurrentProfileGeneration(gen)) return;
      rememberLastUsedModel({
        model: plan.primaryModel,
        provider: plan.primaryProviderId,
        providerName: plan.primaryProviderName,
      });
      try {
        await setRuntimeModel(plan.primaryModel, plan.primaryProviderId);
      } catch {
        // Best-effort hot switch; config.yaml already persisted.
      }
      const routeHint =
        plan.routeCount > 1 ? `（已按协议写入 ${plan.routeCount} 组路由）` : "";
      setFeedback({
        tone: "success",
        message: `已接入 ${gateway.label}，当前模型：${plan.primaryModel}${routeHint}。`,
      });
      onConnected?.({
        providerId: plan.primaryProviderId,
        providerName: plan.primaryProviderName,
        model: plan.primaryModel,
        routeCount: plan.routeCount,
      });
    } catch (error) {
      setFeedback({
        tone: "danger",
        message: formatOperationError(error, "接入本地模型服务", "connection"),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportEnvKey = async (item: DiscoveredEnvKey) => {
    setFeedback(null);
    if (!backendReady || !config) {
      setFeedback({ tone: "danger", message: "内置内核尚未就绪，请稍候再试。" });
      return;
    }
    const reader = window.hermesDesktop?.importAllowlistedEnvKey;
    if (!reader) {
      setFeedback({ tone: "danger", message: "当前运行环境不支持读取本机环境变量。" });
      return;
    }
    const preset = resolveEnvKeyTargetPreset(item, catalog.providers);
    if (!preset) {
      setFeedback({ tone: "danger", message: `未找到 ${item.envVar} 对应的预设服务商。` });
      return;
    }

    setBusyKey(`env:${item.envVar}`);
    try {
      const gen = getProfileSwitchGeneration();
      const imported = await reader(item.envVar);
      if (!imported || !imported.trim()) {
        setFeedback({ tone: "danger", message: `环境变量 ${item.envVar} 当前为空，未能导入。` });
        return;
      }
      const plan = buildEnvKeyConfigUpdate(config, preset, imported, catalog.providers, envVars);
      if (!await writeProviderEnv(plan, setEnv.mutateAsync, () => isCurrentProfileGeneration(gen))) return;
      await saveConfig.mutateAsync(plan.nextConfig);
      if (!isCurrentProfileGeneration(gen)) return;
      rememberLastUsedModel({
        model: plan.model,
        provider: plan.runtimeProviderId,
        providerName: plan.providerName,
      });
      try {
        await setRuntimeModel(plan.model, plan.runtimeProviderId);
      } catch {
        // Best-effort hot switch; config.yaml already persisted.
      }
      setFeedback({
        tone: "success",
        message: `已导入 ${item.envVar} 并切换为 ${plan.providerName}（${plan.model}）。`,
      });
      onConnected?.({
        providerId: plan.providerId,
        providerName: plan.providerName,
        model: plan.model,
        routeCount: 1,
      });
    } catch (error) {
      setFeedback({
        tone: "danger",
        message: classifyOperationError(error, {
          domain: "operation",
          action: `导入 ${item.envVar}`,
        }).title,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const hasClaudeCli = installedClis.some((tool) => tool.id === "claude-code");

  return (
    <section
      className={variant === "settings" ? `${s.card} ${s.cardCompact}` : s.card}
      data-testid="local-discovery-card"
      aria-label="本机已发现"
    >
      <header className={s.header}>
        <div className={s.titleGroup}>
          <div className={s.titleRow}>
            <ImDriveIcon size={16} aria-hidden="true" />
            <h3 className={s.title}>本机已发现</h3>
          </div>
          <p className={s.subtitle}>
            自动探测本机 AI 网关、环境变量名称与 CLI 存在性，点击操作前不读取任何密钥内容。
          </p>
        </div>

        <div className={s.headerActions}>
          <Button
            variant="outline"
            size="sm"
            loading={isFetching}
            disabled={busy}
            leadingIcon={<ImRefreshIcon size={12} />}
            onClick={() => void refetch()}
          >
            刷新
          </Button>
        </div>
      </header>

      {gateways.length > 0 && (
        <div className={s.section}>
          <div className={s.sectionLabel}>本机 AI 网关与推理服务</div>
          <div className={s.gatewayList}>
            {gateways.map((gw) => {
              const canOneClick =
                gw.oneClickSupported && gw.routes.some((route) => route.models.length > 0);
              const canPrefill = !canOneClick && gw.status === "ready" && Boolean(onPrefillCustomEndpoint);
              const cards = gw.detectedProviderCards ?? [];
              return (
                <div
                  key={gw.id}
                  className={s.gatewayRow}
                  data-testid={`local-gateway-${gw.id}`}
                >
                  <div className={s.gatewayMain}>
                    <div className={s.gatewayTop}>
                      <span className={s.gatewayName}>{gw.label}</span>
                      {gw.version ? <span className={s.versionTag}>v{gw.version}</span> : null}
                      <span className={s.statusBadge} data-status={gw.status}>
                        {gw.status === "ready" ? (
                          <SysSuccessIcon size={12} aria-hidden="true" />
                        ) : (
                          <SysWarnIcon size={12} aria-hidden="true" />
                        )}
                        {STATUS_LABELS[gw.status]}
                      </span>
                    </div>
                    <p className={s.gatewayDetail}>{gw.detail}</p>
                    {gw.routes.length > 0 && (
                      <div className={s.routePills}>
                        {gw.routes.map((route) => (
                          <span key={route.providerId} className={s.routePill}>
                            {API_MODE_SHORT_LABELS[route.apiMode] ?? route.apiMode} · {route.models.length} 模型
                          </span>
                        ))}
                      </div>
                    )}
                    {cards.length > 0 && (
                      <p className={s.cliNote}>
                        已发现 {cards.length} 张 CC Switch 服务商卡片：
                        {cards
                          .slice(0, 4)
                          .map((c) => c.name)
                          .join("、")}
                        {cards.length > 4 ? ` 等` : ""}
                      </p>
                    )}
                  </div>

                  <div className={s.gatewayAction}>
                    {canOneClick ? (
                      <Button
                        variant="solid"
                        tone="accent"
                        size="sm"
                        loading={busyKey === `gw:${gw.id}`}
                        disabled={!backendReady || busy}
                        onClick={() => void handleConnectGateway(gw)}
                      >
                        一键接入
                      </Button>
                    ) : canPrefill ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          onPrefillCustomEndpoint?.({ baseUrl: gw.baseUrl, label: gw.label })
                        }
                      >
                        填入接口地址
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {envKeys.length > 0 && (
        <div className={s.section}>
          <div className={s.sectionLabel}>已设置的本机环境变量</div>
          <div className={s.envList}>
            {envKeys.map((item) => (
              <div key={item.envVar} className={s.envChip} data-testid={`local-env-${item.envVar}`}>
                <span className={s.envMeta}>
                  <SysKeyIcon size={12} aria-hidden="true" />
                  <code className={s.envName}>{item.envVar}</code>
                  <span>{item.providerLabel}</span>
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  loading={busyKey === `env:${item.envVar}`}
                  disabled={!backendReady || busy}
                  onClick={() => void handleImportEnvKey(item)}
                >
                  导入
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {installedClis.length > 0 && (
        <div className={s.section}>
          <div className={s.sectionLabel}>本机已安装 CLI（仅存在性检测）</div>
          <div className={s.cliRow}>
            {installedClis.map((tool) => (
              <span key={tool.id} className={s.cliChip} data-testid={`local-cli-${tool.id}`}>
                <AiTerminalIcon size={12} aria-hidden="true" />
                <span>{tool.label}</span>
              </span>
            ))}
          </div>
          <p className={s.cliNote}>
            {hasClaudeCli
              ? "Claude 模型请通过 API Key 或本机 Magpie / CC Switch 网关接入，不直连 Claude 订阅账号。"
              : "可在「配置 → 编程 Agent」管理本机 CLI 委派技能。"}
          </p>
        </div>
      )}

      {!hasDiscoveries && variant === "settings" && (
        <p className={s.emptyHint}>
          当前未检测到运行中的本机 AI 网关（Magpie、CC Switch、Ollama、LM Studio、CLIProxyAPI）或模型环境变量。
        </p>
      )}

      {data?.desktopHermesHome ? (
        <div className={s.homePathRow}>
          <div className={s.homePathInfo}>
            <span>桌面端配置目录（供 CC Switch / Magpie 反向指向）：</span>
            <code className={s.homePathCode} title={data.desktopHermesHome}>
              {data.desktopHermesHome}
            </code>
          </div>
          <CopyButton
            className={s.copyBtn}
            variant="outline"
            size="sm"
            text={data.desktopHermesHome}
            copiedLabel="已复制目录"
          >
            <ChatCopyIcon size={12} /> 复制桌面端 hermes-home 路径
          </CopyButton>
        </div>
      ) : null}

      {feedback && (
        <Alert tone={feedback.tone === "success" ? "success" : "danger"} size="sm">
          {feedback.message}
        </Alert>
      )}
    </section>
  );
}
