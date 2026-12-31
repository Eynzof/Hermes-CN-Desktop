import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useMemo, useState } from "react";
import { Button, Field, Input, Select, Textarea } from "@hermes/shared-ui";
import { CtrlChevronDownIcon, CtrlChevronRightIcon } from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import {
  useCreateProfile,
  useDeleteProfile,
  useRenameProfile,
} from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import {
  hasNonAsciiChars,
  isValidProfileSlug,
  removeProfileCustomLabel,
  renameProfileCustomLabel,
  setProfileCustomLabel,
  slugifyProfileName,
} from "@/lib/profile-display";
import { classifyOperationError } from "@/lib/error-normalizer";
import { ProfileDialogShell } from "./profile-dialog-shell";
import {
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

// ── 创建档案 ─────────────────────────────────────────────────
export function ProfileCreateDialog({
  profiles,
  onClose,
  onCreated,
}: {
  profiles: ProfileSummary[];
  onClose: () => void;
  onCreated?: (slug: string) => void;
}) {
  const create = useCreateProfile();
  const profileDisplay = useProfileDisplayResolver();
  const { choices, loading: modelLoading } = useModelChoices();
  const [name, setName] = useState("");
  const [customSlug, setCustomSlug] = useState("");
  const [showSlugEditor, setShowSlugEditor] = useState(false);
  const [cloneFrom, setCloneFrom] = useState("");
  const [description, setDescription] = useState("");
  const [modelKey, setModelKey] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [cloneAll, setCloneAll] = useState(false);
  const [noSkills, setNoSkills] = useState(false);
  const [isolateCredentials, setIsolateCredentials] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cloning = cloneFrom.length > 0;
  const existingSlugs = useMemo(() => profiles.map((p) => p.name), [profiles]);
  const trimmedName = name.trim();
  const usesChineseDisplay = hasNonAsciiChars(trimmedName);
  const autoSlug = useMemo(
    () => (usesChineseDisplay ? slugifyProfileName(trimmedName, existingSlugs) : trimmedName),
    [existingSlugs, trimmedName, usesChineseDisplay],
  );
  const resolvedSlug = showSlugEditor && customSlug.trim() ? customSlug.trim() : autoSlug;

  const submit = () => {
    setError(null);
    if (!trimmedName) {
      setError("请输入档案名称");
      return;
    }
    if (!isValidProfileSlug(resolvedSlug)) {
      setError("名称只能用小写字母、数字、- 和 _，以字母或数字开头，最多 64 个字符（或输入中文名称自动生成标识）");
      return;
    }
    if (profiles.some((p) => p.name === resolvedSlug)) {
      setError("已经有同名的档案了");
      return;
    }
    const picked = parseModelChoiceKey(modelKey);
    create.mutate(
      {
        name: resolvedSlug,
        clone_from: cloning ? cloneFrom : undefined,
        clone_all: cloning && cloneAll ? true : undefined,
        no_skills: !cloning && noSkills ? true : undefined,
        ...(!cloning && isolateCredentials
          ? { mirror_credentials: false, share_auth: false }
          : {}),
        description: description.trim() || undefined,
        provider: picked?.provider,
        model: picked?.model,
      },
      {
        onSuccess: () => {
          if (trimmedName !== resolvedSlug) {
            setProfileCustomLabel(resolvedSlug, trimmedName);
          }
          onCreated?.(resolvedSlug);
          onClose();
        },
        onError: (err) => setError(errText(err)),
      },
    );
  };

  return (
    <ProfileDialogShell
      open
      title="新建档案"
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
            disabled={trimmedName.length === 0}
          >
            创建
          </Button>
        </>
      }
    >
      <Field label="名称" required hint="支持直接输入中文名（自动生成底层目录标识）或小写英文标识">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如 我的工作助手（或例如 work / sandbox）"
          autoFocus
          disabled={create.isPending}
        />
      </Field>

      {usesChineseDisplay && (
        <div className={s.slugPreviewBox}>
          <div className={s.slugPreviewRow}>
            <span className={s.slugPreviewLabel}>
              底层目录标识 <code>{resolvedSlug}</code>
            </span>
            <button
              type="button"
              className={s.slugEditToggle}
              onClick={() => {
                setShowSlugEditor((prev) => {
                  const next = !prev;
                  if (next && !customSlug) setCustomSlug(autoSlug);
                  return next;
                });
              }}
            >
              {showSlugEditor ? "收起标识" : "微调标识"}
            </button>
          </div>
          {showSlugEditor && (
            <Input
              aria-label="底层目录标识"
              value={customSlug}
              onChange={(e) => setCustomSlug(e.target.value)}
              placeholder={autoSlug}
              mono
              controlSize="sm"
              disabled={create.isPending}
            />
          )}
        </div>
      )}

      <Field
        label="复制自"
        hint="从已有档案复制配置、密钥、人格和技能；不选则新建空白档案，默认复用现有模型与登录。"
      >
        <Select
          aria-label="复制自"
          value={cloneFrom}
          onChange={(e) => setCloneFrom(e.target.value)}
          disabled={create.isPending}
        >
          <option value="">全新空白（默认复用现有模型与登录）</option>
          {profiles.map((p) => (
            <option key={p.name} value={p.name}>
              {profileDisplay.format(p.name)}
            </option>
          ))}
        </Select>
      </Field>

      {!cloning && (
        <div className={s.checks}>
          <label>
            <input
              type="checkbox"
              checked={isolateCredentials}
              onChange={(e) => setIsolateCredentials(e.target.checked)}
              disabled={create.isPending}
            />
            <span>完全隔离：不复用现有密钥与登录（从零配置）</span>
          </label>
        </div>
      )}

      <Field label="描述（可选）">
        <Textarea
          className={s.descArea}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="用一两句话说明这个档案是做什么的。"
          disabled={create.isPending}
        />
      </Field>

      <Field label="模型（可选）">
        <ProfileModelSelect
          value={modelKey}
          onChange={setModelKey}
          choices={choices}
          noneLabel={modelLoading ? "加载中…" : "默认（不单独设置）"}
          disabled={create.isPending}
        />
      </Field>

      <button
        type="button"
        className={s.advancedToggle}
        onClick={() => setShowAdvanced((v) => !v)}
      >
        {showAdvanced ? <CtrlChevronDownIcon size={12} /> : <CtrlChevronRightIcon size={12} />}
        高级选项
      </button>
      {showAdvanced && (
        <div className={s.checks}>
          <label>
            <input
              type="checkbox"
              checked={cloneAll}
              onChange={(e) => setCloneAll(e.target.checked)}
              disabled={!cloning || create.isPending}
            />
            <span>同时复制记忆和对话（选了“复制自”才有效）</span>
          </label>
          <label>
            <input
              type="checkbox"
              checked={noSkills}
              onChange={(e) => setNoSkills(e.target.checked)}
              disabled={cloning || create.isPending}
            />
            <span>不预装内置技能（复制档案时以原档案为准）</span>
          </label>
        </div>
      )}

      {error && <div className={s.formError}>{error}</div>}
    </ProfileDialogShell>
  );
}

