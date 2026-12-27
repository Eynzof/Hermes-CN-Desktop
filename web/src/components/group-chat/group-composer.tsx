import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type Dispatch,
  type DragEvent,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import { useAtomValue } from "jotai";
import { Button } from "@hermes/shared-ui";
import { ArrowUp, AtSign, ImagePlus, Plus, Square, Users } from "lucide-react";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import { composerSubmitShortcutHint, shouldSubmitComposerKey } from "@/lib/composer-submit-shortcut";
import {
  activeMentionQuery,
  filterMentionTargets,
  insertMention,
  type MentionTarget,
} from "@/lib/group-chat/mentions";
import { fileFromDesktopPath, groupAttachmentProblem } from "@/lib/group-chat/attachments";
import {
  handleComposerPaste,
  insertTextAtSelection,
  readClipboardImageAsFile,
} from "@/lib/clipboard-image";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import {
  AttachmentTray,
  attachmentIdentity,
  createFileAttachment,
  isAttachmentBusy,
  revokeAttachmentPreview,
  uniquePaths,
} from "@/components/chat/goose-composer-attachments";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import s from "./group-composer.module.css";

export interface GroupComposerHandle {
  /** 在输入框开头 @ 某个成员并聚焦（回复按钮用）。 */
  mention: (handle: string, replacing?: string) => void;
  /** 去掉开头的 @某人（取消回复时用）；开头不是它就不动。 */
  unmention: (handle: string) => void;
  focus: () => void;
}

interface GroupComposerProps {
  value: string;
  onChange: (value: string) => void;
  targets: readonly MentionTarget[];
  sending: boolean;
  /** 群里有成员在回复：显示停止按钮；这时发的消息排在当前讨论后面。 */
  working: boolean;
  stopping: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSend: () => void;
  onStop: () => void;
  /** 输入框里待发的附件（上传状态由发送方更新）。不传就不能加附件（内核不支持时）。 */
  attachments?: ComposerAttachment[];
  onAttachmentsChange?: Dispatch<SetStateAction<ComposerAttachment[]>>;
}

function hasFiles(event: DragEvent<HTMLDivElement>): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function messageFromError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "没能读取附件";
}

