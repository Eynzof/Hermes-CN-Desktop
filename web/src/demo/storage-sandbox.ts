/**
 * Ephemeral in-memory Web Storage sandbox installed while Demo Mode is active.
 *
 * Prevents ANY module — including those outside the file fence (e.g. `stores/ui.ts`,
 * `group-ui-state.ts`, `rail-nav-order.ts`, `composer-drafts.ts`) — from reading or
 * mutating the real browser `localStorage` or `sessionStorage`.
 */

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string): string | null {
      const normalized = String(key);
      return store.has(normalized) ? store.get(normalized)! : null;
    },
    key(index: number): string | null {
      const keys = Array.from(store.keys());
      return index >= 0 && index < keys.length ? keys[index]! : null;
    },
    removeItem(key: string): void {
      store.delete(String(key));
    },
    setItem(key: string, value: string): void {
      store.set(String(key), String(value));
    },
  };
  return storage;
}

interface SavedStorageDescriptor {
  target: object;
  key: "localStorage" | "sessionStorage";
  descriptor: PropertyDescriptor | undefined;
  fallbackValue: Storage | undefined;
}

let savedDescriptors: SavedStorageDescriptor[] | null = null;
let demoLocal: Storage | null = null;
let demoSession: Storage | null = null;

function installOnTarget(
  target: object,
  key: "localStorage" | "sessionStorage",
  replacement: Storage,
): SavedStorageDescriptor | null {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  let fallbackValue: Storage | undefined;
  try {
    fallbackValue = (target as Record<string, Storage | undefined>)[key];
  } catch {
    fallbackValue = undefined;
  }
  if (descriptor && descriptor.configurable === false) {
    return null;
  }
  try {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get: () => replacement,
    });
    return { target, key, descriptor, fallbackValue };
  } catch {
    return null;
  }
}

export function installDemoStorageSandbox(): {
  localStorage: Storage;
  sessionStorage: Storage;
} {
  if (savedDescriptors && demoLocal && demoSession) {
    return { localStorage: demoLocal, sessionStorage: demoSession };
  }
  demoLocal = createMemoryStorage();
  demoSession = createMemoryStorage();
  const saved: SavedStorageDescriptor[] = [];

  const targets: object[] = [];
  if (typeof window !== "undefined") targets.push(window);
  if (typeof globalThis !== "undefined" && globalThis !== (typeof window !== "undefined" ? window : undefined)) {
    targets.push(globalThis);
  }

  for (const target of targets) {
    const localSaved = installOnTarget(target, "localStorage", demoLocal);
    if (localSaved) saved.push(localSaved);
    const sessionSaved = installOnTarget(target, "sessionStorage", demoSession);
    if (sessionSaved) saved.push(sessionSaved);
  }

  savedDescriptors = saved;
  return { localStorage: demoLocal, sessionStorage: demoSession };
}

export function resetDemoStorageSandbox(): void {
  demoLocal?.clear();
  demoSession?.clear();
}

export function uninstallDemoStorageSandbox(): void {
  if (!savedDescriptors) return;
  for (const entry of savedDescriptors) {
    try {
      if (entry.descriptor) {
        Object.defineProperty(entry.target, entry.key, entry.descriptor);
      } else if (entry.fallbackValue !== undefined) {
        Object.defineProperty(entry.target, entry.key, {
          configurable: true,
          writable: true,
          value: entry.fallbackValue,
        });
      } else {
        delete (entry.target as Record<string, unknown>)[entry.key];
      }
    } catch {
      // Ignore non-restorable properties in constrained runtimes.
    }
  }
  savedDescriptors = null;
  demoLocal?.clear();
  demoSession?.clear();
  demoLocal = null;
  demoSession = null;
}

export function isDemoStorageSandboxInstalled(): boolean {
  return savedDescriptors !== null;
}
