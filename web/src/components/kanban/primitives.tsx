// 看板页的小部件：菜单、右键菜单、开关、分段控件、对话框外壳、标签区块、提示框、头像、
// 状态菜单。对应官方桌面端插件 SDK 里的同名组件，这里用 shared-ui 的 Radix
// Dialog / Popover 和 --h-* 变量重做，长相跟桌面端其他页面一致。
// 部分组件移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/ui.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  CtrlCloseIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { useNavigate } from "react-router-dom";
import { Dialog, Popover } from "@hermes/shared-ui";
import { columnLabel, K } from "@/lib/kanban/text";
import { columnTone, type KanbanTask } from "@/lib/kanban/types";
import { compactElapsed, initials, isLockedTarget, profileTone } from "@/lib/kanban/format";
import { $kanbanToasts, dismissKanbanToast } from "@/lib/kanban/toast";
import { useAtomValue } from "@/lib/kanban/store";
import s from "./kanban.module.css";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

// ── 菜单 ──────────────────────────────────────────────────────────────────

const MenuClose = createContext<() => void>(() => undefined);

function focusSibling(event: ReactKeyboardEvent<HTMLElement>, step: number) {
  const items = Array.from(
    event.currentTarget.closest("[role=menu]")?.querySelectorAll<HTMLElement>("[role=menuitem]:not([disabled])") ?? [],
  );
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = items[(index + step + items.length) % items.length];
  next?.focus();
}

function MenuSurface({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div
      role="menu"
      aria-label={label}
      className={s.menu}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          focusSibling(event, 1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          focusSibling(event, -1);
        }
      }}
    >
      {children}
    </div>
  );
}

