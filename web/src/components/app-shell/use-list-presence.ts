import { useCallback, useEffect, useMemo, useState } from "react";

export type PresencePhase = "enter" | "leave";

/** 动画结束事件没来时（元素被隐藏、jsdom 等）的兜底：令牌时长再加一点余量。 */
const ENTER_FALLBACK_MS = 220 + 80;
const LEAVE_FALLBACK_MS = 200 + 80;

interface Snapshot<T> {
  items: readonly T[];
  resetKey: unknown;
  /** 正在播放进入动画的 key。 */
  entering: ReadonlySet<string>;
  /** 正在播放移除动画的项，连同它们离开前的位置。 */
  leaving: ReadonlyMap<string, { item: T; index: number }>;
}

export interface ListPresence<T> {
  /** 当前项，加上仍在播放移除动画的项（插回原位置）。成员不变时引用稳定。 */
  items: readonly T[];
  phaseOf: (key: string) => PresencePhase | undefined;
  /** 进入 / 移除动画播完时调用（onAnimationEnd）。 */
  settle: (key: string) => void;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * 列表进出场（规格 §5.4）：只有「原因」触发动画——数据里真的多了一项、少了一项。
 * - 首次渲染、`resetKey` 变化（切筛选、换档案、数据刚到）时不做动画，直接以当前列表为基准。
 * - 新出现的项标为 enter，直到动画播完；中途重渲染不会打断它。
 * - 消失的项留在原位置标为 leave，动画播完再真正移除。
 * - 减弱动效时不保留离开项，直接跳到终态。
 */
export function useListPresence<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  resetKey: unknown,
): ListPresence<T> {
  const [snap, setSnap] = useState<Snapshot<T>>(() => ({
    items,
    resetKey,
    entering: new Set(),
    leaving: new Map(),
  }));

  // 只在「有项进出」或 resetKey 变了时更新快照；内容变了但成员没变（例如状态行在跑）
  // 只换用最新的项，不额外重渲染。
  let current: Snapshot<T> = snap;
  if (!Object.is(snap.resetKey, resetKey) || !sameKeys(snap.items, items, keyOf)) {
    current = diffSnapshot(snap, items, keyOf, resetKey);
    // 渲染期间按上一次的输入推导状态（React 文档里「存储前一次渲染的信息」的做法）。
    setSnap(current);
  } else if (snap.items !== items) {
    current = { ...snap, items };
  }

  const settle = useCallback((key: string) => {
    setSnap((prev) => {
      if (!prev.entering.has(key) && !prev.leaving.has(key)) return prev;
      const entering = new Set(prev.entering);
      entering.delete(key);
      const leaving = new Map(prev.leaving);
      leaving.delete(key);
      return { ...prev, entering, leaving };
    });
  }, []);

  // 兜底计时：动画结束事件没来也要收尾。
  useEffect(() => {
    if (current.entering.size === 0 && current.leaving.size === 0) return;
    const timers = [
      ...[...current.entering].map((key) => window.setTimeout(() => settle(key), ENTER_FALLBACK_MS)),
      ...[...current.leaving.keys()].map((key) => window.setTimeout(() => settle(key), LEAVE_FALLBACK_MS)),
    ];
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [current.entering, current.leaving, settle]);

  const currentItems = current.items;
  const currentLeaving = current.leaving;
  const merged = useMemo(
    () => (currentLeaving.size === 0 ? currentItems : mergeLeaving(currentItems, currentLeaving)),
    [currentItems, currentLeaving],
  );
  const phaseOf = (key: string): PresencePhase | undefined =>
    current.leaving.has(key) ? "leave" : current.entering.has(key) ? "enter" : undefined;

  return { items: merged, phaseOf, settle };
}

function sameKeys<T>(a: readonly T[], b: readonly T[], keyOf: (item: T) => string): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (keyOf(a[i]) !== keyOf(b[i])) return false;
  return true;
}

function diffSnapshot<T>(
  prev: Snapshot<T>,
  items: readonly T[],
  keyOf: (item: T) => string,
  resetKey: unknown,
): Snapshot<T> {
  if (!Object.is(prev.resetKey, resetKey)) {
    return { items, resetKey, entering: new Set(), leaving: new Map() };
  }
  const nextKeys = new Set(items.map(keyOf));
  const prevKeys = new Set(prev.items.map(keyOf));

  const entering = new Set([...prev.entering].filter((key) => nextKeys.has(key)));
  for (const key of nextKeys) {
    if (!prevKeys.has(key) && !prev.leaving.has(key)) entering.add(key);
  }

  const leaving = new Map([...prev.leaving].filter(([key]) => !nextKeys.has(key)));
  if (!prefersReducedMotion()) {
    prev.items.forEach((item, index) => {
      const key = keyOf(item);
      if (!nextKeys.has(key)) leaving.set(key, { item, index });
    });
  } else {
    leaving.clear();
  }

  return { items, resetKey, entering, leaving };
}

function mergeLeaving<T>(items: readonly T[], leaving: Snapshot<T>["leaving"]): T[] {
  const out = [...items];
  const byIndex = [...leaving.values()].sort((a, b) => a.index - b.index);
  for (const { item, index } of byIndex) out.splice(Math.min(index, out.length), 0, item);
  return out;
}
