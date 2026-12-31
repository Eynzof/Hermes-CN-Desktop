import { useState } from "react";
import { Button, Field, Input, Select, Textarea } from "@hermes/shared-ui";
import { ProfileDialogShell } from "@/components/profiles/profile-dialog-shell";
import {
  parseModelChoiceKey,
  ProfileModelSelect,
  useModelChoices,
} from "@/components/profiles/profile-model-select";
import { useCreateAgent } from "@/hooks/use-agents";
import { agentLabel, botMetaOf, type RosterProfile } from "@/lib/bots/roster";
import { formatOperationError } from "@/lib/error-normalizer";
import profileStyles from "@/components/profiles/profiles.module.css";

// 档案名规则和内核一致：小写字母、数字、- 和 _，字母或数字开头，最长 64。
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function validateAgentName(name: string, existing: readonly string[]): string | null {
  const trimmed = name.trim();
  if (!NAME_RE.test(trimmed)) return "名字只能用小写字母、数字、- 和 _，以字母或数字开头，最多 64 个字符";
  if (existing.includes(trimmed)) return "已经有同名的档案了";
  if (trimmed === "hermes") return "hermes 是默认档案在对话里的名字，换一个吧";
  return null;
}

/**
 * 新建智能体：名字、头衔、简介三项；可以从已有档案复制（配置、技能、人设），单独选模型。
 * 建好后由调用方打开它的常驻对话。
 */
export function AgentCreateDialog({
  profiles,
  onClose,
  onCreated,
}: {
  profiles: RosterProfile[];
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const create = useCreateAgent();
  const { choices, loading: modelLoading } = useModelChoices();
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [cloneFrom, setCloneFrom] = useState("");
  const [modelKey, setModelKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    const problem = validateAgentName(name, profiles.map((p) => p.name));
    if (problem) {
      setError(problem);
      return;
    }
    const picked = parseModelChoiceKey(modelKey);
    create.mutate(
      {
        name: name.trim(),
        title,
        description,
        cloneFrom,
        provider: picked?.provider,
        model: picked?.model,
      },
      {
        onSuccess: (created) => onCreated(created),
        onError: (err) => setError(formatOperationError(err, "新建智能体")),
      },
    );
  };

  return (
    <ProfileDialogShell
      open
      title="新建智能体"
      busy={create.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>
            取消
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={submit}
            loading={create.isPending}
            disabled={name.trim().length === 0}
          >
            创建并开始对话
          </Button>
        </>
      }
    >
      <Field label="名字" required hint="别的智能体用 @名字 找它。小写字母 / 数字 / - / _">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如 researcher"
          mono
          autoFocus
          disabled={create.isPending}
        />
      </Field>

      <Field label="头衔（可选）" hint="界面上显示的名字，也会告诉别的智能体它是做什么的。">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="例如 资料研究员"
          disabled={create.isPending}
        />
      </Field>

      <Field label="简介（可选）">
        <Textarea
          className={profileStyles.descArea}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="一两句话说明它负责什么，别的智能体按这个决定找谁。"
          disabled={create.isPending}
        />
      </Field>

      <Field label="复制自" hint="复制配置、密钥、人设和技能（不复制记忆和对话）；不选就是全新的。">
        <Select
          aria-label="复制自"
          value={cloneFrom}
          onChange={(e) => setCloneFrom(e.target.value)}
          disabled={create.isPending}
        >
          <option value="">全新（之后再配置）</option>
          {profiles.map((p) => {
            const label = agentLabel(p, botMetaOf(p));
            return (
              <option key={p.name} value={p.name}>
                {label === p.name ? p.name : `${label}（${p.name}）`}
              </option>
            );
          })}
        </Select>
      </Field>

      <Field label="模型（可选）" hint="每个智能体可以用不同的模型。">
        <ProfileModelSelect
          value={modelKey}
          onChange={setModelKey}
          choices={choices}
          noneLabel={modelLoading ? "加载中…" : "默认（不单独设置）"}
          disabled={create.isPending}
        />
      </Field>

      {error && <div className={profileStyles.formError}>{error}</div>}
    </ProfileDialogShell>
  );
}