// ── 重命名档案 ───────────────────────────────────────────────
export function ProfileRenameDialog({
  profile: p,
  existingNames,
  onClose,
  onRenamed,
}: {
  profile: ProfileSummary;
  existingNames: string[];
  onClose: () => void;
  onRenamed?: (newSlug: string) => void;
}) {
  const rename = useRenameProfile();
  const profileDisplay = useProfileDisplayResolver();
  const currentInfo = profileDisplay.resolve(p.name);
  const [newName, setNewName] = useState(
    currentInfo.source === "slug" ? p.name : currentInfo.label,
  );
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    const trimmed = newName.trim();
    if (!trimmed) {
      setError("请输入新名称");
      return;
    }

    // default 档案底层目录不可改，仅更新中文显示名称。
    if (p.is_default) {
      setProfileCustomLabel(p.name, trimmed);
      onClose();
      return;
    }

    // 输入中文或非 ASCII：直接更新界面中文显示名，不破坏 Core 底层目录名。
    if (hasNonAsciiChars(trimmed)) {
      setProfileCustomLabel(p.name, trimmed);
      onClose();
      return;
    }

    if (trimmed === p.name) {
      // 用户改回底层 slug，清掉多余的自定义显示名。
      removeProfileCustomLabel(p.name);
      onClose();
      return;
    }

    if (!isValidProfileSlug(trimmed)) {
      setError("名称只能用小写字母、数字、- 和 _，以字母或数字开头，最多 64 个字符（或直接输入中文显示名）");
      return;
    }
    if (existingNames.some((n) => n === trimmed)) {
      setError("已经有同名的档案了");
      return;
    }
    rename.mutate(
      { name: p.name, newName: trimmed },
      {
        onSuccess: () => {
          renameProfileCustomLabel(p.name, trimmed, "");
          onRenamed?.(trimmed);
          onClose();
        },
        onError: (err) => setError(errText(err)),
      },
    );
  };

  return (
    <ProfileDialogShell
      open
      title={p.is_default ? "修改显示名" : "重命名档案"}
      titleSub={p.name}
      busy={rename.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={rename.isPending}>
            取消
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={submit}
            loading={rename.isPending}
            disabled={newName.trim().length === 0}
          >
            保存
          </Button>
        </>
      }
    >
      <Field
        label="新名称"
        hint={
          p.is_default
            ? "仅修改界面展示名称，底层目录标识仍保持 default。"
            : "输入中文名将更新界面显示名称并保留底层目录；输入小写英文标识将同步重命名底层目录。"
        }
      >
        <Input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          autoFocus
          disabled={rename.isPending}
          onKeyDown={(e) => {
            if (isImeComposingKeyboardEvent(e)) return;
            if (e.key === "Enter") submit();
          }}
        />
      </Field>
      {error && <div className={s.formError}>{error}</div>}
    </ProfileDialogShell>
  );
}

