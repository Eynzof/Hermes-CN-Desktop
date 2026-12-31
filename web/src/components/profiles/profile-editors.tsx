import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Field, LoadingState, Textarea } from "@hermes/shared-ui";
import { AiSkillsIcon } from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import {
  useDescribeProfileAuto,
  useSetProfileModel,
  useUpdateProfileDescription,
} from "@/hooks/use-profiles";
import { detachFollowDefaultModel } from "@/lib/bots/default-chief-of-staff";
import { classifyOperationError } from "@/lib/error-normalizer";
import { SoulWorkbench } from "@/components/persona/soul-workbench";
import { useSoulEditor } from "@/hooks/use-soul-editor";
import { ProfileDialogShell } from "./profile-dialog-shell";
import {
  modelChoiceKey,
  parseModelChoiceKey,
  ProfileModelSelect,
  useModelChoices,
} from "./profile-model-select";
import s from "./profiles.module.css";

function errText(err: unknown): string {
  return classifyOperationError(err, {
    domain: "operation",
    fallbackTitle: "操作失败，请稍后重试",
  }).title;
}

// ── 改模型 ───────────────────────────────────────────────────
export function ProfileModelDialog({
  profile: p,
  onClose,
}: {
  profile: ProfileSummary;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { choices, loading } = useModelChoices();
  const setModel = useSetProfileModel();
  const currentKey = p.provider && p.model ? modelChoiceKey(p.provider, p.model) : "";
  const [sel, setSel] = useState(currentKey);

  // choices 异步到达后，若用户还没选且当前模型在列表里，预选它。
  useEffect(() => {
    if (!sel && currentKey && choices.some((c) => c.key === currentKey)) {
      setSel(currentKey);
    }
  }, [choices, currentKey, sel]);

  const parsed = parseModelChoiceKey(sel);
  const save = () => {
    if (!parsed) return;
    setModel.mutate(
      { name: p.name, provider: parsed.provider, model: parsed.model },
      {
        onSuccess: () => {
          void detachFollowDefaultModel(p.name, { queryClient });
          onClose();
        },
      },
    );
  };

  const noChoices = !loading && choices.length === 0;

  return (
    <ProfileDialogShell
      open
      title="修改模型"
      titleSub={p.name}
      busy={setModel.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={setModel.isPending}>
            取消
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={save}
            loading={setModel.isPending}
            disabled={!parsed}
          >
            保存
          </Button>
        </>
      }
    >
      {noChoices ? (
        <p className={s.modelEmpty}>
          还没有可用的服务商，请先到“模型”页配置 API Key，再回来选择模型。
        </p>
      ) : (
        <Field label="模型" hint="为这个档案选择服务商和模型。">
          <ProfileModelSelect
            value={sel}
            onChange={setSel}
            choices={choices}
            noneLabel={loading ? "加载中…" : "选择模型"}
            disabled={loading || setModel.isPending}
          />
        </Field>
      )}
      {setModel.isError && <div className={s.formError}>{errText(setModel.error)}</div>}
    </ProfileDialogShell>
  );
}

// ── 改描述（含 AI 自动生成）─────────────────────────────────────
export function ProfileDescriptionDialog({
  profile: p,
  onClose,
}: {
  profile: ProfileSummary;
  onClose: () => void;
}) {
  const update = useUpdateProfileDescription();
  const describe = useDescribeProfileAuto();
  const [text, setText] = useState(p.description ?? "");
  const [genReason, setGenReason] = useState<string | null>(null);

  const busy = update.isPending || describe.isPending;

  const save = () =>
    update.mutate({ name: p.name, description: text.trim() }, { onSuccess: onClose });

  const autoGen = () => {
    setGenReason(null);
    describe.mutate(
      { name: p.name, overwrite: true },
      {
        onSuccess: (r) => {
          if (r.ok && r.description) setText(r.description);
          else setGenReason(r.reason || "没能自动生成");
        },
      },
    );
  };

  return (
    <ProfileDialogShell
      open
      title="修改描述"
      titleSub={p.name}
      busy={busy}
      onClose={onClose}
      footerSpread
      footer={
        <>
          <Button
            variant="soft"
            leadingIcon={<AiSkillsIcon size={12} />}
            onClick={autoGen}
            loading={describe.isPending}
            disabled={busy}
          >
            AI 自动生成
          </Button>
          <span style={{ display: "inline-flex", gap: 8 }}>
            <Button variant="outline" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button variant="solid" tone="accent" onClick={save} loading={update.isPending}>
              保存
            </Button>
          </span>
        </>
      }
    >
      <Field
        label="描述"
        hint="用一两句话说明这个档案是做什么的，看板分派任务和挑选档案时会参考。手动填写后不会再被自动生成覆盖。"
      >
        <Textarea
          className={s.descArea}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例如：专注前端的全栈开发档案，负责代码生成与调试。"
          disabled={busy}
          autoFocus
        />
      </Field>
      {genReason && <div className={s.descGenReason}>没能自动生成：{genReason}</div>}
      {update.isError && <div className={s.formError}>{errText(update.error)}</div>}
      {describe.isError && <div className={s.formError}>{errText(describe.error)}</div>}
    </ProfileDialogShell>
  );
}

// ── 编辑人格（SOUL.md）─────────────────────────────────────────
// 与「配置 → 人格」共用同一个编辑器：草稿、版本历史、预设、外部修改检测都一致。
// 关闭弹窗不会丢改动——未保存的内容会存成该档案的草稿，下次打开时提示恢复。
export function ProfileSoulDialog({
  profile: p,
  onClose,
}: {
  profile: ProfileSummary;
  onClose: () => void;
}) {
  const editor = useSoulEditor(p.name, { saveSource: "profile-dialog" });
  const loadError = editor.soulQuery.error;

  return (
    <ProfileDialogShell
      open
      size="wide"
      title="编辑人格（SOUL.md）"
      titleSub={p.name}
      busy={editor.busy !== null}
      onClose={onClose}
      describedById="profile-soul-hint"
      footer={
        <>
          <p id="profile-soul-hint" className={s.dialogHint}>
            档案的首要身份 / 系统提示。没保存就关闭的话，改动会留作草稿。
          </p>
          <Button variant="outline" onClick={onClose} disabled={editor.busy !== null}>
            关闭
          </Button>
        </>
      }
      footerSpread
    >
      {loadError ? (
        <div className={s.formError}>无法读取人格（SOUL.md）：{errText(loadError)}</div>
      ) : editor.ready ? (
        <SoulWorkbench editor={editor} layout="dialog" />
      ) : (
        <LoadingState variant="block" label="正在加载人格…" />
      )}
    </ProfileDialogShell>
  );
}
