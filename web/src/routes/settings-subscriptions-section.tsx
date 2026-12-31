import { useCallback, useEffect, useMemo, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { Link, useLocation } from "react-router-dom";
import type {
  DiscoveredLocalSubscriptionTool,
  OAuthProvider,
} from "@hermes/protocol";
import {
  CtrlArrowRightIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  ImDesktopIcon,
  ImRefreshIcon,
  ModelBrandIcon,
} from "@hermes/icons";
import { Alert, Badge, Button, ButtonGroup, LoadingState } from "@hermes/shared-ui";
import { SubscriptionDefaultModelBar } from "@/components/settings/subscription-default-model-bar";
import { useSubscriptionModelOptions } from "@/components/settings/use-subscription-model-actions";
import { useModelInfo } from "@/hooks/use-config";
import { useLocalSubscriptionsDiscovery } from "@/hooks/use-local-subscriptions";
import { useDisconnectOAuth, useOAuthProviders } from "@/hooks/use-oauth-providers";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { openExternalUrl } from "@/lib/external-links";
import {
  buildOAuthDisconnectConfirm,
  formatOAuthDisconnectError,
  formatOAuthDisconnectFeedback,
  supportsSplitOAuthSignOut,
  type OAuthDisconnectFeedback,
  type OAuthDisconnectMode,
} from "@/lib/oauth-disconnect";
import {
  canDisconnectOAuthProvider,
  canStartInAppOAuth,
  filterActionableLocalTools,
  getSubscriptionDisplayMeta,
  isInheritedOAuth,
  matchesSubscriptionProviderId,
  partitionOAuthProviders,
} from "@/lib/subscription-providers";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import { useConfirm } from "@/lib/use-confirm";
import { NousPortalPanel } from "./settings-nous-portal";
import {
  badgeLabel,
  badgeStatus,
  badgeTone,
  flowLabel,
  formatProviderExpiry,
  isProviderExpired,
  localizeAccountTier,
  localizeDisconnectHint,
  localizeOAuthButtonLabel,
  localizeOAuthStatusError,
  localizePlanNotice,
  OAuthLoginModal,
} from "./settings-oauth-section";
import s from "./settings-subscriptions-section.module.css";

const DISMISSED_TOOLS_STORAGE_KEY = "hermes-dismissed-local-subscription-tools";

function readDismissedToolIds(): string[] {
  const stored = readUiValue<unknown>(DISMISSED_TOOLS_STORAGE_KEY, []);
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
}

function toolBrandModel(tool: DiscoveredLocalSubscriptionTool): { model?: string; provider?: string } {
  switch (tool.id) {
    case "codex":
      return { model: "gpt-6.3-astra", provider: "openai-codex" };
    case "antigravity":
    case "gemini-cli":
      return { model: "gemini-4-neon", provider: "google-ai-ultra" };
    case "claude-code":
      return { model: "claude-opus-4-6", provider: "anthropic" };
    default:
      return { provider: tool.mappedOauthProviderId ?? undefined };
  }
}

export function SubscriptionsSection() {
  const location = useLocation();
  const profile = useActiveProfileName();
  const { data: providers, isLoading, isError, error, refetch, isFetching } = useOAuthProviders();
  const { data: modelInfo } = useModelInfo();
  const hasConnectedSubscription = useMemo(
    () => Boolean(providers?.some((p) => p.status.logged_in && p.flow !== "external")),
    [providers],
  );
  const { data: modelOptions, isLoading: modelOptionsLoading } = useSubscriptionModelOptions(
    profile,
    hasConnectedSubscription,
  );
  const localDiscovery = useLocalSubscriptionsDiscovery(true);
  const disconnect = useDisconnectOAuth();
  const { confirm } = useConfirm();

  const [loginProvider, setLoginProvider] = useState<OAuthProvider | null>(null);
  const [disconnectFeedback, setDisconnectFeedback] = useState<OAuthDisconnectFeedback | null>(null);
  const [dismissedIds, setDismissedIds] = useState<string[]>(() => readDismissedToolIds());
  const [externalOpen, setExternalOpen] = useState(false);
  const [redetecting, setRedetecting] = useState(false);

  const dismissedSet = useMemo(() => new Set(dismissedIds), [dismissedIds]);

  const partitioned = useMemo(
    () => partitionOAuthProviders(providers),
    [providers],
  );

  // 方案 A：仅受管本地模式下展示静默本地发现引导卡；远程模式彻底隐藏。
  const actionableLocalTools = useMemo(() => {
    if (!localDiscovery.isManagedLocal || !localDiscovery.hasBridge) return [];
    if (!localDiscovery.data?.managedLocalMode) return [];
    return filterActionableLocalTools(localDiscovery.data.tools, providers, dismissedSet);
  }, [dismissedSet, localDiscovery.data, localDiscovery.hasBridge, localDiscovery.isManagedLocal, providers]);

  // 深链定位 `#provider-<id>`
  const anchorMatch = location.hash.match(/^#provider-(.+)$/);
  const anchoredProviderId = anchorMatch ? decodeURIComponent(anchorMatch[1]) : "";
  useEffect(() => {
    if (!anchoredProviderId || isLoading) return;
    const handle = window.requestAnimationFrame(() => {
      const el = document.getElementById(`provider-${anchoredProviderId}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => window.cancelAnimationFrame(handle);
  }, [anchoredProviderId, isLoading, providers]);

  const handleDismissTool = useCallback((toolId: string) => {
    setDismissedIds((prev) => {
      if (prev.includes(toolId)) return prev;
      const next = [...prev, toolId];
      writeUiValue(DISMISSED_TOOLS_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const handleRedetect = useCallback(async () => {
    setRedetecting(true);
    try {
      setDismissedIds([]);
      writeUiValue(DISMISSED_TOOLS_STORAGE_KEY, []);
      await localDiscovery.forceRedetect();
    } finally {
      setRedetecting(false);
    }
  }, [localDiscovery]);

  const handleOneClickConnect = useCallback(
    (tool: DiscoveredLocalSubscriptionTool) => {
      if (!tool.mappedOauthProviderId || !providers) return;
      const target = providers.find((p) => p.id === tool.mappedOauthProviderId);
      if (target && canStartInAppOAuth(target)) {
        setLoginProvider(target);
      }
    },
    [providers],
  );

  const handleDisconnect = useCallback(
    async (provider: OAuthProvider, mode?: OAuthDisconnectMode) => {
      const display = getSubscriptionDisplayMeta(provider);
      const spec = buildOAuthDisconnectConfirm(provider, display.title, mode);
      const confirmed = await confirm({
        title: spec.title,
        body: spec.body,
        confirmLabel: spec.confirmLabel,
        danger: spec.danger,
      });
      if (!confirmed) return;
      setDisconnectFeedback(null);
      const payload = spec.mode ? { providerId: provider.id, mode: spec.mode } : provider.id;
      try {
        const res = typeof disconnect.mutateAsync === "function"
          ? await disconnect.mutateAsync(payload)
          : (disconnect.mutate(payload), undefined);
        const feedback = formatOAuthDisconnectFeedback(provider, display.title, spec.mode, res);
        if (feedback) setDisconnectFeedback(feedback);
      } catch (cause) {
        setDisconnectFeedback(formatOAuthDisconnectError(display.title, cause));
      }
    },
    [confirm, disconnect],
  );

  const handleModalClose = useCallback(() => {
    setLoginProvider(null);
    void refetch();
  }, [refetch]);

  const renderSubscriptionCard = (provider: OAuthProvider) => {
    const display = getSubscriptionDisplayMeta(provider);
    const status = badgeStatus(provider);
    const expired = isProviderExpired(provider);
    const inherited = isInheritedOAuth(provider);
    const canLogin = (!provider.status.logged_in || expired) && canStartInAppOAuth(provider);
    const canDisconnect = canDisconnectOAuthProvider(provider);
    const expiry = formatProviderExpiry(provider);
    const accountEmail = provider.status.account_email || provider.status.email;
    const isCurrent = matchesSubscriptionProviderId(provider, modelInfo?.provider);
    const isAnchored = anchoredProviderId === provider.id;
    const isConnectedNous = provider.id === "nous" && provider.status.logged_in;
    const showDefaultModelBar = provider.status.logged_in && !isConnectedNous;
    const accountCount = Array.isArray(provider.status.accounts)
      ? provider.status.accounts.length
      : 0;

    return (
      <article
        key={provider.id}
        id={`provider-${provider.id}`}
        className={s.card}
        data-connected={provider.status.logged_in ? "true" : undefined}
        data-highlighted={isAnchored ? "true" : undefined}
      >
        <div className={s.cardRow}>
          <div className={s.cardBrand} aria-hidden="true">
            <ModelBrandIcon model={display.brandModel} provider={provider.id} size={20} />
          </div>

          <div className={s.cardBody}>
            <div className={s.cardTitleLine}>
              <h3 className={s.cardTitle}>{display.title}</h3>
              <Badge tone={badgeTone(status)} size="sm">
                {badgeLabel(status)}
              </Badge>
              {isCurrent && (
                <Badge tone="accent" size="sm">当前默认</Badge>
              )}
              {provider.status.account_tier && (
                <Badge tone="neutral" size="sm">{localizeAccountTier(provider.status.account_tier)}</Badge>
              )}
              {provider.status.free_tier && !provider.status.account_tier && (
                <Badge tone="neutral" size="sm">免费层</Badge>
              )}
              {inherited && (
                <Badge tone="neutral" size="sm">沿用默认档案</Badge>
              )}
            </div>

            <p className={s.cardSubtitle}>{display.subtitle}</p>

            <div className={s.cardMeta}>
              {flowLabel(provider.flow) && <span>{flowLabel(provider.flow)}</span>}
              {accountEmail && (
                <>
                  <span className={s.metaDot}>·</span>
                  <span className={s.metaEmail}>{accountEmail}</span>
                </>
              )}
              {accountCount > 1 && (
                <>
                  <span className={s.metaDot}>·</span>
                  <span>{accountCount} 个账号</span>
                </>
              )}
              {expiry && (
                <>
                  <span className={s.metaDot}>·</span>
                  <span>{expiry}</span>
                </>
              )}
              {provider.status.error && (
                <>
                  <span className={s.metaDot}>·</span>
                  <span className={s.metaError}>{localizeOAuthStatusError(provider.status.error)}</span>
                </>
              )}
            </div>

            {provider.plan_notice && (
              <p className={s.planNotice}>{localizePlanNotice(provider.plan_notice)}</p>
            )}

            {provider.status.logged_in && !canDisconnect && (
              <p className={s.disconnectHint}>
                {localizeDisconnectHint(provider.disconnect_hint, inherited)}
              </p>
            )}
          </div>

          <ButtonGroup className={s.cardActions}>
            {canLogin && (
              <Button
                variant="solid"
                tone="accent"
                size="sm"
                onClick={() => setLoginProvider(provider)}
              >
                {expired ? "重新登录" : "登录"}
              </Button>
            )}
            {canDisconnect && supportsSplitOAuthSignOut(provider) ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disconnect.isPending}
                  onClick={() => void handleDisconnect(provider, "sign_out")}
                >
                  {localizeOAuthButtonLabel(provider.sign_out_label, "退出登录")}
                </Button>
                <Button
                  variant="outline"
                  tone="danger"
                  size="sm"
                  disabled={disconnect.isPending}
                  onClick={() => void handleDisconnect(provider, "disconnect")}
                >
                  {localizeOAuthButtonLabel(provider.disconnect_label, "撤销授权")}
                </Button>
              </>
            ) : canDisconnect ? (
              <Button
                variant="outline"
                tone="danger"
                size="sm"
                disabled={disconnect.isPending}
                onClick={() => void handleDisconnect(provider)}
              >
                退出登录
              </Button>
            ) : null}
            {provider.docs_url && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void openExternalUrl(provider.docs_url!)}
              >
                文档 ↗
              </Button>
            )}
          </ButtonGroup>
        </div>

        {provider.links && provider.links.length > 0 && (
          <div className={s.cardLinks}>
            {provider.links.map((link) => (
              <button
                key={link.url}
                type="button"
                className={s.inlineLinkBtn}
                onClick={() => void openExternalUrl(link.url)}
              >
                {link.label} ↗
              </button>
            ))}
          </div>
        )}

        {showDefaultModelBar && (
          <SubscriptionDefaultModelBar
            provider={provider}
            profile={profile}
            modelOptions={modelOptions}
            modelOptionsLoading={modelOptionsLoading}
            modelInfo={modelInfo}
          />
        )}

        {isConnectedNous && (
          <div className={s.nousNestedPanel}>
            <NousPortalPanel
              account={provider}
              currentModel={modelInfo?.provider === "nous" ? modelInfo.model : undefined}
              hideOAuthHeader
              onReauthenticate={() => setLoginProvider(provider)}
            />
            <div className={s.nousFooterLink}>
              <Link
                to={`/models?provider=${encodeURIComponent(provider.id)}`}
                className={s.linkAction}
              >
                在模型页配置与测试 <CtrlArrowRightIcon size={12} aria-hidden="true" />
              </Link>
            </div>
          </div>
        )}
      </article>
    );
  };

  if (isLoading && !providers) {
    return <LoadingState variant="block" label="正在加载订阅状态…" />;
  }

  return (
    <div className={s.page}>
      <header className={s.pageHeader}>
        <div className={s.pageHeaderText}>
          <p className={s.pageDesc}>
            统一管理 Google AI Ultra、ChatGPT / Codex、xAI Grok、Nous Portal 等账号订阅（OAuth）。
            配置 API Key、按月套餐密钥或本地部署服务，请前往
            <Link to="/models" className={s.crossLink}>「模型」<CtrlArrowRightIcon size={12} aria-hidden="true" /></Link>
          </p>
        </div>
        <ButtonGroup className={s.headerActions}>
          {localDiscovery.isManagedLocal && localDiscovery.hasBridge && (
            <Button
              variant="outline"
              size="sm"
              loading={redetecting}
              leadingIcon={<ImDesktopIcon size={12} />}
              onClick={() => void handleRedetect()}
            >
              重新检测本机工具
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            loading={isFetching}
            leadingIcon={<ImRefreshIcon size={12} />}
            onClick={() => void refetch()}
          >
            刷新
          </Button>
        </ButtonGroup>
      </header>

      {isError && (
        <Alert
          tone="danger"
          title="订阅状态加载失败"
          layout="inline"
          actions={<Button variant="outline" size="sm" onClick={() => void refetch()}>重试</Button>}
        >
          <p>{formatOperationError(error, "加载订阅状态")}</p>
        </Alert>
      )}

      {disconnectFeedback && (
        <Alert
          tone={disconnectFeedback.tone}
          title={disconnectFeedback.title}
          layout="inline"
          actions={
            <ButtonGroup>
              {disconnectFeedback.connectionsUrl && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void openExternalUrl(disconnectFeedback.connectionsUrl!)}
                >
                  {disconnectFeedback.connectionsLabel || "前往服务商后台"} ↗
                </Button>
              )}
              <Button variant="plain" size="sm" onClick={() => setDisconnectFeedback(null)}>
                知道了
              </Button>
            </ButtonGroup>
          }
        >
          <p>
            {disconnectFeedback.message}
            {disconnectFeedback.detail ? `（${disconnectFeedback.detail}）` : ""}
          </p>
        </Alert>
      )}

      {/* 方案 A：仅受管本地模式展示零密钥 stat-only 本机发现引导卡，远程模式彻底隐藏 */}
      {actionableLocalTools.length > 0 && (
        <section
          className={s.discoveryCard}
          data-testid="subscription-local-discovery"
          aria-label="本机订阅工具发现"
        >
          <div className={s.discoveryHeader}>
            <div className={s.discoveryTitleRow}>
              <ImDesktopIcon size={16} aria-hidden="true" />
              <h2 className={s.discoveryTitle}>检测到本机已安装订阅工具</h2>
            </div>
            <p className={s.discoverySubtitle}>
              选择下方工具，按提示为 Hermes 单独授权。
            </p>
          </div>

          <div className={s.discoveryList}>
            {actionableLocalTools.map((tool) => {
              const brand = toolBrandModel(tool);
              const mappedProvider = tool.mappedOauthProviderId
                ? providers?.find((p) => p.id === tool.mappedOauthProviderId)
                : undefined;
              const targetTitle = mappedProvider
                ? getSubscriptionDisplayMeta(mappedProvider).title
                : tool.label;
              const canOneClick =
                tool.actionKind === "oauth_login" &&
                Boolean(mappedProvider && canStartInAppOAuth(mappedProvider));

              return (
                <div
                  key={tool.id}
                  className={s.discoveryRow}
                  data-testid={`subscription-local-tool-${tool.id}`}
                >
                  <div className={s.discoveryBrand} aria-hidden="true">
                    <ModelBrandIcon model={brand.model} provider={brand.provider} size={16} />
                  </div>
                  <div className={s.discoveryInfo}>
                    <div className={s.discoveryToolName}>
                      <span>{tool.label}</span>
                      {tool.hasAuthMarker && (
                        <Badge tone="neutral" size="sm">发现配置痕迹</Badge>
                      )}
                    </div>
                    <p className={s.discoveryDetail}>{tool.detail}</p>
                  </div>
                  <ButtonGroup className={s.discoveryRowActions}>
                    {canOneClick ? (
                      <Button
                        variant="solid"
                        tone="accent"
                        size="sm"
                        onClick={() => handleOneClickConnect(tool)}
                      >
                        一键接入 {targetTitle}
                      </Button>
                    ) : tool.actionKind === "guidance_only" ? (
                      <>
                        <Link to="/models#provider-anthropic" className={s.linkAction}>
                          配置 API Key
                        </Link>
                        <Link to="/coding-agents" className={s.linkAction}>
                          编程 Agent 委派
                        </Link>
                      </>
                    ) : null}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleDismissTool(tool.id)}
                    >
                      忽略
                    </Button>
                  </ButtonGroup>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {partitioned.connected.length > 0 && (
        <section className={s.group} aria-label="已连接订阅">
          <div className={s.groupHeader}>
            <h2 className={s.groupTitle}>已连接订阅</h2>
            <span className={s.groupCount}>{partitioned.connected.length}</span>
          </div>
          <div className={s.cardList}>
            {partitioned.connected.map(renderSubscriptionCard)}
          </div>
        </section>
      )}

      {partitioned.available.length > 0 && (
        <section className={s.group} aria-label="可接入订阅">
          <div className={s.groupHeader}>
            <h2 className={s.groupTitle}>可接入订阅</h2>
            <span className={s.groupCount}>{partitioned.available.length}</span>
          </div>
          <div className={s.cardList}>
            {partitioned.available.map(renderSubscriptionCard)}
          </div>
        </section>
      )}

      {partitioned.connected.length === 0 && partitioned.available.length === 0 && !isError && (
        <div className={s.emptyBox}>
          当前内核未返回可直连的 OAuth 订阅项。你可以前往
          <Link to="/models" className={s.crossLink}>「模型」</Link>
          配置 API Key 或本地部署服务。
        </div>
      )}

      {partitioned.retiredQwen && (
        <Alert
          tone="warning"
          title="旧版 Qwen OAuth 登录已停止服务"
          layout="inline"
          actions={
            <Link to="/models#provider-alibaba" className={s.alertLinkBtn}>
              前往配置百炼 API Key
            </Link>
          }
        >
          <p>请切换至阿里云百炼（DashScope）API Key 继续使用千问模型。</p>
        </Alert>
      )}

      {partitioned.externalRestricted.length > 0 && (
        <section className={s.externalSection} aria-label="外部 CLI 与受限订阅说明">
          <button
            type="button"
            className={s.externalToggle}
            aria-expanded={externalOpen}
            onClick={() => setExternalOpen((prev) => !prev)}
          >
            {externalOpen ? (
              <CtrlChevronDownIcon size={16} aria-hidden="true" />
            ) : (
              <CtrlChevronRightIcon size={16} aria-hidden="true" />
            )}
            <span>外部 CLI 与受限订阅说明（Anthropic / Claude 等）</span>
            <span className={s.groupCount}>{partitioned.externalRestricted.length}</span>
          </button>
          {externalOpen && (
            <div className={s.externalBody}>
              <p className={s.externalExplain}>
                Anthropic 官方订阅受 Extra Usage Credits 政策限制，桌面端不提供直连 OAuth 订阅登录。
                推荐通过以下方式使用 Claude：
              </p>
              <div className={s.externalActions}>
                <Link to="/models#provider-anthropic" className={s.linkAction}>
                  配置 Anthropic API Key
                </Link>
                <Link to="/models" className={s.linkAction}>
                  接入本机 Magpie / CC Switch 网关
                </Link>
                <Link to="/coding-agents" className={s.linkAction}>
                  在「编程 Agent」中委派 Claude Code
                </Link>
              </div>
            </div>
          )}
        </section>
      )}

      {loginProvider && (
        <OAuthLoginModal
          provider={loginProvider}
          onClose={handleModalClose}
        />
      )}
    </div>
  );
}