/** 去掉开头的 `@handle `。 */
function stripMention(text: string, handle: string): string {
  const prefix = `@${handle} `;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

const EVERYONE: MentionTarget = { handle: "all", label: "所有人" };

export const GroupComposer = forwardRef<GroupComposerHandle, GroupComposerProps>(function GroupComposer(
  {
    value,
    onChange,
    targets,
    sending,
    working,
    stopping,
    disabled,
    disabledReason,
    onSend,
    onStop,
    attachments = [],
    onAttachmentsChange,
  },
  ref,
) {
  const shortcut = useAtomValue(composerSubmitShortcutAtom);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [attachError, setAttachError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const canAttach = !!onAttachmentsChange && !disabled && !sending;
  const attachmentsBusy = attachments.some(isAttachmentBusy);

  // 和普通对话的输入框一样：加进来先排查文件夹、空文件、超限，再去重。
  const addAttachments = useCallback((drafts: ComposerAttachment[]) => {
    if (!drafts.length || !onAttachmentsChange) return;
    const problem = groupAttachmentProblem(attachments, drafts);
    if (problem) {
      drafts.forEach(revokeAttachmentPreview);
      setAttachError(problem);
      return;
    }
    setAttachError("");
    onAttachmentsChange((current) => {
      const seen = new Set(current.map(attachmentIdentity));
      const fresh = drafts.filter((draft) => {
        const identity = attachmentIdentity(draft);
        if (seen.has(identity)) {
          revokeAttachmentPreview(draft);
          return false;
        }
        seen.add(identity);
        return true;
      });
      return fresh.length ? [...current, ...fresh] : current;
    });
  }, [attachments, onAttachmentsChange]);
  const addFiles = useCallback(
    (files: File[] | FileList) => addAttachments(Array.from(files).map((file, index) => createFileAttachment(file, index))),
    [addAttachments],
  );
  // 桌面端给的是路径：先读成文件（这样加的时候就知道大小），读不了的说清楚原因。
  const addPaths = useCallback(async (paths: string[]) => {
    const files: File[] = [];
    const problems: string[] = [];
    for (const path of uniquePaths(paths)) {
      try {
        files.push(await fileFromDesktopPath(path));
      } catch (error) {
        problems.push(messageFromError(error));
      }
    }
    if (files.length) addFiles(files);
    if (problems.length) setAttachError(problems.slice(0, 2).join("；"));
  }, [addFiles]);
  const removeAttachment = (id: string) => {
    // 正在上传或发送时不能移除：这一批已经在发了。
    if (!canAttach) return;
    onAttachmentsChange?.((current) => {
      const gone = current.find((item) => item.id === id);
      if (gone) revokeAttachmentPreview(gone);
      return current.filter((item) => item.id !== id);
    });
    setAttachError("");
  };

  const pickFiles = async () => {
    if (!canAttach) return;
    setAttachError("");
    try {
      if (window.hermesDesktop?.pickFiles) {
        const result = await window.hermesDesktop.pickFiles();
        if (!result.canceled) await addPaths(result.paths);
        return;
      }
      fileInput.current?.click();
    } catch (error) {
      setAttachError(messageFromError(error));
    }
  };

  const attachClipboardImage = async () => {
    if (!canAttach) return;
    setAttachError("");
    try {
      const file = await readClipboardImageAsFile();
      if (!file) {
        setAttachError("剪贴板里没有图片。");
        return;
      }
      addFiles([file]);
    } catch (error) {
      setAttachError(messageFromError(error));
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!canAttach) return;
    const el = textarea.current;
    const pasteStart = el?.selectionStart ?? value.length;
    const pasteEnd = el?.selectionEnd ?? value.length;
    const expectedValue = el?.value ?? value;
    handleComposerPaste(event, {
      onFiles: addFiles,
      onPaths: addPaths,
      onFallbackText: (rawText) => {
        const target = textarea.current;
        const current = target?.value ?? expectedValue;
        const start = current === expectedValue ? pasteStart : (target?.selectionStart ?? current.length);
        const end = current === expectedValue ? pasteEnd : (target?.selectionEnd ?? current.length);
        const next = insertTextAtSelection(current, start, end, rawText);
        setText(next.text, next.cursor);
      },
    });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragActive(false);
    // 拖进来的是文字（不是文件）时照常放进输入框。
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (!canAttach) return;
    const paths = Array.from(event.dataTransfer.files).flatMap((file) => {
      const path = (file as File & { path?: string }).path;
      return path ? [path] : [];
    });
    if (paths.length) void addPaths(paths);
    else if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
  };

  // 桌面端把拖进窗口的文件以路径的形式交过来。
  useEffect(() => {
    const onFileDrop = window.hermesDesktop?.onFileDrop;
    if (!onFileDrop || !canAttach) return;
    return onFileDrop((payload) => {
      if (payload.phase === "enter" || payload.phase === "over") setDragActive(true);
      else setDragActive(false);
      if (payload.phase === "drop") {
        if (payload.paths.length) void addPaths(payload.paths);
        else setAttachError("没能读取拖进来的文件，请点 + 添加附件。");
      }
    });
  }, [addPaths, canAttach]);

  const query = activeMentionQuery(value, caret);
  const options = useMemo(
    () => (query ? filterMentionTargets([...targets, EVERYONE], query.query) : []),
    [query, targets],
  );
  const popoverOpen = !!query && options.length > 0 && dismissedAt !== query.start;
  const canSend = !disabled && !sending && !attachmentsBusy && (value.trim().length > 0 || attachments.length > 0);

  const setText = (text: string, nextCaret: number) => {
    onChange(text);
    setCaret(nextCaret);
    requestAnimationFrame(() => {
      const el = textarea.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const pick = (target: MentionTarget) => {
    if (!query) return;
    const next = insertMention(value, query.start, caret, target.handle);
    setHighlight(0);
    setText(next.text, next.caret);
  };

  useImperativeHandle(ref, () => ({
    mention: (handle: string, replacing?: string) => {
      const prefix = `@${handle} `;
      const rest = stripMention(replacing && replacing !== handle ? stripMention(value, replacing) : value, handle);
      setText(prefix + rest, prefix.length + rest.length);
    },
    unmention: (handle: string) => {
      const rest = stripMention(value, handle);
      if (rest !== value) setText(rest, rest.length);
    },
    focus: () => textarea.current?.focus(),
  }));

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (popoverOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((current) => (current + delta + options.length) % options.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.nativeEvent.isComposing) {
        event.preventDefault();
        pick(options[Math.min(highlight, options.length - 1)]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedAt(query!.start);
        return;
      }
    }
    if (
      shouldSubmitComposerKey(
        {
          key: event.key,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          isComposing: event.nativeEvent.isComposing,
        },
        shortcut,
      )
    ) {
      event.preventDefault();
      if (canSend) onSend();
    }
  };

  const syncCaret = () => setCaret(textarea.current?.selectionStart ?? value.length);

  return (
    <div
      className={s.composer}
      data-disabled={disabled || undefined}
      data-drag-active={dragActive || undefined}
      onDragOver={(event) => {
        if (!canAttach || !hasFiles(event)) return;
        event.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
      }}
      onDrop={onDrop}
    >
      {onAttachmentsChange ? (
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          aria-label="选择附件"
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            if (canAttach && event.target.files) addFiles(event.target.files);
            event.target.value = "";
          }}
        />
      ) : null}
      {dragActive ? <div className={s.dropOverlay}>松开即可添加为附件</div> : null}
      {popoverOpen ? (
        <ul className={s.mentionMenu} role="listbox" aria-label="选择要 @ 的成员">
          {options.map((target, index) => (
            <li
              key={target.handle}
              role="option"
              aria-selected={index === highlight}
              className={s.mentionOption}
              data-active={index === highlight || undefined}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(target);
              }}
              onMouseEnter={() => setHighlight(index)}
            >
              {target.profile ? (
                <ProfileAvatar profile={target.profile} size={20} />
              ) : (
                <span className={s.mentionEveryone} aria-hidden="true">
                  <Users size={12} />
                </span>
              )}
              <span className={s.mentionLabel}>{target.label}</span>
              <span className={s.mentionHandle}>@{target.handle}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {attachments.length ? (
        // 正在上传或发送时整排附件不能动（fieldset 一并禁用里面的移除按钮）。
        <fieldset className={s.tray} data-testid="group-attachment-tray" disabled={!canAttach}>
          <AttachmentTray attachments={attachments} onRemove={removeAttachment} />
        </fieldset>
      ) : null}
      <textarea
        ref={textarea}
        className={s.input}
        value={value}
        rows={2}
        disabled={disabled}
        placeholder={disabled ? disabledReason : "说点什么…  输入 @ 可以点名某个成员回答"}
        aria-label="群聊消息"
        onChange={(event) => {
          onChange(event.target.value);
          setCaret(event.target.selectionStart ?? event.target.value.length);
          setHighlight(0);
          setDismissedAt(null);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onKeyUp={syncCaret}
        onClick={syncCaret}
        onSelect={syncCaret}
      />
      {attachError ? (
        <div className={s.attachError} role="status">
          {attachError}
        </div>
      ) : null}
      <div className={s.footer}>
        {onAttachmentsChange ? (
          <>
            <button
              type="button"
              className={s.mentionButton}
              disabled={!canAttach}
              title="添加附件"
              aria-label="添加附件"
              onClick={() => void pickFiles()}
            >
              <Plus size={16} />
            </button>
            <button
              type="button"
              className={s.mentionButton}
              disabled={!canAttach}
              title="添加剪贴板图片"
              aria-label="添加剪贴板图片"
              onClick={() => void attachClipboardImage()}
            >
              <ImagePlus size={16} />
            </button>
          </>
        ) : null}
        <button
          type="button"
          className={s.mentionButton}
          disabled={disabled}
          title="@ 成员"
          aria-label="@ 成员"
          onClick={() => {
            const el = textarea.current;
            const at = el?.selectionStart ?? value.length;
            const needsSpace = at > 0 && !/\s$/.test(value.slice(0, at));
            const insert = `${needsSpace ? " " : ""}@`;
            setText(value.slice(0, at) + insert + value.slice(at), at + insert.length);
          }}
        >
          <AtSign size={16} />
        </button>
        <span className={s.hint}>
          {working ? "成员正在回答，现在发的消息会排在后面 · " : ""}
          {composerSubmitShortcutHint(shortcut)}
        </span>
        {working ? (
          <Button
            size="sm"
            variant="outline"
            tone="danger"
            leadingIcon={<Square size={12} />}
            loading={stopping}
            disabled={stopping}
            onClick={onStop}
          >
            停止
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="solid"
          tone="accent"
          iconOnly
          aria-label={working ? "排队发送" : "发送"}
          title={working ? "排队发送：成员回答完前面的消息，接着回答这条" : "发送"}
          loading={sending}
          disabled={!canSend}
          onClick={onSend}
        >
          <ArrowUp size={16} />
        </Button>
      </div>
    </div>
  );
});
