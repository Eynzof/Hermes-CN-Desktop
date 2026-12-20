import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Field, Input, Textarea } from "@hermes/shared-ui";
import { Check, ImageUp } from "lucide-react";
import { ProfileDialogShell } from "@/components/profiles/profile-dialog-shell";
import { useEditAgent, type EditAgentInput } from "@/hooks/use-agents";
import { AGENT_COLORS } from "@/lib/bots/agent-colors";
import { AVATAR_ACCEPT, AvatarImageError, prepareAvatarImage } from "@/lib/bots/avatar-image";
import type { Agent } from "@/lib/bots/roster";
import profileStyles from "@/components/profiles/profiles.module.css";
import { AgentAvatar, AgentInitialAvatar } from "./agent-avatar";
import s from "./bots.module.css";

/** 头像改成什么：不动、换成新图、去掉。 */
type AvatarChange = { kind: "keep" } | { kind: "set"; data: string } | { kind: "clear" };

export const AGENT_TITLE_MAX = 40;

/** 对比原来的设置，只留下改过的部分；什么都没改是 null。 */
export function agentEditChanges(
  agent: Pick<Agent, "name" | "meta" | "description" | "color">,
  form: { title: string; description: string; color: string; avatar: AvatarChange },
): EditAgentInput | null {
  const out: EditAgentInput = { name: agent.name };
  const meta: EditAgentInput["meta"] = {};
  const title = form.title.trim();
  if (title !== (typeof agent.meta.title === "string" ? agent.meta.title.trim() : "")) {
    meta.title = title || undefined;
  }
  if (form.color !== (agent.color ?? "")) meta.color = form.color || undefined;
  if (Object.keys(meta).length) out.meta = meta;
  if (form.description.trim() !== agent.description.trim()) out.description = form.description.trim();
  if (form.avatar.kind === "set") out.avatar = form.avatar.data;
  if (form.avatar.kind === "clear") out.avatar = null;
  return Object.keys(out).length > 1 ? out : null;
}

/**
 * 编辑智能体：头像、颜色、头衔、简介。模型、人设（SOUL.md）和技能在档案页里改，这里给个入口。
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
  const [color, setColor] = useState(agent.color ?? "");
  const [avatar, setAvatar] = useState<AvatarChange>({ kind: "keep" });
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changes = agentEditChanges(agent, { title, description, color, avatar });
  const busy = edit.isPending || reading;
  const previewLabel = title.trim() || agent.label;
  const hasImage = avatar.kind === "set" || (avatar.kind === "keep" && agent.hasAvatar);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setReading(true);
    try {
      setAvatar({ kind: "set", data: await prepareAvatarImage(file) });
    } catch (err) {
      setError(err instanceof AvatarImageError ? err.message : "读取图片失败，换一张试试。");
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
      onError: (err) => setError(err.message || "没能保存"),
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
              navigate("/profiles");
            }}
            disabled={edit.isPending}
          >
            模型、人设和技能在档案页改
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

      <Field label="头像" hint="PNG、JPG 或 WebP，会裁成正方形。没有头像时用首字和下面的颜色。">
        <div className={s.editAvatarRow}>
          {avatar.kind === "set" ? (
            <img className={s.avatarImage} src={avatar.data} width={48} height={48} alt="新头像预览" />
          ) : avatar.kind === "clear" ? (
            <AgentInitialAvatar agent={{ name: agent.name, label: previewLabel, color: color || undefined }} size={48} />
          ) : (
            <AgentAvatar
              agent={{ name: agent.name, label: previewLabel, hasAvatar: agent.hasAvatar, color: color || undefined }}
              size={48}
            />
          )}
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
            leadingIcon={<ImageUp size={12} />}
            loading={reading}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {hasImage ? "换一张" : "上传"}
          </Button>
          {hasImage ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAvatar({ kind: "clear" })}>
              去掉头像
            </Button>
          ) : avatar.kind === "clear" ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAvatar({ kind: "keep" })}>
              撤销
            </Button>
          ) : null}
        </div>
      </Field>

      <Field label="颜色">
        <div className={s.colorRow} role="radiogroup" aria-label="颜色">
          <button
            type="button"
            role="radio"
            aria-checked={color === ""}
            className={s.colorAuto}
            data-selected={color === "" ? "true" : undefined}
            disabled={busy}
            onClick={() => setColor("")}
          >
            自动
          </button>
          {AGENT_COLORS.map((item) => (
            <button
              key={item.hex}
              type="button"
              role="radio"
              aria-checked={color === item.hex}
              aria-label={item.name}
              title={item.name}
              className={s.colorSwatch}
              data-selected={color === item.hex ? "true" : undefined}
              style={{ background: item.hex }}
              disabled={busy}
              onClick={() => setColor(item.hex)}
            >
              {color === item.hex ? <Check size={12} /> : null}
            </button>
          ))}
        </div>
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
