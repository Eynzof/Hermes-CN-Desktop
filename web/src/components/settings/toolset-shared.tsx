import { useState } from "react";
import { NavExternalIcon, SysKeyIcon } from "@hermes/icons";
import { Alert, Button, Input } from "@hermes/shared-ui";
import { useDeleteEnv, useSetEnv } from "@/hooks/use-env";
import { useSaveToolsetEnv, type ConfigurableToolsetName } from "@/hooks/use-toolset-config";
import type { EnvVarInfo, ToolsetProviderEnvVar } from "@hermes/protocol";
import { translateEnvVar } from "@/lib/env-translations";
import { openExternalUrl } from "@/lib/external-links";
import { formatOperationError } from "@/lib/error-normalizer";
import { reportPromoClick } from "@/lib/telemetry";
import { CapabilityBrandIcon } from "./capability-brand-icon";
import s from "./capability-hub.module.css";

export const AGENTKEY_REFERRAL_URL = "https://agentkey.app/@eynzof";

export const SHARED_KEY_DEPENDENTS: Readonly<Record<string, readonly string[]>> = {
  FIRECRAWL_API_KEY: ["联网检索", "浏览器自动化"],
  OPENAI_API_KEY: ["主模型 (OpenAI)", "图片生成", "语音兜底"],
  VOICE_TOOLS_OPENAI_KEY: ["语音识别 (STT)", "回复朗读 (TTS)"],
  FAL_KEY: ["图片生成", "视频生成"],
  XAI_API_KEY: ["主模型 (xAI)", "联网检索 (xAI)", "图片生成 (xAI)", "语音 (xAI)"],
  GEMINI_API_KEY: ["主模型 (Gemini)", "回复朗读 (Gemini TTS)"],
  MISTRAL_API_KEY: ["语音识别 (Mistral)", "回复朗读 (Mistral)"],
  ELEVENLABS_API_KEY: ["语音识别 (Scribe)", "回复朗读 (ElevenLabs)"],
  DEEPINFRA_API_KEY: ["图片生成 (DeepInfra)", "语音 (DeepInfra)"],
};

export interface InlineEnvKeyCardProps {
  envKey: string;
  label?: string;
  description?: string;
  isSet: boolean;
  redactedValue?: string | null;
  url?: string | null;
  placeholder?: string;
  toolsetName?: ConfigurableToolsetName;
}

/** Resolve localized label & description for a toolset env var without leaking raw English prompts. */
export function resolveToolsetEnvCopy(
  env: Pick<ToolsetProviderEnvVar, "key" | "prompt" | "url" | "is_set">,
  info?: EnvVarInfo,
): { label: string; description?: string } {
  const translated = translateEnvVar(
    env.key,
    info ?? {
      is_set: Boolean(env.is_set),
      redacted_value: null,
      description: env.prompt || "",
      url: env.url ?? null,
      category: "tool",
      is_password: true,
      tools: [],
      advanced: false,
    },
  );
  const desc = translated.description?.trim();
  return {
    label: translated.label,
    description: desc && desc !== env.key && desc !== translated.label ? desc : undefined,
  };
}

