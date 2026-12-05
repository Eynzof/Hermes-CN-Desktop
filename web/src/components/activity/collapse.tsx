import { useEffect, useState, type AnimationEvent, type ReactNode } from "react";
import s from "./collapse.module.css";

/** 收起动画的保险：animationend 没来（窗口在后台等）时最多等这么久就卸载。 */
const LEAVE_FALLBACK_MS = 400;

function motionEnabled(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 展开/收起的内容：展开时 data-motion="attach"（--motion-attach，淡入上移）；
 * 收起时先播 --motion-leave 的淡出，播完再卸载。减弱动效时直接收起。
 * children 是函数：收起后不再渲染内容（长列表、代码高亮不白算）。
 */
export function Collapse({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: () => ReactNode;
}) {
  const [leaving, setLeaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setLeaving(!open && motionEnabled());
  }
  useEffect(() => {
    if (!leaving) return undefined;
    const timer = setTimeout(() => setLeaving(false), LEAVE_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  if (!open && !leaving) return null;
  const onAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !open) setLeaving(false);
  };
  return (
    <div
      className={[className, leaving ? s.leaving : undefined].filter(Boolean).join(" ") || undefined}
      data-motion={open ? "attach" : undefined}
      aria-hidden={leaving || undefined}
      onAnimationEnd={onAnimationEnd}
    >
      {children()}
    </div>
  );
}
