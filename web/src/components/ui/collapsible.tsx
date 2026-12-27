import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CtrlChevronRightIcon } from "@hermes/icons";
import s from "./collapsible.module.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const CLOSE_FALLBACK_MS = 240;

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
  className?: string;
  innerClassName?: string;
  children: ReactNode;
}

/**
 * Smooth grid-template-rows (0fr -> 1fr) + opacity disclosure container.
 * Keeps closed content unmounted at rest, animates cleanly on open and close
 * when CSS transitions are active, and collapses synchronously under
 * prefers-reduced-motion or non-transitioning test environments.
 */
export function Collapsible({ open, className, innerClassName, children }: CollapsibleProps) {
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
      // Force the browser to commit the initial 0fr frame before transitioning to 1fr.
      void el?.offsetHeight;
      const rafId = window.requestAnimationFrame(() => commitVisible(true));
      return () => window.cancelAnimationFrame(rafId);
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
    const timer = window.setTimeout(finish, CLOSE_FALLBACK_MS);
    return () => {
      finished = true;
      window.clearTimeout(timer);
      el?.removeEventListener("transitionend", onEnd);
    };
  }, [open, mounted]);

  if (!mounted) return null;

  return (
    <div
      ref={containerRef}
      className={className ? `${s.collapsible} ${className}` : s.collapsible}
      data-collapsible="true"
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
  size?: number;
  className?: string;
}

/** Single right-pointing chevron rotating 0deg -> 90deg in 180ms. */
export function CollapsibleChevron({ open, size = 12, className }: CollapsibleChevronProps) {
  return (
    <CtrlChevronRightIcon
      size={size}
      aria-hidden="true"
      data-collapsible-chevron="true"
      data-open={open ? "true" : "false"}
      className={className ? `${s.chevron} ${className}` : s.chevron}
    />
  );
}
