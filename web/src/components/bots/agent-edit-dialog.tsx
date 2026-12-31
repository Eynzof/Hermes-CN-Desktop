import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Field, Input, Textarea } from "@hermes/shared-ui";
import { ChatImageAddIcon } from "@hermes/icons";
import { ProfileDialogShell } from "@/components/profiles/profile-dialog-shell";
import { useEditAgent, type EditAgentInput } from "@/hooks/use-agents";
import { AVATAR_ACCEPT, prepareAvatarImage } from "@/lib/bots/avatar-image";
import { BLOB_AVATARS } from "@/lib/bots/blob-avatars";
import { botMetaOf, type Agent } from "@/lib/bots/roster";
import { formatOperationError } from "@/lib/error-normalizer";
import profileStyles from "@/components/profiles/profiles.module.css";
import { AgentAvatar, AgentBlobAvatar, agentBlobOf } from "./agent-avatar";
import { BlobAvatar } from "./blob-avatar";
import s from "./bots.module.css";

/** 头像改成什么：不动、换成新图、去掉。 */
type AvatarChange = { kind: "keep" } | { kind: "set"; data: string } | { kind: "clear" };

export const AGENT_TITLE_MAX = 40;

type AvatarRuleAgent = Pick<Agent, "isDefault" | "hasAvatar" | "uiMeta">;

/**
 * 头像这一栏能改什么。主档案（default）的头像在普通对话里它自己的资料卡上换：这里不换图、不去图，
 * 挑团子也绝不清掉它上传过的头像（有图时就不让挑）；还不是智能体时也不能挑（一写 `hermes-bots`
 * 主档案就成了智能体，入口本来也不给打开，这里兜底）。
 */
export function avatarRulesOf(agent: AvatarRuleAgent): { canPickBlob: boolean; canEditImage: boolean } {
  if (!agent.isDefault) return { canPickBlob: true, canEditImage: true };
  return { canPickBlob: !!botMetaOf(agent) && !agent.hasAvatar, canEditImage: false };
}

/** 对比原来的设置，只留下改过的部分；什么都没改是 null。 */
export function agentEditChanges(
  agent: Pick<Agent, "name" | "meta" | "description" | "blob"> & AvatarRuleAgent,
  form: { title: string; description: string; blob: string; avatar: AvatarChange },
): EditAgentInput | null {
  const rules = avatarRulesOf(agent);
  const out: EditAgentInput = { name: agent.name };
  const meta: EditAgentInput["meta"] = {};
  const title = form.title.trim();
  if (title !== (typeof agent.meta.title === "string" ? agent.meta.title.trim() : "")) {
    meta.title = title || undefined;
  }
  // 挑了团子才记下来；没挑过、也没换的不写（按档案名分的那个不用存）。
  if (rules.canPickBlob && form.blob !== agentBlobOf(agent)) meta.blob = form.blob;
  if (Object.keys(meta).length) out.meta = meta;
  if (form.description.trim() !== agent.description.trim()) out.description = form.description.trim();
  if (rules.canEditImage && form.avatar.kind === "set") out.avatar = form.avatar.data;
  if (rules.canEditImage && form.avatar.kind === "clear") out.avatar = null;
  return Object.keys(out).length > 1 ? out : null;
}

/**
 * 编辑智能体：头像（挑一个内置团子，或者上传图片）、头衔、简介。技能与更多设置在档案页里改，这里给个入口。
 */
