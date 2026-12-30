import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ModelInfo, ModelOptionsResult, OAuthProvider } from "@hermes/protocol";
import { CtrlArrowRightIcon, ImRefreshIcon, ModelBrandIcon } from "@hermes/icons";
import { Alert, Badge, Button, ButtonGroup } from "@hermes/shared-ui";
import { ModelCombobox } from "@/components/settings/model-combobox";
import {
  useSetSubscriptionDefaultModel,
  useSubscriptionConnectionTools,
} from "@/components/settings/use-subscription-model-actions";
import {
  extractSubscriptionModelState,
  formatSubscriptionExpiry,
  getSubscriptionDisplayMeta,
  isInheritedOAuth,
  isSubscriptionProviderExpired,
  subscriptionBadgeLabel,
  subscriptionBadgeStatus,
  subscriptionBadgeTone,
  subscriptionFlowLabel,
} from "@/lib/subscription-providers";
import s from "./subscription-model-detail-panel.module.css";

export interface SubscriptionModelDetailPanelProps {
  provider: OAuthProvider;
  profile: string;
  modelOptions?: ModelOptionsResult;
  modelOptionsLoading?: boolean;
  modelInfo?: ModelInfo;
}

export function SubscriptionModelDetailPanel({
  provider,
  profile,
  modelOptions,
  modelOptionsLoading = false,
  modelInfo,
}: SubscriptionModelDetailPanelProps) {
  const display = getSubscriptionDisplayMeta(provider);
  const status = subscriptionBadgeStatus(provider);
  const expired = isSubscriptionProviderExpired(provider);
  const inherited = isInheritedOAuth(provider);
  const expiry = formatSubscriptionExpiry(provider);
  const accountEmail = provider.status.account_email || provider.status.email;
  const isLoggedIn = provider.status.logged_in;
  const isUsable = isLoggedIn && !expired;

  const state = useMemo(
    () => extractSubscriptionModelState(provider, modelOptions, modelInfo),
    [modelInfo, modelOptions, provider],
  );
  const [selectedModel, setSelectedModel] = useState(state.defaultModel);
  const [userEdited, setUserEdited] = useState(false);

  const { setDefaultModel, isPending, error, savedModel, resetFeedback } =
    useSetSubscriptionDefaultModel(profile);
  const {
    refreshModels,
    testConnection,
    isRefreshing,
    refreshError,
    isTesting,
    testResult,
    clearTestResult,
  } = useSubscriptionConnectionTools(profile);

  useEffect(() => {
    setUserEdited(false);
    setSelectedModel(state.defaultModel);
    resetFeedback();
    clearTestResult();
  }, [provider.id, clearTestResult, resetFeedback]);

  useEffect(() => {
    if (userEdited) return;
    if (state.defaultModel) {
      setSelectedModel(state.defaultModel);
    }
  }, [state.defaultModel, userEdited]);

  const trimmedModel = selectedModel.trim();
  const isAlreadyDefault = Boolean(
    trimmedModel &&
      state.isCurrentProvider &&
      state.currentModel === trimmedModel,
  );
  const isLockedModel = Boolean(trimmedModel && state.unavailableModels.has(trimmedModel));
  const canSetDefault =
    isUsable &&
    Boolean(trimmedModel) &&
    !isAlreadyDefault &&
    !isLockedModel &&
    !isPending;
  const canTestConnection = isLoggedIn && !isTesting;

  const subscriptionManageHref = `/subscriptions#provider-${encodeURIComponent(provider.id)}`;
  const selectableTags = useMemo(
    () => state.models.filter((id) => !state.unavailableModels.has(id)).slice(0, 8),
    [state.models, state.unavailableModels],
  );

  return (
    <div className={s.panel} data-testid="models-subscription-detail">
      <div className={s.header}>
        <div className={s.headerTop}>
          <div className={s.identity}>
            <div className={s.brandBox} aria-hidden="true">
              <ModelBrandIcon model={display.brandModel} provider={provider.id} size={20} />
            </div>
            <div className={s.titleGroup}>
              <h3 className={s.title}>{display.title}</h3>
              <div className={s.subtitle}>账号订阅（OAuth）· 无需 API Key</div>
            </div>
          </div>

          <div className={s.headerActions}>
            <Link
              to={subscriptionManageHref}
              className={isUsable ? s.manageLink : s.loginLink}
            >
              <span>{isUsable ? "管理订阅授权" : "去账号订阅登录"}</span>
              <CtrlArrowRightIcon size={12} aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className={s.badgeRow}>
          <Badge tone={subscriptionBadgeTone(status)} size="sm">
            {subscriptionBadgeLabel(status)}
          </Badge>
          {state.isCurrentProvider && (
            <Badge tone="accent" size="sm">当前默认</Badge>
          )}
          {provider.status.account_tier && (
            <Badge tone="neutral" size="sm">{provider.status.account_tier}</Badge>
          )}
          {inherited && (
            <Badge tone="neutral" size="sm">沿用默认档案</Badge>
          )}
        </div>
      </div>

      <div className={s.metaRow}>
        {subscriptionFlowLabel(provider.flow) && <span>{subscriptionFlowLabel(provider.flow)}</span>}
        {accountEmail && (
          <>
            <span className={s.metaDot}>·</span>
            <span className={s.metaEmail}>{accountEmail}</span>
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
            <span className={s.metaError}>{provider.status.error}</span>
          </>
        )}
      </div>

      {!isLoggedIn && (
        <Alert tone="neutral" size="sm">
          <p>
            该服务商使用账号订阅（OAuth）接入，无需配置 API Key。前往「账号订阅」完成登录后，即可在此切换模型、设为默认并测试连接。
          </p>
        </Alert>
      )}

      {isLoggedIn && expired && (
        <Alert tone="warning" size="sm">
          <p>
            当前订阅授权已过期，请前往「账号订阅」重新登录后再设为默认模型或测试连接。
          </p>
        </Alert>
      )}

      <div className={s.formBlock}>
        <div className={s.fieldLabel}>模型</div>
        <div className={s.pickerRow}>
          <div className={s.pickerGrow}>
            <ModelCombobox
              label={`${display.title} 模型`}
              value={selectedModel}
              onChange={(next) => {
                setUserEdited(true);
                setSelectedModel(next);
                resetFeedback();
                clearTestResult();
              }}
              options={state.models}
              provider={state.providerSlug}
              disabled={!isLoggedIn}
              placeholder={
                !isLoggedIn
                  ? "登录后可选择或输入模型 ID"
                  : modelOptionsLoading
                    ? "正在加载订阅模型…"
                    : "选择或手动输入模型 ID"
              }
            />
          </div>
          <Button
            type="button"
            variant="outline"
            loading={isRefreshing}
            disabled={!isLoggedIn}
            leadingIcon={<ImRefreshIcon size={12} />}
            onClick={() => void refreshModels()}
            title="从内核重新拉取该订阅可用模型列表"
          >
            刷新模型
          </Button>
        </div>

        {isLoggedIn && !modelOptionsLoading && state.models.length === 0 && (
          <p className={s.hint}>
            暂未获取到在线模型列表，可点击「刷新模型」重试，或直接手动输入模型 ID。
          </p>
        )}

        {selectableTags.length > 0 && (
          <div className={s.modelTags}>
            {selectableTags.map((id) => (
              <button
                key={id}
                type="button"
                className={s.modelTag}
                data-active={trimmedModel === id ? "true" : undefined}
                disabled={!isLoggedIn}
                onClick={() => {
                  setUserEdited(true);
                  setSelectedModel(id);
                  resetFeedback();
                  clearTestResult();
                }}
                title={`填入模型 ${id}`}
              >
                {id}
              </button>
            ))}
          </div>
        )}

        {state.isCurrentProvider && modelInfo?.effective_context_length ? (
          <p className={s.hint}>
            当前生效上下文窗口：{modelInfo.effective_context_length.toLocaleString()} Token
          </p>
        ) : null}

        {state.warning && <p className={s.hint}>{state.warning}</p>}
      </div>

      <ButtonGroup align="start">
        <Button
          type="button"
          variant={isAlreadyDefault ? "outline" : "solid"}
          tone={isAlreadyDefault ? "neutral" : "accent"}
          loading={isPending}
          disabled={!canSetDefault}
          onClick={() => {
            if (!canSetDefault) return;
            void setDefaultModel({
              providerId: state.providerSlug,
              providerName: display.title,
              model: trimmedModel,
            });
          }}
          title={
            !isLoggedIn
              ? "请先前往「账号订阅」登录"
              : expired
                ? "授权已过期，请先重新登录"
                : isAlreadyDefault
                  ? "当前已将该模型设为默认模型"
                  : isLockedModel
                    ? "当前套餐暂不支持此模型"
                    : "将此订阅模型设为默认主模型"
          }
        >
          {isAlreadyDefault ? "已是默认模型" : "设为默认模型"}
        </Button>

        <Button
          type="button"
          variant="outline"
          loading={isTesting}
          disabled={!canTestConnection}
          onClick={() => void testConnection(provider, trimmedModel)}
          title={
            !isLoggedIn
              ? "请先前往「账号订阅」登录"
              : "在线校验 OAuth 订阅凭据与可用模型列表"
          }
        >
          测试连接
        </Button>
      </ButtonGroup>

      {savedModel && (
        <p className={s.resultOk} role="status">
          ✓ 已将 {savedModel} 设为默认模型
        </p>
      )}
      {(error || refreshError) && (
        <p className={s.resultErr} role="alert">
          ✗ {error || refreshError}
        </p>
      )}
      {testResult && (
        testResult.ok ? (
          <p className={s.resultOk} role="status">
            ✓ 订阅连接正常 · 延迟 {testResult.latencyMs} ms · 可用模型 {testResult.modelCount ?? 0} 个
            {testResult.accountEmail ? ` · ${testResult.accountEmail}` : ""}
            {trimmedModel && testResult.modelListed === false
              ? `（提示：当前填写的 ${trimmedModel} 未出现在在线清单中）`
              : ""}
          </p>
        ) : (
          <p className={s.resultErr} role="alert">
            ✗ {testResult.message || "连接测试失败"}
            {testResult.kind === "auth" && (
              <Link to={subscriptionManageHref} className={s.inlineActionLink}>
                前往重新登录 →
              </Link>
            )}
          </p>
        )
      )}
    </div>
  );
}
