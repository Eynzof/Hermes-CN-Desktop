import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { ModelInfo, ModelOptionsResult, OAuthProvider } from "@hermes/protocol";
import { CtrlArrowRightIcon, ImRefreshIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { ModelCombobox } from "@/components/settings/model-combobox";
import {
  useSetSubscriptionDefaultModel,
  useSubscriptionConnectionTools,
} from "@/components/settings/use-subscription-model-actions";
import {
  extractSubscriptionModelState,
  getSubscriptionDisplayMeta,
  isSubscriptionProviderExpired,
} from "@/lib/subscription-providers";
import s from "./subscription-default-model-bar.module.css";

export interface SubscriptionDefaultModelBarProps {
  provider: OAuthProvider;
  profile: string;
  modelOptions?: ModelOptionsResult;
  modelOptionsLoading?: boolean;
  modelInfo?: ModelInfo;
}

export function SubscriptionDefaultModelBar({
  provider,
  profile,
  modelOptions,
  modelOptionsLoading = false,
  modelInfo,
}: SubscriptionDefaultModelBarProps) {
  const display = getSubscriptionDisplayMeta(provider);
  const expired = isSubscriptionProviderExpired(provider);
  const state = useMemo(
    () => extractSubscriptionModelState(provider, modelOptions, modelInfo),
    [modelInfo, modelOptions, provider],
  );
  const [selectedModel, setSelectedModel] = useState(state.defaultModel);

  const { setDefaultModel, isPending, error, savedModel, resetFeedback } =
    useSetSubscriptionDefaultModel(profile);
  const { refreshModels, isRefreshing, refreshError } =
    useSubscriptionConnectionTools(profile);

  useEffect(() => {
    setSelectedModel((prev) => {
      if (prev && state.models.includes(prev)) return prev;
      if (!prev && state.defaultModel) return state.defaultModel;
      if (state.isCurrentProvider && state.currentModel && !prev) return state.currentModel;
      return prev || state.defaultModel;
    });
  }, [state.currentModel, state.defaultModel, state.isCurrentProvider, state.models]);

  const trimmedModel = selectedModel.trim();
  const isAlreadyDefault = Boolean(
    trimmedModel &&
      state.isCurrentProvider &&
      state.currentModel === trimmedModel,
  );
  const isLockedModel = Boolean(trimmedModel && state.unavailableModels.has(trimmedModel));
  const canSetDefault =
    Boolean(trimmedModel) &&
    !isAlreadyDefault &&
    !isLockedModel &&
    !expired &&
    !isPending;

  const modelsLinkHref = `/models?provider=${encodeURIComponent(provider.id)}`;

  const handleModelChange = (next: string) => {
    setSelectedModel(next);
    resetFeedback();
  };

  const handleSetDefault = () => {
    if (!canSetDefault) return;
    void setDefaultModel({
      providerId: state.providerSlug,
      providerName: display.title,
      model: trimmedModel,
    });
  };

  return (
    <div
      className={s.bar}
      data-testid={`subscription-default-model-bar-${provider.id}`}
    >
      <div className={s.row}>
        <span className={s.label}>默认模型</span>
        <div className={s.pickerWrap}>
          <ModelCombobox
            label={`${display.title} 模型`}
            value={selectedModel}
            onChange={handleModelChange}
            options={state.models}
            provider={state.providerSlug}
            placeholder={
              modelOptionsLoading
                ? "正在加载可用模型…"
                : "选择或手动输入模型 ID"
            }
          />
        </div>
        <div className={s.actions}>
          <Button
            type="button"
            variant={isAlreadyDefault ? "outline" : "solid"}
            tone={isAlreadyDefault ? "neutral" : "accent"}
            size="sm"
            loading={isPending}
            disabled={!canSetDefault}
            onClick={handleSetDefault}
            title={
              expired
                ? "订阅授权已过期，请先重新登录"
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
            size="sm"
            loading={isRefreshing}
            leadingIcon={<ImRefreshIcon size={12} />}
            onClick={() => void refreshModels()}
            title="从内核重新拉取该订阅可用模型列表"
          >
            刷新模型
          </Button>
          <Link to={modelsLinkHref} className={s.modelsLink}>
            <span>在模型页配置与测试</span>
            <CtrlArrowRightIcon size={12} aria-hidden="true" />
          </Link>
        </div>
      </div>

      {expired && (
        <p className={s.hint}>
          授权已过期，请先点击上方「重新登录」后再切换默认模型。
        </p>
      )}
      {!expired && !modelOptionsLoading && state.models.length === 0 && (
        <p className={s.hint}>
          暂未拉取到该订阅的在线模型列表，可点击「刷新模型」重试，或直接手动输入模型 ID 后设为默认。
        </p>
      )}
      {state.warning && (
        <p className={s.hint}>{state.warning}</p>
      )}
      {savedModel && (
        <p className={s.success} role="status">
          ✓ 已将 {savedModel} 设为默认模型
        </p>
      )}
      {(error || refreshError) && (
        <p className={s.error} role="alert">
          {error || refreshError}
        </p>
      )}
    </div>
  );
}
