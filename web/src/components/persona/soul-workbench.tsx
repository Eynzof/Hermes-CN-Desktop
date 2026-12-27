import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ChatBookmarkIcon,
  ChatUndoIcon,
  CtrlCloseIcon,
  DocBundleIcon,
  NavHistoryIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import type { SoulEditor } from "@/hooks/use-soul-editor";
import { SOUL_CHAR_LIMIT } from "@/hooks/use-soul";
import { formatChars, formatSoulTime, isMacLike } from "@/lib/soul-format";
import { SOUL_SOURCE_LABELS, type SoulPresetMeta, type SoulVersionMeta } from "@/lib/soul-store";
import {
  SoulConfirmDialog,
  SoulContentDialog,
  SoulPresetNameDialog,
  type ConfirmRequest,
  type PresetNameRequest,
} from "./soul-dialogs";
import { SoulHistoryPanel, SoulPresetsPanel } from "./soul-side-panels";
import s from "./soul-workbench.module.css";

export const SOUL_EDITOR_TITLE = "核心人格 · SOUL.md";
export const DISCARD_EDITS_WARNING = "编辑器里还有没保存的改动，继续的话这些改动会被丢弃。";

type SideTab = "presets" | "history";

type Viewing =
  | { kind: "version"; meta: SoulVersionMeta }
  | { kind: "preset"; meta: SoulPresetMeta }
  | { kind: "draft" }
  | { kind: "conflict" };

export function SoulStatusPill({ editor }: { editor: Pick<SoulEditor, "pendingDraft" | "conflict" | "busy" | "dirty"> }) {
  const { pendingDraft, conflict, busy, dirty } = editor;
  const [tone, label] = pendingDraft
    ? (["info", "有草稿待处理"] as const)
    : conflict
      ? (["warn", "外部有修改"] as const)
      : busy === "save"
        ? (["info", "正在保存…"] as const)
        : dirty
          ? (["warn", "未保存"] as const)
          : (["ok", "已保存"] as const);
  return (
    <span className={s.statusPill} data-tone={tone} role="status">
      {label}
    </span>
  );
}

