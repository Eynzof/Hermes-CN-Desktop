import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChatBookmarkIcon,
  ChatUndoIcon,
  CtrlArrowLeftIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import { Alert, Badge, Button } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  SoulConfirmDialog,
  SoulPresetNameDialog,
  type ConfirmRequest,
  type PresetNameRequest,
} from "@/components/persona/soul-dialogs";
import type { SoulEditor } from "@/hooks/use-soul-editor";
import { SOUL_CHAR_LIMIT } from "@/hooks/use-soul";
import { formatChars, formatSoulTime, isMacLike } from "@/lib/soul-format";
import { resolveSoulStatusBadge, sanitizeSoulCopy } from "@/lib/soul-persona-identity";
import { SOUL_SOURCE_LABELS, type SoulPresetMeta, type SoulVersionMeta } from "@/lib/soul-store";
import { SoulDiffDialog, SoulEditorSide, type SoulEditorSideTab } from "./soul-editor-side";
import s from "./soul-editor-panel.module.css";

const DISCARD_EDITS_WARNING = "编辑器里还有未保存改动，继续操作会丢弃这些改动。";

type Viewing =
  | { kind: "version"; meta: SoulVersionMeta }
  | { kind: "preset"; meta: SoulPresetMeta }
  | { kind: "draft" }
  | { kind: "conflict" };

interface SoulEditorPanelProps {
  editor: SoulEditor;
  personaTitle: string;
  initialSideTab?: SoulEditorSideTab;
  onBack(): void;
}

