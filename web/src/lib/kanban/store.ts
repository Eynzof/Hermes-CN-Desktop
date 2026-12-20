import { useSyncExternalStore } from "react";

/**
 * 看板用的小号可订阅值（官方桌面端用 nanostores 的 atom，这里只要 get / set / listen）。
 * listen 的回调带上一个值，和 nanostores 一致，api.ts 靠它判断“连接是否真的换了”。
 */
export interface Atom<T> {
  get(): T;
  set(value: T): void;
  listen(listener: (value: T, previous: T) => void): () => void;
}

export function atom<T>(initial: T): Atom<T> {
  let value = initial;
  const listeners = new Set<(value: T, previous: T) => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      const previous = value;
      value = next;
      for (const listener of [...listeners]) listener(next, previous);
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useAtomValue<T>(store: Atom<T>): T {
  return useSyncExternalStore(
    (onChange) => store.listen(() => onChange()),
    store.get,
    store.get,
  );
}