// ── 删除档案 ─────────────────────────────────────────────────
export function ProfileDeleteDialog({
  profile: p,
  onClose,
  onDeleted,
}: {
  profile: ProfileSummary;
  onClose: () => void;
  onDeleted?: (deletedSlug: string) => void;
}) {
  const del = useDeleteProfile();
  const profileDisplay = useProfileDisplayResolver();
  const displayTitle = profileDisplay.format(p.name);
  const [error, setError] = useState<string | null>(null);

  const confirm = () => {
    setError(null);
    del.mutate(p.name, {
      onSuccess: () => {
        removeProfileCustomLabel(p.name);
        onDeleted?.(p.name);
        onClose();
      },
      onError: (err) => setError(errText(err)),
    });
  };

  return (
    <ProfileDialogShell
      open
      title="删除档案"
      titleSub={displayTitle}
      busy={del.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={del.isPending}>
            取消
          </Button>
          <Button variant="solid" tone="danger" onClick={confirm} loading={del.isPending}>
            确认删除
          </Button>
        </>
      }
    >
      <p className={s.deleteWarn}>
        将<span className={s.deleteWarnStrong}>永久删除</span>档案 <strong>{displayTitle}</strong> 的整个文件夹，
        包括配置、密钥、人格、对话、技能、记忆等所有数据，<strong>删除后无法恢复</strong>。
      </p>
      {p.gateway_running && (
        <p className={s.deleteWarn}>
          这个档案的网关正在运行，删除时会一起停止。
        </p>
      )}
      {error && <div className={s.formError}>{error}</div>}
    </ProfileDialogShell>
  );
}