export function SoulWorkbench({
  editor,
  layout = "page",
}: {
  editor: SoulEditor;
  /** dialog：放在档案页的大弹窗里，编辑区撑满可用高度。 */
  layout?: "page" | "dialog";
}) {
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

  const [sideTab, setSideTab] = useState<SideTab>("presets");
  const [note, setNote] = useState("");
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [naming, setNaming] = useState<PresetNameRequest | null>(null);

  const currentHash = baseline?.hash ?? null;
  const savedContent = baseline?.content ?? "";
  const over = text.length > SOUL_CHAR_LIMIT;
  const canSave = dirty && !conflict && !pendingDraft && busy === null;
  const shortcut = isMacLike() ? "⌘S" : "Ctrl+S";

  const handleSave = async () => {
    const result = await editor.save(note);
    if (result === "saved") setNote("");
  };

  // ⌘S / Ctrl+S：只在本编辑器挂载时生效，顺手拦住浏览器的「保存网页」。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      void handleSave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** 有未保存改动时先确认，再执行会替换编辑器内容的动作。 */
  const guardDirty = (title: string, confirmLabel: string, action: () => Promise<unknown>) => {
    if (!dirty) {
      void action().catch(() => undefined);
      return;
    }
    setConfirm({ title, description: DISCARD_EDITS_WARNING, confirmLabel, onConfirm: action });
  };

  const switchPreset = (preset: SoulPresetMeta) => {
    guardDirty(`切换到「${preset.name}」？`, "丢弃改动并切换", async () => {
      const content = await store.readPreset(preset.id);
      if (content === null) {
        setNotice({ tone: "error", text: "这个预设的内容找不到了，可能已被手动删除。" });
        return;
      }
      await editor.applyContent(content, "preset", preset.name, `已切换到预设「${preset.name}」，新开的对话会使用它。`);
      setViewing(null);
    });
  };

  const restoreVersion = (version: SoulVersionMeta, content: string) => {
    const when = formatSoulTime(version.createdAt);
    guardDirty("恢复这个版本？", "丢弃改动并恢复", async () => {
      await editor.applyContent(content, "restore", `恢复自 ${when} 的版本`, `已恢复 ${when} 的版本。当前内容也已留在历史里。`);
      setViewing(null);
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

  // ── 查看弹窗的数据 ──
  const versionId = viewing?.kind === "version" ? viewing.meta.id : viewing?.kind === "preset" ? viewing.meta.id : null;
  const entryQuery = useQuery({
    queryKey: ["soul-entry", profile, viewing?.kind, versionId],
    enabled: versionId !== null,
    queryFn: () =>
      viewing?.kind === "preset" ? store.readPreset(versionId as string) : store.readVersion(versionId as string),
    staleTime: Infinity,
  });

  const viewingDialog = useMemo(() => {
    if (!viewing) return null;
    if (viewing.kind === "draft" && pendingDraft) {
      return {
        eyebrow: "未保存的草稿",
        title: `草稿 · ${formatSoulTime(pendingDraft.updatedAt)}`,
        meta: formatChars(pendingDraft.content.length),
        content: pendingDraft.content,
        compareTo: savedContent,
        compareLabel: "当前 SOUL.md",
        contentLabel: "草稿",
        actions: (
          <>
            <Button type="button" variant="outline" onClick={() => { editor.discardDraft(); setViewing(null); }}>
              丢弃草稿
            </Button>
            <Button type="button" variant="solid" tone="accent" onClick={() => { editor.restoreDraft(); setViewing(null); }}>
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
        title: "外部版本和你的改动",
        meta: "− 是磁盘上的新内容，+ 是编辑器里你的版本",
        content: text,
        compareTo: theirs,
        compareLabel: "外部版本",
        contentLabel: "你的改动",
        actions: (
          <>
            <Button type="button" variant="outline" onClick={() => { editor.resolveConflict("theirs"); setViewing(null); }}>
              载入外部版本
            </Button>
            <Button type="button" variant="solid" tone="accent" onClick={() => { editor.resolveConflict("mine"); setViewing(null); }}>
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
        compareLabel: "当前 SOUL.md",
        contentLabel: "这个版本",
        actions: (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={content === null}
              leadingIcon={<ChatBookmarkIcon size={16} />}
              onClick={() => content !== null && openCreatePreset(content, `保存这个版本的内容（${formatChars(content.length)}）。`)}
            >
              存为预设
            </Button>
            <Button
              type="button"
              variant="solid"
              tone="accent"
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
        eyebrow: meta.origin?.kind === "market" ? "预设 · 来自人格市场" : "预设",
        title: meta.name,
        meta: `${formatChars(meta.chars)} · ${formatSoulTime(meta.updatedAt)}更新`,
        content,
        compareTo: savedContent,
        compareLabel: "当前 SOUL.md",
        contentLabel: "这个预设",
        actions: (
          <Button
            type="button"
            variant="solid"
            tone="accent"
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

  // 草稿或冲突在弹窗打开期间被处理掉了，就关掉对应弹窗。
  useEffect(() => {
    if (viewing?.kind === "draft" && !pendingDraft) setViewing(null);
    if (viewing?.kind === "conflict" && !conflict) setViewing(null);
  }, [viewing, pendingDraft, conflict]);

  return (
    <div className={s.workbench} data-layout={layout}>
      <section className={s.editorPanel} aria-label={SOUL_EDITOR_TITLE}>
        <header className={s.editorHead}>
          <div className={s.editorTitle}>
            <strong>{SOUL_EDITOR_TITLE}</strong>
            <span>
              {exists
                ? "Hermes 的身份、判断方式和说话风格都写在这里。保存后，新开的对话生效。"
                : "当前档案还没有 SOUL.md，第一次保存时会自动创建。"}
            </span>
          </div>
          <div className={s.headActions}>
            <SoulStatusPill editor={editor} />
            {dirty && !pendingDraft && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                leadingIcon={<ChatUndoIcon size={16} />}
                onClick={() =>
                  setConfirm({
                    title: "撤销所有改动？",
                    description: "编辑器会回到上次保存的内容，这些改动不会保留。",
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
                    ? `保存编辑器里的内容（${formatChars(text.length)}，包括还没保存的改动）。`
                    : `保存当前人格（${formatChars(text.length)}）。`,
                )
              }
            >
              存为预设
            </Button>
          </div>
        </header>

        {pendingDraft && (
          <div className={s.banner} data-tone="info" role="alert">
            <div>
              <strong>有一份没保存的草稿（{formatSoulTime(pendingDraft.updatedAt)}）</strong>
              <span>
                {pendingDraft.baseHash && pendingDraft.baseHash !== currentHash
                  ? "这份草稿之后 SOUL.md 又被改过，恢复后保存会覆盖现在的内容（现在的内容会留在历史版本里）。"
                  : "上次离开前没来得及保存。要接着改，还是丢掉它？"}
              </span>
            </div>
            <div className={s.bannerActions}>
              <Button type="button" variant="ghost" size="sm" onClick={() => setViewing({ kind: "draft" })}>
                看看改了什么
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={editor.discardDraft}>
                丢弃
              </Button>
              <Button type="button" variant="solid" tone="accent" size="sm" onClick={editor.restoreDraft}>
                恢复草稿
              </Button>
            </div>
          </div>
        )}

        {conflict && (
          <div className={s.banner} data-tone="warn" role="alert">
            <div>
              <strong>SOUL.md 在你编辑的时候被别处改了</strong>
              <span>为了不互相覆盖，保存先暂停。外部的新内容已经记入历史版本。</span>
            </div>
            <div className={s.bannerActions}>
              <Button type="button" variant="ghost" size="sm" onClick={() => setViewing({ kind: "conflict" })}>
                对比差异
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => editor.resolveConflict("theirs")}>
                载入外部版本
              </Button>
              <Button type="button" variant="solid" tone="accent" size="sm" onClick={() => editor.resolveConflict("mine")}>
                保留我的改动
              </Button>
            </div>
          </div>
        )}

        {notice && (
          <div className={s.banner} data-tone={notice.tone} data-compact="true" role="status">
            <span>{notice.text}</span>
            <button type="button" className={s.iconButton} aria-label="关闭提示" onClick={() => setNotice(null)}>
              <CtrlCloseIcon size={16} />
            </button>
          </div>
        )}

        <div className={s.editorBody}>
          <textarea
            className={s.textarea}
            value={pendingDraft ? savedContent : text}
            readOnly={Boolean(pendingDraft)}
            data-locked={pendingDraft ? "true" : undefined}
            onChange={(event) => setText(event.target.value)}
            placeholder={"# 人格\n你是一个务实、直接、有判断力的助手……"}
            spellCheck={false}
            aria-label="SOUL.md 内容"
          />
        </div>

        <footer className={s.footer}>
          <span className={s.count} data-over={over ? "true" : undefined}>
            {text.length.toLocaleString()} / {SOUL_CHAR_LIMIT.toLocaleString()} 字符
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
            placeholder="给这次修改写个备注（可选）"
            aria-label="版本备注"
          />
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            onClick={() => void handleSave()}
            loading={busy === "save"}
            disabled={!canSave}
            title={`保存（${shortcut}）`}
          >
            保存人格
            <kbd className={s.kbd}>{shortcut}</kbd>
          </Button>
        </footer>
      </section>

      <aside className={s.side} aria-label="预设与历史版本">
        <div className={s.sideTabs} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={sideTab === "presets"}
            data-active={sideTab === "presets" ? "true" : undefined}
            onClick={() => setSideTab("presets")}
          >
            <DocBundleIcon size={16} /> 预设 <span className={s.tabCount}>{presets.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sideTab === "history"}
            data-active={sideTab === "history" ? "true" : undefined}
            onClick={() => setSideTab("history")}
          >
            <NavHistoryIcon size={16} /> 历史版本 <span className={s.tabCount}>{versions.length}</span>
          </button>
        </div>

        {editor.indexQuery.isError ? (
          <div className={s.sideEmpty} data-tone="error">
            读取预设和历史版本失败：
            {editor.indexQuery.error instanceof Error ? editor.indexQuery.error.message : String(editor.indexQuery.error)}
          </div>
        ) : sideTab === "presets" ? (
          <SoulPresetsPanel
            presets={presets}
            currentHash={currentHash}
            busy={busy !== null}
            onCreate={() =>
              openCreatePreset(text, `保存编辑器里的内容（${formatChars(text.length)}）。`)
            }
            onSwitch={switchPreset}
            onView={(meta) => setViewing({ kind: "preset", meta })}
            onOverwrite={(preset) =>
              setConfirm({
                title: `更新「${preset.name}」？`,
                description: `预设内容会换成编辑器里现在的内容（${formatChars(text.length)}），原来的预设内容不会保留。`,
                confirmLabel: "更新预设",
                onConfirm: () =>
                  editor.presetAction(() => store.updatePresetContent(preset.id, text), `预设「${preset.name}」已更新。`),
              })
            }
            onRename={(preset) =>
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
            onDuplicate={(preset) =>
              void editor.presetAction(() => store.duplicatePreset(preset.id), `已复制「${preset.name}」。`)
            }
            onDelete={(preset) =>
              setConfirm({
                title: `删除「${preset.name}」？`,
                description: "删除后无法恢复。如果它正在使用，SOUL.md 不受影响。",
                confirmLabel: "删除预设",
                tone: "danger",
                onConfirm: () => editor.presetAction(() => store.deletePreset(preset.id), `已删除「${preset.name}」。`),
              })
            }
          />
        ) : (
          <SoulHistoryPanel
            versions={versions}
            currentHash={currentHash}
            onOpen={(meta) => setViewing({ kind: "version", meta })}
          />
        )}

        {store.backendKind === "local" && (
          <p className={s.sideFoot}>预设和历史版本暂存在这个窗口的本地存储里，没有写进档案目录。</p>
        )}
      </aside>

      <SoulContentDialog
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