export function AgentEditDialog({
  agent,
  note,
  onClose,
}: {
  agent: Agent;
  /** 编辑框顶上的一句说明（比如群里编辑一个还不是智能体的档案）。 */
  note?: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const edit = useEditAgent();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [title, setTitle] = useState(typeof agent.meta.title === "string" ? agent.meta.title : "");
  const [description, setDescription] = useState(agent.description);
  const [blob, setBlob] = useState(() => agentBlobOf(agent));
  const [avatar, setAvatar] = useState<AvatarChange>({ kind: "keep" });
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changes = agentEditChanges(agent, { title, description, blob, avatar });
  const busy = edit.isPending || reading;
  const hasImage = avatar.kind === "set" || (avatar.kind === "keep" && agent.hasAvatar);
  const { canPickBlob, canEditImage } = avatarRulesOf(agent);
  const avatarHint = canEditImage
    ? "挑一个团子，或者上传图片（PNG、JPG 或 WebP，会裁成正方形）。"
    : canPickBlob
      ? "挑一个团子。主档案的图片头像在普通对话里它自己的资料卡上换。"
      : "主档案的头像在普通对话里它自己的资料卡上换。";

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setReading(true);
    try {
      setAvatar({ kind: "set", data: await prepareAvatarImage(file) });
    } catch (err) {
      setError(formatOperationError(err, "读取图片"));
    } finally {
      setReading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const save = () => {
    if (!changes) return;
    setError(null);
    edit.mutate(changes, {
      onSuccess: onClose,
      onError: (err) => setError(formatOperationError(err, "保存智能体")),
    });
  };

  return (
    <ProfileDialogShell
      open
      title="编辑智能体"
      titleSub={`@${agent.handle}`}
      busy={edit.isPending}
      onClose={onClose}
      footerSpread
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              onClose();
              navigate(`/profiles?profile=${encodeURIComponent(agent.name)}`);
            }}
            disabled={edit.isPending}
          >
            技能与更多设置在档案页改
          </Button>
          <span className={s.editFooterActions}>
            <Button variant="outline" onClick={onClose} disabled={edit.isPending}>
              取消
            </Button>
            <Button variant="solid" tone="accent" onClick={save} loading={edit.isPending} disabled={!changes || reading}>
              保存
            </Button>
          </span>
        </>
      }
    >
      {note ? <p className={s.editNote}>{note}</p> : null}

      <Field label="头像" hint={avatarHint}>
        <div className={s.editAvatarRow}>
          {avatar.kind === "set" ? (
            <img className={s.avatarImage} src={avatar.data} width={48} height={48} alt="新头像预览" />
          ) : avatar.kind === "clear" ? (
            <AgentBlobAvatar agent={{ name: agent.name, blob }} size={48} />
          ) : (
            <AgentAvatar agent={{ name: agent.name, label: agent.label, hasAvatar: agent.hasAvatar, blob }} size={48} />
          )}
          {canEditImage ? (
            <>
              <input
                ref={fileRef}
                className={s.hiddenFileInput}
                type="file"
                accept={AVATAR_ACCEPT}
                aria-label="选择头像图片"
                onChange={(event) => void pickFile(event.target.files?.[0])}
              />
              <Button
                size="sm"
                variant="outline"
                leadingIcon={<ChatImageAddIcon size={12} />}
                loading={reading}
                disabled={busy}
                onClick={() => fileRef.current?.click()}
              >
                {hasImage ? "换一张图片" : "上传图片"}
              </Button>
              {hasImage ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAvatar({ kind: "clear" })}>
                  去掉图片
                </Button>
              ) : avatar.kind === "clear" ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAvatar({ kind: "keep" })}>
                  撤销
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
        {canPickBlob ? (
          <div className={s.blobGrid} role="radiogroup" aria-label="内置头像">
            {BLOB_AVATARS.map((item) => {
              const selected = !hasImage && blob === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`团子 ${item.index}`}
                  title={`团子 ${item.index}`}
                  className={s.blobOption}
                  data-selected={selected ? "true" : undefined}
                  disabled={busy}
                  onClick={() => {
                    setBlob(item.id);
                    // 有图片时图片优先显示；挑了团子就是要用团子，把图片去掉。
                    if (hasImage && canEditImage) setAvatar(agent.hasAvatar ? { kind: "clear" } : { kind: "keep" });
                  }}
                >
                  <BlobAvatar id={item.id} size={32} />
                </button>
              );
            })}
          </div>
        ) : null}
      </Field>

      <Field label="头衔" hint="界面上显示的名字。留空就显示档案名。">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={agent.name}
          maxLength={AGENT_TITLE_MAX}
          disabled={edit.isPending}
        />
      </Field>

      <Field label="简介" hint="别的智能体按「头衔 — 简介」决定找谁，写清楚它负责什么。和档案页的描述是同一个。">
        <Textarea
          className={profileStyles.descArea}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="例如：查资料、整理出处，不负责写结论。"
          rows={3}
          disabled={edit.isPending}
        />
      </Field>

      {error && (
        <div className={profileStyles.formError} role="alert">
          {error}
        </div>
      )}
    </ProfileDialogShell>
  );
}
