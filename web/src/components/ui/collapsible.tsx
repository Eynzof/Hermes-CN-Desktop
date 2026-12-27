import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CtrlChevronRightIcon } from "@hermes/icons";
import s from "./collapsible.module.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export type CollapsibleSpeed = "normal" | "fast";

const CLOSE_FALLBACK_MS: Record<CollapsibleSpeed, number> = {
  normal: 260,
  fast: 140,
};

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

/**
 * Smooth grid-template-rows (0fr -> 1fr) + opacity + vertical slide disclosure container.
 * Keeps closed content unmounted at rest, animates cleanly on open and close
 * when CSS transitions are active, and collapses synchronously under
 * prefers-reduced-motion or non-transitioning test environments.
 */
export function Collapsible({
  open,
  speed = "normal",
  className,
  innerClassName,
  children,
}: CollapsibleProps) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);
  const visibleRef = useRef(open);
  const containerRef = useRef<HTMLDivElement>(null);

  const commitVisible = (next: boolean) => {
    visibleRef.current = next;
    setVisible(next);
  };

  useIsomorphicLayoutEffect(() => {
    if (open) {
      if (!mounted) {
        setMounted(true);
        return;
      }
      if (visibleRef.current) return;
      const el = containerRef.current;
      if (!hasCssTransition(el)) {
        commitVisible(true);
        return;
      }
      // Force layout commit of the initial 0fr frame, then wait two animation frames
      // so macOS WKWebView never coalesces 0fr -> 1fr into a single paint.
      void el?.getBoundingClientRect();
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => commitVisible(true));
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    if (!mounted) return;
    commitVisible(false);
    const el = containerRef.current;
    if (!hasCssTransition(el)) {
      setMounted(false);
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      el?.removeEventListener("transitionend", onEnd);
      setMounted(false);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === el && event.propertyName === "grid-template-rows") {
        finish();
      }
    };
    el?.addEventListener("transitionend", onEnd);
    const timer = window.setTimeout(finish, CLOSE_FALLBACK_MS[speed]);
    return () => {
      finished = true;
      window.clearTimeout(timer);
      el?.removeEventListener("transitionend", onEnd);
    };
  }, [open, mounted, speed]);

  if (!mounted) return null;

  return (
    <div
      ref={containerRef}
      className={className ? `${s.collapsible} ${className}` : s.collapsible}
      data-collapsible="true"
      data-speed={speed}
      data-open={visible ? "true" : "false"}
      aria-hidden={!visible || undefined}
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

/** Single right-pointing chevron rotating 0deg -> 90deg (180ms normal, 90ms fast). */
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