/** 下拉菜单：trigger 是一个按钮元素（asChild）。 */
export function Menu({
  trigger,
  children,
  align = "start",
  label,
  open,
  onOpenChange,
}: {
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "center" | "end";
  label?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const isOpen = open ?? innerOpen;
  const setOpen = (next: boolean) => {
    if (open === undefined) setInnerOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Popover.Root open={isOpen} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} sideOffset={4} className={s.menuPopover}>
          <MenuClose.Provider value={() => setOpen(false)}>
            <MenuSurface label={label}>{children}</MenuSurface>
          </MenuClose.Provider>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function MenuItem({
  children,
  onSelect,
  danger,
  checked,
  disabled,
}: {
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
}) {
  const close = useContext(MenuClose);
  return (
    <button
      type="button"
      role="menuitem"
      className={s.menuItem}
      data-danger={danger ? "true" : undefined}
      disabled={disabled}
      onClick={() => {
        close();
        onSelect();
      }}
    >
      {children}
      {checked ? <CtrlCheckIcon size={12} className={s.menuCheck} aria-label="已选" /> : null}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className={s.menuSeparator} />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className={s.menuLabel}>{children}</div>;
}

/** 右键菜单：包住目标，右键时在鼠标位置弹出。 */
export function ContextMenu({ children, menu, label }: { children: ReactNode; menu: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const point = useRef({ x: 0, y: 0 });
  const virtualRef = useRef({
    getBoundingClientRect: () => DOMRect.fromRect({ x: point.current.x, y: point.current.y, width: 0, height: 0 }),
  });
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor virtualRef={virtualRef} />
      <div
        className={s.contextTarget}
        onContextMenu={(event: ReactMouseEvent) => {
          event.preventDefault();
          point.current = { x: event.clientX, y: event.clientY };
          setOpen(true);
        }}
      >
        {children}
      </div>
      <Popover.Portal>
        <Popover.Content align="start" side="bottom" sideOffset={2} className={s.menuPopover}>
          <MenuClose.Provider value={() => setOpen(false)}>
            <MenuSurface label={label}>{menu}</MenuSurface>
          </MenuClose.Provider>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ── 表单小件 ───────────────────────────────────────────────────────────────

export function Switch({
  checked,
  onCheckedChange,
  label,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={s.switch}
      data-checked={checked ? "true" : undefined}
      onClick={() => onCheckedChange(!checked)}
    >
      <span className={s.switchThumb} />
    </button>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: Array<{ id: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
  label?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={s.segmented}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="tab"
          aria-selected={option.id === value}
          className={s.segment}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <span className={s.fieldLabel}>{children}</span>;
}

export function Field({ children, label }: { children: ReactNode; label: string }) {
  return (
    <label className={s.field}>
      <FieldLabel>{label}</FieldLabel>
      {children}
    </label>
  );
}

export function Section({ action, children, label }: { action?: ReactNode; children: ReactNode; label: string }) {
  return (
    <section className={s.section} aria-label={label}>
      <div className={s.sectionHead}>
        <FieldLabel>{label}</FieldLabel>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 带色调的提醒块：诊断、就绪未分配。 */
export function Callout({ children, title, tone }: { children?: ReactNode; title: ReactNode; tone: string }) {
  return (
    <div className={s.callout} style={{ "--kanban-tone": tone } as CSSProperties} role="note">
      <div className={s.calloutTitle}>
        <SysWarnIcon size={12} aria-hidden="true" />
        <span>{title}</span>
      </div>
      {children}
    </div>
  );
}

/** 对话框外壳：遮罩、标题、内容、底栏。 */
export function KanbanDialog({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  hideTitle,
  header,
  preventClose,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: "md" | "lg" | "xl";
  hideTitle?: boolean;
  header?: ReactNode;
  preventClose?: boolean;
  testId?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && !preventClose && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={s.dialog}
          data-width={wide ?? "md"}
          data-testid={testId}
          aria-describedby={undefined}
          // 点看板提醒（关掉 / 打开看板）或上层确认框打开时不关抽屉。
          onInteractOutside={(event) => {
            if (preventClose || isInsideKanbanToasts(event.target)) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (preventClose) event.preventDefault();
          }}
        >
          {header}
          <Dialog.Title asChild>
            <h2 className={hideTitle ? s.visuallyHidden : s.dialogTitle}>{title}</h2>
          </Dialog.Title>
          {children}
          {footer ? <div className={s.dialogFoot}>{footer}</div> : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 事件目标在看板提醒区里（见 KanbanToasts 的 data-kanban-toasts）。 */
export function isInsideKanbanToasts(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest("[data-kanban-toasts]") !== null;
}

// ── 识别与状态 ─────────────────────────────────────────────────────────────

export function Avatar({ name, size = 20 }: { name: string; size?: number }) {
  const tone = profileTone(name);
  return (
    <span
      className={s.avatar}
      style={
        {
          "--kanban-tone": tone ?? "var(--h-text-3)",
          width: size,
          height: size,
          fontSize: Math.max(8, Math.round(size * 0.45)),
        } as CSSProperties
      }
      title={name}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export function Dot({ tone, size = 6 }: { tone: string; size?: number }) {
  return <span className={s.dot} style={{ background: tone, width: size, height: size }} aria-hidden="true" />;
}

/** 当前状态做成按钮，点开换状态；系统占用的列不在可选项里。 */
export function StatusMenu({
  columns,
  onMove,
  status,
}: {
  columns: string[];
  onMove: (status: string) => void;
  status: string;
}) {
  const tone = columnTone(status);
  return (
    <Menu
      label="改状态"
      trigger={
        <button
          type="button"
          className={s.statusButton}
          style={{ "--kanban-tone": tone } as CSSProperties}
          aria-label={`状态：${columnLabel(status)}`}
        >
          <Dot tone={tone} />
          {columnLabel(status)}
          <CtrlChevronDownIcon size={12} aria-hidden="true" />
        </button>
      }
    >
      {columns
        .filter((name) => name === status || !isLockedTarget(name))
        .map((name) => (
          <MenuItem key={name} onSelect={() => onMove(name)} checked={name === status}>
            <Dot tone={columnTone(name)} size={8} />
            {columnLabel(name)}
          </MenuItem>
        ))}
    </Menu>
  );
}

export function PriorityGlyph({ priority }: { priority: number }) {
  if (priority <= 0) return <span className={s.muted}>{priority}</span>;
  return (
    <span className={s.priority} aria-label={`优先级 ${priority}`}>
      ↑{priority}
    </span>
  );
}

/** 每 5 秒走一次的运行时长（“进行中 · 34秒”）。 */
export function RunClock({ task }: { task: KanbanTask }) {
  const start = task.current_run_started_at ?? task.started_at;
  const [, force] = useState(0);
  useEffect(() => {
    if (!start) return;
    const id = window.setInterval(() => force((n) => n + 1), 5_000);
    return () => window.clearInterval(id);
  }, [start]);
  if (!start) return null;
  return (
    <span className={s.runClock}>
      {K.working} · {compactElapsed(Date.now() - start * 1000)}
    </span>
  );
}

// ── 应用内提示 ─────────────────────────────────────────────────────────────

export function KanbanToasts() {
  const toasts = useAtomValue($kanbanToasts);
  const navigate = useNavigate();
  if (toasts.length === 0) return null;
  return (
    <div className={s.toasts} role="region" aria-label="看板提醒" data-kanban-toasts="">
      {toasts.map((toast) => (
        <div key={toast.id} className={s.toast} data-kind={toast.kind} role="status">
          <div className={s.toastBody}>
            {toast.title ? <strong className={s.toastTitle}>{toast.title}</strong> : null}
            <span className={s.toastMessage}>{toast.message}</span>
            {toast.detail ? <span className={s.toastDetail}>{toast.detail}</span> : null}
          </div>
          <div className={s.toastActions}>
            {toast.action ? (
              <button
                type="button"
                className={s.linkButton}
                onClick={() => {
                  dismissKanbanToast(toast.id);
                  navigate(toast.action!.to);
                }}
              >
                {toast.action.label}
              </button>
            ) : null}
            <button
              type="button"
              className={s.iconButton}
              aria-label="关闭提醒"
              onClick={() => dismissKanbanToast(toast.id)}
            >
              <CtrlCloseIcon size={12} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
