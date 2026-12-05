import { useState, type KeyboardEvent } from "react";
import { MoveHorizontal } from "lucide-react";
import { Popover } from "@hermes/shared-ui";
import { TopBarActionButton } from "@/components/top-bar/top-bar";
import {
  CONVERSATION_WIDTH_OPTIONS,
  type ConversationWidthMode,
} from "@/stores/ui";
import s from "./conversation-width-control.module.css";

interface ConversationWidthControlProps {
  value: ConversationWidthMode;
  onChange: (value: ConversationWidthMode) => void;
}

export function ConversationWidthControl({ value, onChange }: ConversationWidthControlProps) {
  const activeIndex = Math.max(
    0,
    CONVERSATION_WIDTH_OPTIONS.findIndex((option) => option.value === value),
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let nextIndex: number | null = null;
    const lastIndex = CONVERSATION_WIDTH_OPTIONS.length - 1;

    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = activeIndex <= 0 ? lastIndex : activeIndex - 1;
    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = activeIndex >= lastIndex ? 0 : activeIndex + 1;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = lastIndex;
    }

    if (nextIndex === null) return;

    event.preventDefault();
    const next = CONVERSATION_WIDTH_OPTIONS[nextIndex]?.value;
    if (!next) return;
    onChange(next);

    const root = event.currentTarget;
    const focusNext = () => {
      root
        .querySelector<HTMLButtonElement>(`button[data-width-value="${next}"]`)
        ?.focus();
    };
    if (typeof window === "undefined") {
      focusNext();
    } else {
      window.requestAnimationFrame(focusNext);
    }
  };

  return (
    <div className={s.control} role="radiogroup" aria-label="对话宽度" onKeyDown={handleKeyDown}>
      <span className={s.label}>宽度</span>
      {CONVERSATION_WIDTH_OPTIONS.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`将对话宽度设为${option.title}（${option.value}）`}
            className={s.option}
            data-active={active ? "true" : undefined}
            data-width-value={option.value}
            title={`对话宽度：${option.title}（${option.value}）`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 顶栏里的「对话宽度」入口：平时只是一个图标按钮，点开后在弹出层里选 小/中/大/满。
 * 让聊天顶栏保持只有标题、模型和几个图标的简洁样子。
 */
export function ConversationWidthMenu({ value, onChange }: ConversationWidthControlProps) {
  const [open, setOpen] = useState(false);
  const current = CONVERSATION_WIDTH_OPTIONS.find((option) => option.value === value);
  const title = current ? `对话宽度：${current.title}` : "对话宽度";
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <TopBarActionButton
          title={title}
          aria-label={title}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-active={open ? "true" : undefined}
        >
          <MoveHorizontal size={16} aria-hidden="true" />
        </TopBarActionButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.menu} side="bottom" align="end" sideOffset={4}>
          <ConversationWidthControl
            value={value}
            onChange={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
