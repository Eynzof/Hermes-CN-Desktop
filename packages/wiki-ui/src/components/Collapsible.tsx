/// <reference path="../styles.d.ts" />
/**
 * Measured-height collapsible container and rotating chevron icon.
 * Gracefully degrades to instant toggle in environments without CSS transitions (e.g. JSDOM)
 * and respects `prefers-reduced-motion: reduce`.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import "../styles/wiki-ui.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type CollapsibleSpeed = "normal" | "fast";

const DURATION_MS: Record<CollapsibleSpeed, number> = { normal: 200, fast: 160 };

interface CollapsiblePanelState {
  readonly visible: boolean;
  readonly height: string;
  readonly locked?: boolean | undefined;
}

const EXPANDED_STATE: CollapsiblePanelState = { visible: true, height: "auto" };
const COLLAPSED_STATE: CollapsiblePanelState = { visible: false, height: "0px" };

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
  readonly open: boolean;
  readonly speed?: CollapsibleSpeed | undefined;
  readonly className?: string | undefined;
  readonly innerClassName?: string | undefined;
  readonly dataDepth?: number | undefined;
  readonly "data-testid"?: string | undefined;
  readonly children: ReactNode;
}

export function Collapsible({
  open,
  speed = "normal",
  className,
  innerClassName,
  dataDepth,
  "data-testid": dataTestId,
  children,
}: CollapsibleProps) {
  const [panel, setPanel] = useState<CollapsiblePanelState | null>(open ? EXPANDED_STATE : null);
  const containerRef = useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    const el = containerRef.current;
    if (!el || (open && el.style.height === "auto")) return;
    if (!hasCssTransition(el)) {
      setPanel(open ? EXPANDED_STATE : null);
      return;
    }

    const from = el.style.height === "auto" ? el.scrollHeight : el.getBoundingClientRect().height;
    setPanel({
      visible: el.dataset.visible === "true",
      height: `${from}px`,
      locked: true,
    });

    let frame = 0;
    let timer = 0;
    const motion =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const cancel = () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      el.removeEventListener("transitionend", onEnd);
      motion?.removeEventListener?.("change", finish);
    };
    const finish = () => {
      cancel();
      setPanel(open ? EXPANDED_STATE : null);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === "height") finish();
    };
    const animate = () => {
      const height = open
        ? Math.max(el.scrollHeight, el.firstElementChild?.scrollHeight ?? 0)
        : 0;
      el.addEventListener("transitionend", onEnd);
      setPanel({ visible: open, height: `${height}px` });
      timer = window.setTimeout(finish, DURATION_MS[speed] + 60);
    };
    motion?.addEventListener?.("change", finish);
    if (!open && from === 0) {
      animate();
      return cancel;
    }
    frame = window.requestAnimationFrame(() => {
      void el.offsetHeight;
      if (open) frame = window.requestAnimationFrame(animate);
      else animate();
    });
    return cancel;
  }, [open, speed]);

  if (!open && !panel) return null;
  const { visible, height, locked } = panel ?? COLLAPSED_STATE;
  const isShown = open && visible;

  return (
    <div
      ref={containerRef}
      className={className ? `wk-collapsible ${className}` : "wk-collapsible"}
      data-collapsible="true"
      data-speed={speed}
      data-open={isShown ? "true" : "false"}
      data-visible={visible ? "true" : "false"}
      data-depth={dataDepth}
      data-testid={dataTestId}
      style={locked ? { height, transitionProperty: "opacity" } : { height }}
      aria-hidden={!isShown || undefined}
      inert={!isShown || undefined}
    >
      <div
        className={
          innerClassName ? `wk-collapsible-inner ${innerClassName}` : "wk-collapsible-inner"
        }
      >
        {children}
      </div>
    </div>
  );
}

export interface CollapsibleChevronProps {
  readonly open: boolean;
  readonly speed?: CollapsibleSpeed | undefined;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
}

export function CollapsibleChevron({
  open,
  speed = "normal",
  size = 14,
  className,
}: CollapsibleChevronProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-collapsible-chevron="true"
      data-speed={speed}
      data-open={open ? "true" : "false"}
      className={className ? `wk-collapsible-chevron ${className}` : "wk-collapsible-chevron"}
    >
      <path
        d="M9.2 6.5 14.8 12l-5.6 5.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
