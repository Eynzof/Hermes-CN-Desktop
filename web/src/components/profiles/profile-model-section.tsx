import { useEffect, useState } from "react";
import { Badge, Button } from "@hermes/shared-ui";
import { CtrlCloseIcon, ModelBrandIcon } from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import { useSetProfileModel } from "@/hooks/use-profiles";
import { classifyOperationError } from "@/lib/error-normalizer";
import {
  modelChoiceKey,
  parseModelChoiceKey,
  ProfileModelSelect,
  useModelChoices,
} from "./profile-model-select";
import s from "./profile-detail-workbench.module.css";

function errText(err: unknown): string {
  return classifyOperationError(err, {
    domain: "operation",
    fallbackTitle: "操作失败，请稍后重试",
  }).title;
}

export interface ProfileModelSectionProps {
  profile: ProfileSummary;
  followDefaultModel: boolean;
}

/**
 * 分区 2 · 模型配置：展示当前绑定的模型、厂商图标与服务商 slug，内置直接更改模型能力。
 * 若档案带有 ui_meta['hermes-bots'].followDefaultModel === true，保存时由 useSetProfileModel
 * 自动同步将其置为 false。
 */
export function ProfileModelSection({
  profile,
  followDefaultModel,
}: ProfileModelSectionProps) {
  const setModel = useSetProfileModel();
  const { choices: modelChoices, loading: modelsLoading } = useModelChoices();

  const currentModelKey =
    profile.provider && profile.model
      ? modelChoiceKey(profile.provider, profile.model)
      : "";
  const [editingModel, setEditingModel] = useState(false);
  const [selectedModelKey, setSelectedModelKey] = useState(currentModelKey);
  const [modelNotice, setModelNotice] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!editingModel) {
      setSelectedModelKey(currentModelKey);
    }
  }, [currentModelKey, editingModel]);

  const parsedModel = parseModelChoiceKey(selectedModelKey);

  const handleSaveModel = async () => {
    if (!parsedModel) return;
    setModelNotice(null);
    try {
      await setModel.mutateAsync({
        name: profile.name,
        provider: parsedModel.provider,
        model: parsedModel.model,
      });
      setEditingModel(false);
      setModelNotice({
        tone: "ok",
        text: followDefaultModel
          ? "模型已更新，并已解除跟随默认档案模型。"
          : "模型已更新。",
      });
    } catch (error) {
      setModelNotice({ tone: "error", text: errText(error) });
    }
  };

  return (
    <section className={s.section} aria-labelledby="profile-section-model">
      <div className={s.sectionHeader}>
        <div className={s.sectionHeadingGroup}>
          <div className={s.sectionTitleRow}>
            <h3 id="profile-section-model" className={s.sectionTitle}>
              模型配置
            </h3>
            {followDefaultModel ? (
              <Badge tone="neutral" variant="outline" size="sm">
                跟随默认模型
              </Badge>
            ) : null}
          </div>
          <p className={s.sectionSub}>此档案默认使用的服务商与模型。</p>
        </div>
        {!editingModel ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSelectedModelKey(currentModelKey);
              setModelNotice(null);
              setEditingModel(true);
            }}
          >
            更改模型
          </Button>
        ) : null}
      </div>

      <div className={s.modelSummary}>
        <div className={s.modelIdentity}>
          <span className={s.modelBrandBox} aria-hidden="true">
            <ModelBrandIcon
              model={profile.model ?? undefined}
              provider={profile.provider ?? undefined}
              size={20}
            />
          </span>
          <div className={s.modelDetails}>
            <span className={s.modelName} title={profile.model ?? undefined}>
              {profile.model ?? "未配置模型"}
            </span>
            <div className={s.modelMetaRow}>
              <span className={s.providerSlug}>
                {profile.provider ? `服务商：${profile.provider}` : "未绑定服务商"}
              </span>
            </div>
          </div>
        </div>
      </div>

      {editingModel ? (
        <div className={s.modelEditorPanel}>
          {!modelsLoading && modelChoices.length === 0 ? (
            <p className={s.fieldHint}>
              还没有可用的服务商，请先到“模型”页配置 API Key，再回来选择模型。
            </p>
          ) : (
            <>
              <div className={s.modelEditorRow}>
                <div className={s.modelSelectWrap}>
                  <ProfileModelSelect
                    value={selectedModelKey}
                    onChange={setSelectedModelKey}
                    choices={modelChoices}
                    noneLabel={modelsLoading ? "加载模型列表…" : "选择模型"}
                    disabled={modelsLoading || setModel.isPending}
                  />
                </div>
                <div className={s.modelEditorActions}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={setModel.isPending}
                    onClick={() => {
                      setEditingModel(false);
                      setSelectedModelKey(currentModelKey);
                    }}
                  >
                    取消
                  </Button>
                  <Button
                    variant="solid"
                    tone="accent"
                    size="sm"
                    disabled={!parsedModel}
                    loading={setModel.isPending}
                    onClick={() => void handleSaveModel()}
                  >
                    保存模型
                  </Button>
                </div>
              </div>
              {followDefaultModel ? (
                <p className={s.fieldHint}>
                  此档案当前开启了跟随默认档案模型；手动修改模型后将自动解除跟随。
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {modelNotice ? (
        <div
          className={s.feedbackBanner}
          data-tone={modelNotice.tone}
          role={modelNotice.tone === "error" ? "alert" : "status"}
        >
          <span>{modelNotice.text}</span>
          <Button
            variant="ghost"
            size="xs"
            iconOnly
            aria-label="关闭模型提示"
            onClick={() => setModelNotice(null)}
          >
            <CtrlCloseIcon size={12} />
          </Button>
        </div>
      ) : null}
    </section>
  );
}