export function SoulEditorPanel({
  editor,
  personaTitle,
  initialSideTab = "presets",
  onBack,
}: SoulEditorPanelProps) {
  const {
    profile,
    store,
    index,
    exists,
    baseline,
    text,
    setText,
    dirty,
    pendingDraft,
    conflict,
    notice,
    setNotice,
    busy,
  } = editor;

  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [sideTab, setSideTab] = useState<SoulEditorSideTab>(initialSideTab);
  const [note, setNote] = useState("");
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [naming, setNaming] = useState<PresetNameRequest | null>(null);

  useEffect(() => {
    setSideTab(initialSideTab);
  }, [initialSideTab]);

  const currentHash = baseline?.hash ?? null;
  const savedContent = baseline?.content ?? "";
  const displayedText = pendingDraft ? savedContent : text;
  const over = text.length > SOUL_CHAR_LIMIT;
  const canSave = dirty && !conflict && !pendingDraft && busy === null;
  const shortcut = isMacLike() ? "⌘S" : "Ctrl+S";
  const statusBadge = resolveSoulStatusBadge(editor, false);

  const handleSave = async () => {
    const result = await editor.save(note);
    if (result === "saved") setNote("");
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      void handleSave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const guardDirty = (title: string, confirmLabel: string, action: () => Promise<unknown>) => {
    if (!dirty && !pendingDraft) {
      void action().catch(() => undefined);
      return;
    }
    const description = pendingDraft
      ? "当前有一份未处理草稿或未保存改动，继续操作会丢弃它们。"
      : DISCARD_EDITS_WARNING;
    setConfirm({ title, description, confirmLabel, onConfirm: action });
  };

  const switchPreset = (preset: SoulPresetMeta) => {
    const hadPendingDraft = Boolean(pendingDraft);
    guardDirty(`切换到「${preset.name}」？`, "丢弃并切换", async () => {
      const content = await store.readPreset(preset.id);
      if (content === null) {
        setNotice({ tone: "error", text: "找不到该预设内容，可能已被删除。" });
        return;
      }
      const saved = await editor.applyContent(
        content,
        "preset",
        preset.name,
        `已切换到预设「${preset.name}」。`,
      );
      if (saved) {
        if (hadPendingDraft) editor.discardDraft();
        setViewing(null);
      }
    });
  };

  const restoreVersion = (version: SoulVersionMeta, content: string) => {
    const when = formatSoulTime(version.createdAt);
    const hadPendingDraft = Boolean(pendingDraft);
    guardDirty("恢复这个版本？", "丢弃并恢复", async () => {
      const saved = await editor.applyContent(
        content,
        "restore",
        `恢复自 ${when} 的版本`,
        `已恢复 ${when} 的版本。`,
      );
      if (saved) {
        if (hadPendingDraft) editor.discardDraft();
        setViewing(null);
      }
    });
  };

  const openCreatePreset = (content: string, hint: string) => {
    setNaming({
      title: "存为预设",
      hint,
      initialName: "",
      confirmLabel: "保存预设",
      onSubmit: (name) => editor.createPreset(name, content),
    });
  };

  const presets = index?.presets ?? [];
  const versions = index?.versions ?? [];

  const entryId =
    viewing?.kind === "version" || viewing?.kind === "preset" ? viewing.meta.id : null;
  const entryQuery = useQuery({
    queryKey: ["soul-entry", profile, viewing?.kind, entryId],
    enabled: entryId !== null,
    queryFn: () =>
      viewing?.kind === "preset"
        ? store.readPreset(entryId as string)
        : store.readVersion(entryId as string),
    staleTime: Infinity,
  });

  const viewingDialog = useMemo(() => {
    if (!viewing) return null;
    if (viewing.kind === "draft" && pendingDraft) {
      return {
        eyebrow: "未保存草稿",
        title: `草稿 · ${formatSoulTime(pendingDraft.updatedAt)}`,
        meta: formatChars(pendingDraft.content.length),
        content: pendingDraft.content,
        compareTo: savedContent,
        compareLabel: "当前人格",
        contentLabel: "草稿",
        actions: (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => { editor.discardDraft(); setViewing(null); }}>
              丢弃草稿
            </Button>
            <Button type="button" variant="solid" tone="accent" size="sm" onClick={() => { editor.restoreDraft(); setViewing(null); }}>
              恢复草稿
            </Button>
          </>
        ),
      };
    }
    if (viewing.kind === "conflict" && conflict) {
      const theirs = conflict.exists ? conflict.content : "";
      return {
        eyebrow: "外部修改",
        title: "外部版本与你的改动",
        meta: "− 是外部新内容，+ 是当前编辑内容",
        content: text,
        compareTo: theirs,
        compareLabel: "外部版本",
        contentLabel: "你的改动",
        actions: (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => { editor.resolveConflict("theirs"); setViewing(null); }}>
              载入外部版本
            </Button>
            <Button type="button" variant="solid" tone="accent" size="sm" onClick={() => { editor.resolveConflict("mine"); setViewing(null); }}>
              保留我的改动
            </Button>
          </>
        ),
      };
    }
    if (viewing.kind === "version") {
      const meta = viewing.meta;
      const content = entryQuery.data ?? null;
      const isCurrent = meta.hash === currentHash;
      return {
        eyebrow: SOUL_SOURCE_LABELS[meta.source],
        title: `版本 · ${formatSoulTime(meta.createdAt)}`,
        meta: [formatChars(meta.chars), meta.note].filter(Boolean).join(" · "),
        content,
        compareTo: savedContent,
        compareLabel: "当前人格",
        contentLabel: "该版本",
        actions: (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={content === null}
              leadingIcon={<ChatBookmarkIcon size={16} />}
              onClick={() => content !== null && openCreatePreset(content, `保存该版本内容（${formatChars(content.length)}）。`)}
            >
              存为预设
            </Button>
            <Button
              type="button"
              variant="solid"
              tone="accent"
              size="sm"
              disabled={content === null || isCurrent || busy !== null}
              loading={busy === "apply"}
              onClick={() => content !== null && restoreVersion(meta, content)}
            >
              {isCurrent ? "已是当前内容" : "恢复这个版本"}
            </Button>
          </>
        ),
      };
    }
    if (viewing.kind === "preset") {
      const meta = viewing.meta;
      const content = entryQuery.data ?? null;
      const isCurrent = meta.hash === currentHash;
      return {
        eyebrow: meta.origin?.kind === "market" ? "预设 · 人格库" : "预设",
        title: meta.name,
        meta: `${formatChars(meta.chars)} · ${formatSoulTime(meta.updatedAt)}更新`,
        content,
        compareTo: savedContent,
        compareLabel: "当前人格",
        contentLabel: "该预设",
        actions: (
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            disabled={isCurrent || busy !== null}
            loading={busy === "apply"}
            onClick={() => switchPreset(meta)}
          >
            {isCurrent ? "正在使用" : "切换到这个预设"}
          </Button>
        ),
      };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing, pendingDraft, conflict, text, entryQuery.data, currentHash, savedContent, busy]);

  useEffect(() => {
    if (viewing?.kind === "draft" && !pendingDraft) setViewing(null);
    if (viewing?.kind === "conflict" && !conflict) setViewing(null);
  }, [viewing, pendingDraft, conflict]);

  const noticeTone =
    notice?.tone === "ok"
      ? "success"
      : notice?.tone === "warn"
        ? "warning"
        : notice?.tone === "error"
          ? "danger"
          : "info";

  return (
    <div className={s.root} data-testid="soul-editor-view">
      <div className={s.topBar}>
        <div className={s.topLeft}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            leadingIcon={<CtrlArrowLeftIcon size={16} />}
            onClick={onBack}
          >
            返回人格库
          </Button>
          <span className={s.divider} aria-hidden="true" />
          <strong className={s.currentTitle}>{personaTitle}</strong>
          {statusBadge && (
            <Badge tone={statusBadge.tone} variant="soft" size="sm" role="status">
              {statusBadge.label}
            </Badge>
          )}
        </div>

        <div className={s.topActions}>
          <div className={s.modeSwitch} role="tablist" aria-label="编辑或预览">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "edit"}
              data-active={mode === "edit" ? "true" : undefined}
              onClick={() => setMode("edit")}
            >
              编辑
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "preview"}
              data-active={mode === "preview" ? "true" : undefined}
              onClick={() => setMode("preview")}
            >
              预览
            </button>
          </div>

          {dirty && !pendingDraft && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              leadingIcon={<ChatUndoIcon size={16} />}
              onClick={() =>
                setConfirm({
                  title: "撤销所有改动？",
                  description: "编辑器会回到上次保存的内容，当前未保存改动不会保留。",
                  confirmLabel: "撤销改动",
                  tone: "danger",
                  onConfirm: () => editor.revert(),
                })
              }
            >
              撤销改动
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            leadingIcon={<ChatBookmarkIcon size={16} />}
            disabled={!text.trim() || Boolean(pendingDraft)}
            onClick={() =>
              openCreatePreset(
                text,
                dirty
                  ? `保存编辑器里的内容（${formatChars(text.length)}，含未保存改动）。`
                  : `保存当前人格（${formatChars(text.length)}）。`,
              )
            }
          >
            存为预设
          </Button>
        </div>
      </div>

      <div className={s.workbench}>
        <section className={s.editorPanel} aria-label="当前人格">
          <header className={s.editorHead}>
            <strong>当前人格</strong>
            <span>
              {exists
                ? "保存后对新对话生效"
                : "写下助手的角色定位与沟通风格，保存后生效"}
            </span>
          </header>

          {pendingDraft && (
            <div className={s.bannerSlot}>
              <Alert
                tone="info"
                size="sm"
                title={`有一份未保存草稿（${formatSoulTime(pendingDraft.updatedAt)}）`}
                actions={
                  <>
                    <Button type="button" variant="ghost" size="xs" onClick={() => setViewing({ kind: "draft" })}>
                      对比差异
                    </Button>
                    <Button type="button" variant="outline" size="xs" onClick={editor.discardDraft}>
                      丢弃
                    </Button>
                    <Button type="button" variant="solid" tone="accent" size="xs" onClick={editor.restoreDraft}>
                      恢复草稿
                    </Button>
                  </>
                }
              >
                {pendingDraft.baseHash && pendingDraft.baseHash !== currentHash
                  ? "草稿保存后人格已有更新；恢复并保存会覆盖当前内容，原版本仍保留在历史中。"
                  : "上次离开前尚未保存，可恢复继续编辑或丢弃。"}
              </Alert>
            </div>
          )}

          {conflict && (
            <div className={s.bannerSlot}>
              <Alert
                tone="warning"
                size="sm"
                title="当前人格在外部被修改"
                actions={
                  <>
                    <Button type="button" variant="ghost" size="xs" onClick={() => setViewing({ kind: "conflict" })}>
                      对比差异
                    </Button>
                    <Button type="button" variant="outline" size="xs" onClick={() => editor.resolveConflict("theirs")}>
                      载入外部版本
                    </Button>
                    <Button type="button" variant="solid" tone="accent" size="xs" onClick={() => editor.resolveConflict("mine")}>
                      保留我的改动
                    </Button>
                  </>
                }
              >
                已暂停保存以避免覆盖，外部版本已自动记入历史。
              </Alert>
            </div>
          )}

          {notice && (
            <div className={s.bannerSlot}>
              <Alert
                tone={noticeTone}
                size="sm"
                layout="inline"
                actions={
                  <button
                    type="button"
                    className={s.iconButton}
                    aria-label="关闭提示"
                    onClick={() => setNotice(null)}
                  >
                    <CtrlCloseIcon size={16} />
                  </button>
                }
              >
                {sanitizeSoulCopy(notice.text)}
              </Alert>
            </div>
          )}

          <div className={s.editorBody}>
            {mode === "edit" ? (
              <textarea
                className={s.textarea}
                value={displayedText}
                readOnly={Boolean(pendingDraft)}
                data-locked={pendingDraft ? "true" : undefined}
                onChange={(event) => setText(event.target.value)}
                placeholder={"# 人格\n你是一个务实、直接、有判断力的助手……"}
                spellCheck={false}
                aria-label="人格内容"
              />
            ) : (
              <div className={s.previewBox} aria-label="人格预览">
                {displayedText.trim() ? (
                  <MarkdownText text={displayedText} />
                ) : (
                  <p className={s.previewEmpty}>暂无内容，切换到编辑模式开始编写。</p>
                )}
              </div>
            )}
          </div>

          <footer className={s.footer}>
            <span className={s.count} data-over={over ? "true" : undefined}>
              {text.length.toLocaleString()} / {SOUL_CHAR_LIMIT.toLocaleString()} 字
              {over ? " · 超出部分在注入时会被截断" : ""}
            </span>
            <input
              className={s.noteInput}
              value={note}
              maxLength={120}
              disabled={!dirty}
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleSave();
                }
              }}
              placeholder="修改备注（可选）"
              aria-label="版本备注"
            />
            <Button
              type="button"
              variant="solid"
              tone="accent"
              size="sm"
              loading={busy === "save"}
              disabled={!canSave}
              title={`保存（${shortcut}）`}
              onClick={() => void handleSave()}
            >
              保存
              <kbd className={s.kbd}>{shortcut}</kbd>
            </Button>
          </footer>
        </section>

        <SoulEditorSide
          activeTab={sideTab}
          onTabChange={setSideTab}
          presets={presets}
          versions={versions}
          currentHash={currentHash}
          busy={busy !== null}
          indexError={
            editor.indexQuery.isError
              ? sanitizeSoulCopy(
                  editor.indexQuery.error instanceof Error
                    ? editor.indexQuery.error.message
                    : String(editor.indexQuery.error),
                )
              : null
          }
          isLocalStore={store.backendKind === "local"}
          onCreatePreset={() =>
            openCreatePreset(text, `保存编辑器里的内容（${formatChars(text.length)}）。`)
          }
          onSwitchPreset={switchPreset}
          onViewPreset={(meta) => setViewing({ kind: "preset", meta })}
          onOverwritePreset={(preset) =>
            setConfirm({
              title: `更新「${preset.name}」？`,
              description: `预设内容会更新为编辑器里的内容（${formatChars(text.length)}），原预设内容不会保留。`,
              confirmLabel: "更新预设",
              onConfirm: () =>
                editor.presetAction(
                  () => store.updatePresetContent(preset.id, text),
                  `预设「${preset.name}」已更新。`,
                ),
            })
          }
          onRenamePreset={(preset) =>
            setNaming({
              title: "重命名预设",
              initialName: preset.name,
              confirmLabel: "保存",
              onSubmit: async (name) => {
                await store.renamePreset(preset.id, name);
                await editor.presetAction(async () => undefined, "预设已重命名。");
              },
            })
          }
          onDuplicatePreset={(preset) =>
            void editor.presetAction(
              () => store.duplicatePreset(preset.id),
              `已复制「${preset.name}」。`,
            )
          }
          onDeletePreset={(preset) =>
            setConfirm({
              title: `删除「${preset.name}」？`,
              description: "删除后无法恢复，不会影响当前正在使用的人格。",
              confirmLabel: "删除预设",
              tone: "danger",
              onConfirm: () =>
                editor.presetAction(
                  () => store.deletePreset(preset.id),
                  `已删除「${preset.name}」。`,
                ),
            })
          }
          onOpenVersion={(meta) => setViewing({ kind: "version", meta })}
        />
      </div>

      <SoulDiffDialog
        open={viewingDialog !== null}
        onClose={() => setViewing(null)}
        eyebrow={viewingDialog?.eyebrow ?? ""}
        title={viewingDialog?.title ?? ""}
        meta={viewingDialog?.meta}
        loading={(viewing?.kind === "version" || viewing?.kind === "preset") && entryQuery.isLoading}
        error={entryQuery.error instanceof Error ? entryQuery.error.message : null}
        content={viewingDialog?.content ?? null}
        compareTo={viewingDialog?.compareTo ?? null}
        compareLabel={viewingDialog?.compareLabel ?? ""}
        contentLabel={viewingDialog?.contentLabel ?? ""}
        actions={viewingDialog?.actions}
      />
      <SoulConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      <SoulPresetNameDialog request={naming} onClose={() => setNaming(null)} />
    </div>
  );
}
