import {
  createContext,
  useContext,
  useId,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "../../utils/cn";
import s from "./tabs.module.css";

export type TabsVariant = "underline" | "segmented";

interface TabsContextValue {
  baseId: string;
  value: string;
  variant: TabsVariant;
  setValue: (next: string) => void;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(component: string): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error(`${component} must be rendered inside Tabs.Root`);
  return ctx;
}

export interface TabsRootProps extends HTMLAttributes<HTMLDivElement> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  variant?: TabsVariant;
}

export function Root({
  value,
  defaultValue = "",
  onValueChange,
  variant = "underline",
  className,
  children,
  ...rest
}: TabsRootProps) {
  const baseId = useId();
  const isControlled = value !== undefined;
  const [internal, setInternal] = useState(defaultValue);
  const current = isControlled ? value : internal;

  const setValue = (next: string) => {
    if (next === current) return;
    if (!isControlled) setInternal(next);
    onValueChange?.(next);
  };

  return (
    <TabsContext.Provider value={{ baseId, value: current, variant, setValue }}>
      <div className={cn(s.root, className)} data-variant={variant} {...rest}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

export interface TabsListProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
}

export function List({ className, onKeyDown, ...rest }: TabsListProps) {
  const { variant } = useTabsContext("Tabs.List");

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;

    const tabs = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
    );
    if (tabs.length <= 1) return;
    const currentIndex = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIndex < 0) return;

    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabs.length - 1;

    event.preventDefault();
    const target = tabs[nextIndex];
    target?.focus();
    target?.click();
  };

  return (
    <div
      role="tablist"
      data-variant={variant}
      className={cn(s.list, className)}
      onKeyDown={handleKeyDown}
      {...rest}
    />
  );
}

export interface TabsTriggerProps extends Omit<HTMLAttributes<HTMLButtonElement>, "onClick"> {
  value: string;
  disabled?: boolean;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
}

export function Trigger({ value, disabled, className, onClick, ...rest }: TabsTriggerProps) {
  const ctx = useTabsContext("Tabs.Trigger");
  const active = ctx.value === value;
  const tabId = `${ctx.baseId}-tab-${value}`;
  const panelId = `${ctx.baseId}-panel-${value}`;

  return (
    <button
      id={tabId}
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={panelId}
      tabIndex={active ? 0 : -1}
      disabled={disabled}
      data-state={active ? "active" : "inactive"}
      data-variant={ctx.variant}
      className={cn(s.trigger, className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !disabled) ctx.setValue(value);
      }}
      {...rest}
    />
  );
}

export interface TabsContentProps extends HTMLAttributes<HTMLDivElement> {
  value: string;
  forceMount?: boolean;
}

export function Content({ value, forceMount = false, className, ...rest }: TabsContentProps) {
  const ctx = useTabsContext("Tabs.Content");
  const active = ctx.value === value;
  if (!active && !forceMount) return null;

  return (
    <div
      id={`${ctx.baseId}-panel-${value}`}
      role="tabpanel"
      aria-labelledby={`${ctx.baseId}-tab-${value}`}
      hidden={!active}
      data-state={active ? "active" : "inactive"}
      className={cn(s.content, className)}
      {...rest}
    />
  );
}