export function InlineEnvKeyCard({
  envKey,
  label,
  description,
  isSet,
  redactedValue,
  url,
  placeholder,
  toolsetName,
}: InlineEnvKeyCardProps) {
  const saveToolsetEnv = useSaveToolsetEnv(toolsetName ?? "web");
  const setEnv = useSetEnv();
  const deleteEnv = useDeleteEnv();
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const dependents = SHARED_KEY_DEPENDENTS[envKey];
  const isPlainField = /URL|PROJECT_ID|HOST|REGION/i.test(envKey);
  const busy = saveToolsetEnv.isPending || setEnv.isPending || deleteEnv.isPending;

  const handleSave = async () => {
    const value = draft.trim();
    if (!value) {
      setFeedback({ tone: "err", text: "请先输入密钥值；如需删除请点击「删除」。" });
      return;
    }
    setFeedback(null);
    setConfirmDelete(false);
    try {
      if (toolsetName) {
        await saveToolsetEnv.mutateAsync({ [envKey]: value });
      } else {
        await setEnv.mutateAsync({ key: envKey, value });
      }
      setDraft("");
      setFeedback({ tone: "ok", text: `已保存 ${envKey}` });
    } catch (err) {
      setFeedback({ tone: "err", text: formatOperationError(err, "保存") });
    }
  };

  const handleDelete = async () => {
    setFeedback(null);
    try {
      // T3 guardrail: toolset /env skips blanks and cannot delete; always delete via DELETE /api/env.
      await deleteEnv.mutateAsync(envKey);
      setConfirmDelete(false);
      setDraft("");
      setFeedback({ tone: "ok", text: `已删除 ${envKey}` });
    } catch (err) {
      setFeedback({ tone: "err", text: formatOperationError(err, "删除") });
    }
  };

  return (
    <div className={s.inlineKeyBox}>
      <div className={s.inlineKeyHead}>
        <div className={s.inlineKeyTitle}>
          <SysKeyIcon size={16} aria-hidden="true" />
          <strong>{label || envKey}</strong>
          <code className={s.mono}>{envKey}</code>
          {dependents ? (
            <span className={s.badge} data-tone="warn">
              共享：{dependents.join(" / ")}
            </span>
          ) : null}
        </div>
        <div className={s.rowActions}>
          <span className={s.badge} data-tone={isSet ? "ok" : "warn"}>
            {isSet ? (redactedValue ? `已配置 · ${redactedValue}` : "已配置") : "未设置"}
          </span>
          {url ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              trailingIcon={<NavExternalIcon size={12} />}
              onClick={() => openExternalUrl(url)}
            >
              获取
            </Button>
          ) : null}
        </div>
      </div>

      {description ? <p className={s.rowSub}>{description}</p> : null}

      <div className={s.inlineKeyRow}>
        <Input
          className={s.inlineKeyInput}
          type={isPlainField ? "text" : "password"}
          aria-label={envKey}
          value={draft}
          placeholder={
            isSet
              ? "已保存，输入新值可替换（留空不变）"
              : placeholder || `填写 ${envKey}`
          }
          onChange={(event) => {
            setDraft(event.target.value);
            setFeedback(null);
          }}
        />
        <Button
          type="button"
          variant="solid"
          tone="accent"
          size="md"
          loading={saveToolsetEnv.isPending || setEnv.isPending}
          disabled={busy || !draft.trim()}
          onClick={() => void handleSave()}
        >
          保存
        </Button>
        {isSet ? (
          <Button
            type="button"
            variant="outline"
            tone="danger"
            size="md"
            disabled={busy}
            onClick={() => setConfirmDelete((prev) => !prev)}
          >
            删除
          </Button>
        ) : null}
      </div>

      {confirmDelete ? (
        <Alert
          tone="warning"
          layout="inline"
          actions={(
            <div className={s.rowActions}>
              <Button
                type="button"
                variant="outline"
                tone="danger"
                size="xs"
                loading={deleteEnv.isPending}
                onClick={() => void handleDelete()}
              >
                确认删除
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setConfirmDelete(false)}
              >
                取消
              </Button>
            </div>
          )}
        >
          <p>
            确定删除 <code>{envKey}</code>？
            {dependents
              ? `该凭证被 ${dependents.join("、")} 共享，删除会一并影响这些能力。`
              : "删除后依赖此凭证的服务将停止生效。"}
          </p>
        </Alert>
      ) : null}

      {feedback ? (
        <div className={feedback.tone === "ok" ? s.feedbackOk : s.feedbackErr}>
          {feedback.text}
        </div>
      ) : null}
    </div>
  );
}

export function AgentKeyPartnerCard() {
  return (
    <section className={s.partnerCard} aria-label="AgentKey 社区生态伙伴">
      <div className={s.partnerMain}>
        <CapabilityBrandIcon brand="agentkey" size={24} />
        <div className={s.partnerMeta}>
          <div className={s.partnerHead}>
            <strong className={s.cardTitle}>AgentKey</strong>
            <span className={s.badge}>社区生态伙伴</span>
            <span className={s.partnerDomain}>agentkey.app</span>
          </div>
          <p className={s.cardSub}>
            一套账号为 Agent 统一接入网页搜索、正文提取、社媒与金融实时数据，省去分别申请多平台 API Key 与分开管理额度的麻烦。
          </p>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        trailingIcon={<NavExternalIcon size={12} />}
        onClick={() => {
          reportPromoClick("agentkey");
          openExternalUrl(AGENTKEY_REFERRAL_URL);
        }}
      >
        前往 AgentKey
      </Button>
    </section>
  );
}
