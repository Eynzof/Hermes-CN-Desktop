import { forwardRef, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useAtomValue } from "jotai";
import { Button } from "@hermes/shared-ui";
import { ArrowUp, AtSign, Square } from "lucide-react";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import { composerSubmitShortcutHint, shouldSubmitComposerKey } from "@/lib/composer-submit-shortcut";
import {
  activeMentionQuery,
  filterMentionTargets,
  insertMention,
  type MentionTarget,
} from "@/lib/group-chat/mentions";
import { MemberAvatar } from "./member-avatar";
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
  /** 群里有成员在回复：显示停止按钮。 */
  working: boolean;
  stopping: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSend: () => void;
  onStop: () => void;
}

/** 去掉开头的 `@handle `。 */
function stripMention(text: string, handle: string): string {
  const prefix = `@${handle} `;
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

const EVERYONE: MentionTarget = { handle: "all", label: "所有人" };

export const GroupComposer = forwardRef<GroupComposerHandle, GroupComposerProps>(function GroupComposer(
  { value, onChange, targets, sending, working, stopping, disabled, disabledReason, onSend, onStop },
  ref,
) {
  const shortcut = useAtomValue(composerSubmitShortcutAtom);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);

  const query = activeMentionQuery(value, caret);
  const options = useMemo(
    () => (query ? filterMentionTargets([...targets, EVERYONE], query.query) : []),
    [query, targets],
  );
  const popoverOpen = !!query && options.length > 0 && dismissedAt !== query.start;
  const canSend = !disabled && !sending && value.trim().length > 0;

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
    <div className={s.composer} data-disabled={disabled || undefined}>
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
              <MemberAvatar name={target.label} seed={target.handle === "all" ? "all" : target.handle} size={20} />
              <span className={s.mentionLabel}>{target.label}</span>
              <span className={s.mentionHandle}>@{target.handle}</span>
            </li>
          ))}
        </ul>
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
        onKeyUp={syncCaret}
        onClick={syncCaret}
        onSelect={syncCaret}
      />
      <div className={s.footer}>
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
        <span className={s.hint}>{composerSubmitShortcutHint(shortcut)}</span>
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
          aria-label="发送"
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
