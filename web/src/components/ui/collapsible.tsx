import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CtrlChevronRightIcon } from "@hermes/icons";
import s from "./collapsible.module.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type CollapsibleSpeed = "normal" | "fast";

const DURATION_MS: Record<CollapsibleSpeed, number> = { normal: 200, fast: 160 };
type Panel = { visible: boolean; height: string; locked?: boolean };
const expanded: Panel = { visible: true, height: "auto" };
const collapsed: Panel = { visible: false, height: "0px" };

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function hasCssTransition(el: HTMLElement | null): boolean {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return false;
  }
  if (prefersReducedMotion()) return false;
  const raw = window.getComputedStyle(el).transitionDuration;
  if (!raw) return false;
  return raw.split(",").some((part) => {
    const value = Number.parseFloat(part);
    return Number.isFinite(value) && value > 0;
  });
}

export interface CollapsibleProps {
  open: boolean;
  speed?: CollapsibleSpeed;
  className?: string;
  innerClassName?: string;
  children: ReactNode;
}

/** Animate a measured height both ways. WebKit can snap a shrinking grid
 * track to zero before its contents finish sliding out. */
export function Collapsible({
  open,
  speed = "normal",
  className,
  innerClassName,
  children,
}: CollapsibleProps) {
  const [panel, setPanel] = useState<Panel | null>(open ? expanded : null);
  const containerRef = useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || (open && el.style.height === "auto")) return;
    if (!hasCssTransition(el)) {
      setPanel(open ? expanded : null);
      return;
    }

    // Lock auto before closing. On reversal start at the *rendered* height,
    // not the previous target or the full scroll height of clipped content.
    const from = el.style.height === "auto" ? el.scrollHeight : el.getBoundingClientRect().height;
    setPanel({ visible: el.dataset.visible === "true", height: String(from) + "px", locked: true });

    let frame = 0;
    let timer = 0;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const cancel = () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      el.removeEventListener("transitionend", onEnd);
      motion?.removeEventListener?.("change", finish);
    };
    const finish = () => {
      cancel();
      // Release the height constraint for streaming output and nested disclosures.
      setPanel(open ? expanded : null);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === "height") finish();
    };
    const animate = () => {
      const height = open ? Math.max(el.scrollHeight, el.firstElementChild?.scrollHeight ?? 0) : 0;
      el.addEventListener("transitionend", onEnd);
      setPanel({ visible: open, height: String(height) + "px" });
      timer = window.setTimeout(finish, DURATION_MS[speed] + 60);
    };
    motion?.addEventListener?.("change", finish);
    // A panel reversed before first paint already has its final height.
    // It needs no layout frame and may never emit a height transitionend.
    if (!open && from === 0) {
      animate();
      return cancel;
    }
    frame = window.requestAnimationFrame(() => {
      // Commit the pixel lock before changing height, opacity and transform
      // together. A newly mounted WebKit panel also needs a first paint.
      void el.offsetHeight;
      if (open) frame = window.requestAnimationFrame(animate);
      else animate();
    });
    return cancel;
  }, [open, speed]);

  if (!open && !panel) return null;
  const { visible, height, locked } = panel ?? collapsed;

  return (
    <div
      ref={containerRef}
      className={className ? `${s.collapsible} ${className}` : s.collapsible}
      data-collapsible="true"
      data-speed={speed}
      data-open={open && visible ? "true" : "false"}
      data-visible={visible}
      style={{ height, transitionProperty: locked ? "opacity" : undefined }}
      aria-hidden={!open || !visible || undefined}
      inert={!open || !visible || undefined}
    >
      <div className={innerClassName ? `${s.collapsibleInner} ${innerClassName}` : s.collapsibleInner}>
        {children}
      </div>
    </div>
  );
}

export interface CollapsibleChevronProps {
  open: boolean;
  speed?: CollapsibleSpeed;
  size?: number;
  className?: string;
}

/** Single right-pointing chevron rotating 0deg -> 90deg. */
export function CollapsibleChevron({
  open,
  speed = "normal",
  size = 12,
  className,
}: CollapsibleChevronProps) {
  return (
    <CtrlChevronRightIcon
      size={size}
      aria-hidden="true"
      data-collapsible-chevron="true"
      data-speed={speed}
      data-open={open ? "true" : "false"}
      className={className ? `${s.chevron} ${className}` : s.chevron}
    />
  );
}
