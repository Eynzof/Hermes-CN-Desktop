import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UiStoreSnapshot } from "./runtime";

// ── Helpers ──────────────────────────────────────────────────────────────────

const BACKUP_KEY = "hermes_ui_backup";
const EMPTY_SNAPSHOT: UiStoreSnapshot = { kv: {} };

function fakeBridge(overrides: Partial<UiStoreSnapshot> = {}): UiStoreSnapshot {
  return { kv: { ...overrides.kv } };
}

async function loadUiStore() {
  vi.resetModules();
  // Clear module-level state (kvCache) before each import
  const mod = await import("./ui-store");
  return mod;
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface MockBridge {
  uiStoreSnapshot: ReturnType<typeof vi.fn>;
  uiStoreSetKv: ReturnType<typeof vi.fn>;
  uiStoreRemoveKv: ReturnType<typeof vi.fn>;
}

function installBridge(snapshot?: UiStoreSnapshot): MockBridge {
  const bridge: MockBridge = {
    uiStoreSnapshot: vi.fn().mockResolvedValue(snapshot ?? EMPTY_SNAPSHOT),
    uiStoreSetKv: vi.fn().mockResolvedValue(true),
    uiStoreRemoveKv: vi.fn().mockResolvedValue(true),
  };
  (window as any).hermesDesktop = bridge;
  return bridge;
}

function removeBridge(): void {
  delete (window as any).hermesDesktop;
}

/** Clear all localStorage keys compatibly — jsdom may not implement .clear(). */
const lsStore: Record<string, string> = {};
const mockStorage: Storage = {
  getItem: (key: string) => lsStore[key] ?? null,
  setItem: (key: string, value: string) => { lsStore[key] = String(value); },
  removeItem: (key: string) => { delete lsStore[key]; },
  clear: () => { Object.keys(lsStore).forEach((k) => delete lsStore[k]); },
  get length() { return Object.keys(lsStore).length; },
  key: (index: number) => Object.keys(lsStore)[index] ?? null,
};

beforeEach(() => {
  // Vitest runs this file in Node, so provide the browser globals used by ui-store.
  Object.keys(lsStore).forEach((k) => delete lsStore[k]);
  vi.stubGlobal("window", { localStorage: mockStorage });
  vi.stubGlobal("localStorage", mockStorage);
});

afterEach(() => {
  delete (globalThis as any).window?.hermesDesktop;
  vi.unstubAllGlobals();
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe("readUiValue", () => {
  it("returns the stored value when key exists", async () => {
    const { __resetUiStoreForTests, readUiValue } = await loadUiStore();
    __resetUiStoreForTests({ theme: "dark" });
    expect(readUiValue("theme", "light")).toBe("dark");
  });

  it("returns the fallback when key does not exist", async () => {
    const { __resetUiStoreForTests, readUiValue } = await loadUiStore();
    __resetUiStoreForTests({});
    expect(readUiValue("theme", "light")).toBe("light");
  });

  it("returns a clone, not the original reference", async () => {
    const { __resetUiStoreForTests, readUiValue } = await loadUiStore();
    const original = { theme: "dark", scale: "lg" };
    __resetUiStoreForTests({ config: original });
    const result = readUiValue<Record<string, unknown>>("config", {});
    expect(result).toEqual(original);
    // Mutating the returned value should NOT affect the cache
    result.theme = "light";
    const second = readUiValue<Record<string, unknown>>("config", {});
    expect(second.theme).toBe("dark");
  });
});

describe("writeUiValue", () => {
  describe("Web mode (no native bridge)", () => {
    beforeEach(() => {
      removeBridge();
    });

    it("saves to in-memory kvCache so readUiValue returns the value", async () => {
      const { writeUiValue, readUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({});
      writeUiValue("theme", "dark");
      expect(readUiValue("theme", "light")).toBe("dark");
    });

    it("persists to localStorage as a fallback", async () => {
      const { writeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({});
      writeUiValue("theme", "dark");
      const raw = localStorage.getItem(BACKUP_KEY);
      expect(raw).not.toBeNull();
      const parsed = JSON.parse(raw!);
      expect(parsed).toEqual({ theme: "dark" });
    });

    it("overwrites localStorage with the full kvCache on each write", async () => {
      const { writeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({ existing: "value" });
      writeUiValue("theme", "dark");
      const raw = localStorage.getItem(BACKUP_KEY);
      const parsed = JSON.parse(raw!);
      expect(parsed).toEqual({ existing: "value", theme: "dark" });
    });

    it("does not throw when localStorage is full", async () => {
      // Replace localStorage with one that throws on setItem
      const throwingLs = { ...mockStorage, setItem: vi.fn().mockImplementation(() => { throw new Error("QuotaExceededError"); }) };
      Object.defineProperty(globalThis, "localStorage", { value: throwingLs, configurable: true, writable: true });
      Object.defineProperty(window, "localStorage", { value: throwingLs, configurable: true, writable: true });

      const { writeUiValue, __resetUiStoreForTests, readUiValue } = await loadUiStore();
      __resetUiStoreForTests({});
      expect(() => writeUiValue("theme", "dark")).not.toThrow();
      // In-memory cache should still be updated even if localStorage fails
      expect(readUiValue("theme", "light")).toBe("dark");
    });
  });

  describe("Tauri mode (with native bridge)", () => {
    it("calls bridge.uiStoreSetKv with the key and value", async () => {
      const bridge = installBridge();
      const { writeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({});
      writeUiValue("theme", "dark");
      await flushMicrotasks();
      expect(bridge.uiStoreSetKv).toHaveBeenCalledWith({ key: "theme", value: "dark" });
    });

    it("does NOT write to localStorage when bridge is available", async () => {
      installBridge();
      const { writeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({});
      writeUiValue("theme", "dark");
      expect(localStorage.getItem(BACKUP_KEY)).toBeNull();
    });

    it("still updates in-memory kvCache", async () => {
      installBridge();
      const { writeUiValue, readUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({});
      writeUiValue("theme", "dark");
      expect(readUiValue("theme", "light")).toBe("dark");
    });
  });
});

describe("removeUiValue", () => {
  describe("Web mode (no native bridge)", () => {
    beforeEach(() => {
      removeBridge();
    });

    it("removes the key from in-memory kvCache", async () => {
      const { writeUiValue, removeUiValue, readUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({});
      writeUiValue("theme", "dark");
      removeUiValue("theme");
      expect(readUiValue("theme", "fallback")).toBe("fallback");
    });

    it("updates localStorage after removal", async () => {
      const { writeUiValue, removeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({ theme: "dark", other: "keep" });
      writeUiValue("theme", "dark");
      writeUiValue("other", "keep");
      removeUiValue("theme");
      const raw = localStorage.getItem(BACKUP_KEY);
      const parsed = JSON.parse(raw!);
      expect(parsed).toEqual({ other: "keep" });
      expect(parsed.theme).toBeUndefined();
    });
  });

  describe("Tauri mode (with native bridge)", () => {
    it("calls bridge.uiStoreRemoveKv with the key", async () => {
      const bridge = installBridge();
      const { removeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({ theme: "dark" });
      removeUiValue("theme");
      await flushMicrotasks();
      expect(bridge.uiStoreRemoveKv).toHaveBeenCalledWith({ key: "theme" });
    });

    it("does NOT write to localStorage when bridge is available", async () => {
      installBridge();
      const { removeUiValue, __resetUiStoreForTests } = await loadUiStore();
      __resetUiStoreForTests({ theme: "dark" });
      removeUiValue("theme");
      expect(localStorage.getItem(BACKUP_KEY)).toBeNull();
    });
  });
});

describe("initUiStore", () => {
  beforeEach(() => {
    // Each test needs a fresh module state; reset modules in each test.
  });

  describe("Web mode (no native bridge)", () => {
    it("loads from localStorage when bridge is unavailable and cache is empty", async () => {
      removeBridge();
      // Pre-populate localStorage before importing the module
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ theme: "dark", scale: "lg" }));

      const { initUiStore, readUiValue } = await loadUiStore();
      await initUiStore();

      expect(readUiValue("theme", "light")).toBe("dark");
      expect(readUiValue("scale", "md")).toBe("lg");
    });

    it("falls back to defaults when localStorage is empty", async () => {
      removeBridge();
      localStorage.removeItem(BACKUP_KEY);

      const { initUiStore, readUiValue } = await loadUiStore();
      await initUiStore();

      expect(readUiValue("theme", "light")).toBe("light");
    });

    it("handles corrupted localStorage gracefully and marks store not ready", async () => {
      removeBridge();
      localStorage.setItem(BACKUP_KEY, "{invalid json");

      const { initUiStore, isUiStoreReady, readUiValue } = await loadUiStore();
      await initUiStore();

      // Should fall back to empty cache, return fallback, and report unhealthy for fail-closed callers
      expect(readUiValue("theme", "default")).toBe("default");
      expect(isUiStoreReady()).toBe(false);
    });

    it("handles non-object JSON in localStorage gracefully and marks store not ready", async () => {
      removeBridge();
      localStorage.setItem(BACKUP_KEY, JSON.stringify("just a string"));

      const { initUiStore, isUiStoreReady, readUiValue } = await loadUiStore();
      await initUiStore();

      expect(readUiValue("theme", "default")).toBe("default");
      expect(isUiStoreReady()).toBe(false);
    });
  });

  describe("Tauri mode (with native bridge)", () => {
    it("marks store not ready when bridge uiStoreSnapshot rejects", async () => {
      const bridge = installBridge();
      bridge.uiStoreSnapshot.mockRejectedValueOnce(new Error("disk error"));

      const { initUiStore, isUiStoreReady } = await loadUiStore();
      await initUiStore();

      expect(isUiStoreReady()).toBe(false);
    });
    it("loads from the native bridge snapshot", async () => {
      const bridge = installBridge(fakeBridge({ kv: { theme: "dracula" } }));

      const { initUiStore, readUiValue } = await loadUiStore();
      await initUiStore();

      expect(readUiValue("theme", "light")).toBe("dracula");
      expect(bridge.uiStoreSnapshot).toHaveBeenCalledOnce();
    });

    it("does NOT read from localStorage when bridge is available", async () => {
      // Pre-populate localStorage (should be ignored when bridge exists)
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ theme: "from-localStorage" }));
      installBridge(fakeBridge({ kv: { theme: "from-bridge" } }));

      const { initUiStore, readUiValue } = await loadUiStore();
      await initUiStore();

      // Bridge data takes precedence
      expect(readUiValue("theme", "light")).toBe("from-bridge");
    });

    it("falls back to defaults when bridge snapshot is empty", async () => {
      installBridge(EMPTY_SNAPSHOT);

      const { initUiStore, readUiValue } = await loadUiStore();
      await initUiStore();

      expect(readUiValue("theme", "light")).toBe("light");
    });
  });

  describe("idempotency", () => {
    it("only initializes once — second call returns the same promise", async () => {
      removeBridge();
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ theme: "dark" }));

      const { initUiStore, readUiValue } = await loadUiStore();
      const p1 = initUiStore();
      const p2 = initUiStore();
      // Both calls should resolve with the same initialized cache
      await p1;
      await p2;
      expect(readUiValue("theme", "light")).toBe("dark");
    });

    it("reloadUiStore resets and re-initializes", async () => {
      removeBridge();
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ theme: "dark" }));

      const { initUiStore, reloadUiStore, readUiValue } = await loadUiStore();
      await initUiStore();
      expect(readUiValue("theme", "light")).toBe("dark");

      // Change localStorage and reload
      localStorage.setItem(BACKUP_KEY, JSON.stringify({ theme: "light-modern" }));
      await reloadUiStore();

      expect(readUiValue("theme", "light")).toBe("light-modern");
    });
  });
});

describe("write → initUiStore round-trip (web mode)", () => {
  it("survives a simulated page refresh (module reset)", async () => {
    // First session: write values
    removeBridge();
    let mod = await loadUiStore();
    mod.__resetUiStoreForTests({});
    mod.writeUiValue("theme", "dark-modern");
    mod.writeUiValue("scale", "lg");

    // Verify in-memory
    expect(mod.readUiValue("theme", "light")).toBe("dark-modern");
    expect(mod.readUiValue("scale", "md")).toBe("lg");

    // Verify localStorage backup
    const raw = localStorage.getItem(BACKUP_KEY);
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({ theme: "dark-modern", scale: "lg" });

    // Second session: simulate page reload by resetting modules
    vi.resetModules();
    removeBridge();
    mod = await loadUiStore();
    await mod.initUiStore();

    // Values should have been restored from localStorage
    expect(mod.readUiValue("theme", "light")).toBe("dark-modern");
    expect(mod.readUiValue("scale", "md")).toBe("lg");
  });
});

describe("installGlobalUiStoreBridge (__HERMES_UI_STORE__)", () => {
  it("exposes readUiValue via get()", async () => {
    const { __resetUiStoreForTests } = await loadUiStore();
    __resetUiStoreForTests({ theme: "catppuccin-mocha" });
    expect((globalThis as any).__HERMES_UI_STORE__.get("theme", "light")).toBe("catppuccin-mocha");
  });

  it("exposes writeUiValue via set()", async () => {
    const { __resetUiStoreForTests } = await loadUiStore();
    __resetUiStoreForTests({});
    (globalThis as any).__HERMES_UI_STORE__.set("theme", "dark");
    expect((globalThis as any).__HERMES_UI_STORE__.get("theme", "light")).toBe("dark");
  });

  it("exposes removeUiValue via remove()", async () => {
    const { __resetUiStoreForTests } = await loadUiStore();
    __resetUiStoreForTests({ theme: "dark" });
    (globalThis as any).__HERMES_UI_STORE__.remove("theme");
    expect((globalThis as any).__HERMES_UI_STORE__.get("theme", "light")).toBe("light");
  });
});

describe("debounced writes across soft profile switch (#2)", () => {
  it("stamps originating profile and flushes before reloadUiStore so writes never cross into the new profile", async () => {
    const bridge = installBridge(fakeBridge({ kv: { draft: "default-initial" } }));
    (window as any).__HERMES_RUNTIME__ = { currentProfile: "default" };
    const { initUiStore, reloadUiStore, writeUiValueDebounced, readUiValue } = await loadUiStore();
    await initUiStore();

    // Schedule a debounced write on profile `default` (long delay so it hasn't fired yet).
    writeUiValueDebounced("draft", "typed-in-default", 5_000);

    // Switch runtime profile to `work` and reload UI store.
    (window as any).__HERMES_RUNTIME__.currentProfile = "work";
    bridge.uiStoreSnapshot.mockResolvedValueOnce(fakeBridge({ kv: { draft: "work-saved" } }));
    await reloadUiStore();

    // Pending debounced write from `default` must have flushed tagged with `profile: "default"`.
    expect(bridge.uiStoreSetKv).toHaveBeenCalledWith({
      key: "draft",
      value: "typed-in-default",
      profile: "default",
    });
    // Reloaded in-memory cache must hold `work`'s snapshot, never `default`'s draft.
    expect(readUiValue("draft", "")).toBe("work-saved");
  });

  it("discards a delayed uiStoreSnapshot from an older reload after a newer profile reload commits (P0-3)", async () => {
    let resolveRestored!: (snap: UiStoreSnapshot) => void;
    let resolveBeta!: (snap: UiStoreSnapshot) => void;
    const bridge = installBridge();
    bridge.uiStoreSnapshot
      .mockImplementationOnce(() => new Promise<UiStoreSnapshot>((resolve) => { resolveRestored = resolve; }))
      .mockImplementationOnce(() => new Promise<UiStoreSnapshot>((resolve) => { resolveBeta = resolve; }));

    (window as any).__HERMES_RUNTIME__ = { currentProfile: "restored" };
    const { reloadUiStore, readUiValue, writeUiValue } = await loadUiStore();

    // Start slow reload for `restored`.
    const restoredReload = reloadUiStore();

    // Before `restored` snapshot resolves, user soft-switches to `beta` and `beta` commits quickly.
    (window as any).__HERMES_RUNTIME__.currentProfile = "beta";
    const betaReload = reloadUiStore();
    resolveBeta(fakeBridge({ kv: { theme: "beta-theme" } }));
    await betaReload;
    expect(readUiValue("theme", "")).toBe("beta-theme");

    // Now the stale `restored` snapshot resolves late: it must be discarded completely.
    resolveRestored(fakeBridge({ kv: { theme: "stale-restored-theme" } }));
    await restoredReload;

    expect(readUiValue("theme", "")).toBe("beta-theme");
    // Subsequent UI writes must continue targeting `beta`, not `restored`.
    writeUiValue("scale", "lg");
    expect(bridge.uiStoreSetKv).toHaveBeenCalledWith({
      key: "scale",
      value: "lg",
      profile: "beta",
    });
  });

  it("reloadUiStoreForProfile rejects mismatched snapshot owner/generation and blocks disk writes when snapshot fails or kv is null (R5 P0/P2)", async () => {
    const bridge = installBridge();
    (window as any).__HERMES_RUNTIME__ = { currentProfile: "restored-work", profileGeneration: 9 };
    const {
      reloadUiStoreForProfile,
      isUiStoreReady,
      readUiValue,
      writeUiValue,
    } = await loadUiStore();

    // 1. Mismatched snapshot owner (`beta` gen 10) rejected as stale for `restored-work` gen 9.
    bridge.uiStoreSnapshot.mockResolvedValueOnce({
      kv: { "hermes.active-profile": "beta", owner: "beta" },
      profile: "beta",
      profileGeneration: 10,
    });
    const stale = await reloadUiStoreForProfile({
      expectedProfile: "restored-work",
      expectedNativeGeneration: 9,
      kvOverrides: { "hermes.active-profile": "restored-work" },
    });
    expect(stale).toEqual({ ok: false, reason: "stale" });

    // 2. Malformed `{ kv: null }` returns explicit failure, skips kvOverrides, and gates persistence.
    bridge.uiStoreSnapshot.mockResolvedValueOnce({ kv: null as any });
    const bad = await reloadUiStoreForProfile({
      expectedProfile: "restored-work",
      expectedNativeGeneration: 9,
      kvOverrides: { "hermes.active-profile": "restored-work" },
    });
    expect(bad).toMatchObject({ ok: false, reason: "invalid-snapshot" });
    expect(isUiStoreReady()).toBe(false);
    expect(readUiValue("hermes.active-profile", "")).toBe("");
    writeUiValue("hermes.active-profile", "restored-work");
    expect(bridge.uiStoreSetKv).not.toHaveBeenCalled();

    // 3. Valid recovery re-enables hydration and persistence.
    bridge.uiStoreSnapshot.mockResolvedValueOnce({
      kv: { "hermes.active-profile": "work" },
      profile: "restored-work",
      profileGeneration: 9,
    });
    const recovered = await reloadUiStoreForProfile({
      expectedProfile: "restored-work",
      expectedNativeGeneration: 9,
      kvOverrides: { "hermes.active-profile": "restored-work" },
    });
    expect(recovered).toEqual({ ok: true, profile: "restored-work", profileGeneration: 9 });
    expect(isUiStoreReady()).toBe(true);
    expect(readUiValue("hermes.active-profile", "")).toBe("restored-work");
    writeUiValue("hermes.active-profile", "restored-work");
    expect(bridge.uiStoreSetKv).toHaveBeenCalledWith({
      key: "hermes.active-profile",
      value: "restored-work",
      profile: "restored-work",
    });
  });

  it("normalizes cloned hermes.active-profile to authoritative native snapshot owner on plain initUiStore (R6 P0-1)", async () => {
    installBridge({
      kv: { "hermes.active-profile": "work", theme: "dark" },
      profile: "restored-work",
      profileGeneration: 9,
    });
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      currentProfile: "restored-work",
      profileGeneration: 9,
    };

    const { initUiStore, readUiValue, isUiStoreReady } = await loadUiStore();
    await initUiStore();

    expect(isUiStoreReady()).toBe(true);
    expect(readUiValue("hermes.active-profile", "")).toBe("restored-work");
    expect(readUiValue("theme", "")).toBe("dark");
  });

  it("blocks cache updates, listener notifications, debounced timers, and IPC writes while loading or after failure (R6 P2)", async () => {
    let resolveSnapshot!: (snap: UiStoreSnapshot) => void;
    const bridge = installBridge({
      kv: { "hermes.active-profile": "alpha", "hermes.app-sidebar-visible": true },
      profile: "alpha",
      profileGeneration: 8,
    });
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      currentProfile: "alpha",
      profileGeneration: 8,
    };
    const {
      initUiStore,
      reloadUiStoreForProfile,
      writeUiValue,
      writeUiValueDebounced,
      readUiValue,
      subscribeUiStore,
      flushUiStore,
    } = await loadUiStore();
    await initUiStore();

    // Hold reload snapshot (`loading` state) after switching runtime to restored-work.
    (window as any).__HERMES_RUNTIME__.currentProfile = "restored-work";
    (window as any).__HERMES_RUNTIME__.profileGeneration = 9;
    bridge.uiStoreSnapshot.mockImplementationOnce(
      () => new Promise<UiStoreSnapshot>((resolve) => { resolveSnapshot = resolve; }),
    );
    const pendingReload = reloadUiStoreForProfile({
      expectedProfile: "restored-work",
      expectedNativeGeneration: 9,
    });

    let notifications = 0;
    const unsub = subscribeUiStore(() => { notifications += 1; });

    // During loading: immediate & debounced writes must be rejected without touching cache, listeners, or alpha SQLite.
    expect(writeUiValue("hermes.app-sidebar-visible", false)).toBe(false);
    expect(writeUiValueDebounced("draft", "edit", 50)).toBe(false);
    expect(notifications).toBe(0);
    expect(readUiValue("hermes.app-sidebar-visible", true)).toBe(true);
    expect(readUiValue("draft", "")).toBe("");
    expect(bridge.uiStoreSetKv).not.toHaveBeenCalled();

    // Now fail the pending snapshot (`failed` state).
    resolveSnapshot({ kv: null as any });
    const res = await pendingReload;
    expect(res).toMatchObject({ ok: false, reason: "invalid-snapshot" });

    notifications = 0;
    expect(writeUiValue("hermes.app-sidebar-visible", false)).toBe(false);
    expect(writeUiValueDebounced("draft", "edit", 50)).toBe(false);
    await flushUiStore();
    expect(notifications).toBe(0);
    expect(readUiValue("hermes.app-sidebar-visible", true)).toBe(true);
    expect(readUiValue("draft", "")).toBe("");
    expect(bridge.uiStoreSetKv).not.toHaveBeenCalled();
    unsub();
  });

  it("rejects delayed pre-restore beta@9 snapshot and preserves gen 10 reconciliation lock while allowing newer beta@11 takeover (R8 P0)", async () => {
    let resolveBeta9!: (snap: UiStoreSnapshot) => void;
    const bridge = installBridge({
      kv: { "hermes.active-profile": "alpha", owner: "alpha" },
      profile: "alpha",
      profileGeneration: 8,
    });
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      currentProfile: "alpha",
      profileGeneration: 8,
    };

    const {
      initUiStore,
      reloadUiStoreForProfile,
      beginProfileReconciliationLock,
      failProfileReconciliationLock,
      isProfileAuthorityLocked,
      isUiStoreReady,
      readUiValue,
    } = await loadUiStore();
    await initUiStore();

    // Beta switch at gen 9 updates runtime and starts beta@9 SQLite snapshot (held).
    (window as any).__HERMES_RUNTIME__.currentProfile = "beta";
    (window as any).__HERMES_RUNTIME__.profileGeneration = 9;
    bridge.uiStoreSnapshot.mockImplementationOnce(
      () => new Promise<UiStoreSnapshot>((resolve) => { resolveBeta9 = resolve; }),
    );
    const pendingBeta9 = reloadUiStoreForProfile({
      expectedProfile: "beta",
      expectedNativeGeneration: 9,
    });

    // Restored clone commits at gen 10 and engages reconciliation lock before beta@9 resolves.
    const token10 = beginProfileReconciliationLock(10, "restored-work");
    expect(token10).not.toBeNull();
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);

    // Delayed beta@9 snapshot lands now: MUST be discarded and MUST NOT clear gen 10's lock.
    resolveBeta9({
      kv: { "hermes.active-profile": "beta", owner: "beta" },
      profile: "beta",
      profileGeneration: 9,
    });
    const beta9Result = await pendingBeta9;
    expect(beta9Result).toEqual({ ok: false, reason: "stale" });
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);
    expect(readUiValue("owner", "")).toBe("alpha");

    // Another late beta@9 reload started AFTER lock must also be rejected as stale.
    const lateBeta9 = await reloadUiStoreForProfile({
      expectedProfile: "beta",
      expectedNativeGeneration: 9,
    });
    expect(lateBeta9).toEqual({ ok: false, reason: "stale" });
    expect(isProfileAuthorityLocked()).toBe(true);

    // Exhausting gen 10 retries must STILL recognize token10 as owner and escalate to unresolved lock.
    expect(failProfileReconciliationLock(token10, 10)).toBe(true);
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);

    // Even after unresolved escalation (runtime still gen 9), a late beta@9 reload stays rejected.
    const postFailBeta9 = await reloadUiStoreForProfile({
      expectedProfile: "beta",
      expectedNativeGeneration: 9,
    });
    expect(postFailBeta9).toEqual({ ok: false, reason: "stale" });
    expect(isProfileAuthorityLocked()).toBe(true);

    // A genuinely newer verified beta@11 switch MUST still be allowed to take over and unlock.
    (window as any).__HERMES_RUNTIME__.currentProfile = "beta";
    (window as any).__HERMES_RUNTIME__.profileGeneration = 11;
    bridge.uiStoreSnapshot.mockResolvedValueOnce({
      kv: { "hermes.active-profile": "beta", owner: "beta-11" },
      profile: "beta",
      profileGeneration: 11,
    });
    const beta11 = await reloadUiStoreForProfile({
      expectedProfile: "beta",
      expectedNativeGeneration: 11,
    });
    expect(beta11).toMatchObject({ ok: true, profile: "beta", profileGeneration: 11 });
    expect(isProfileAuthorityLocked()).toBe(false);
    expect(isUiStoreReady()).toBe(true);
    expect(readUiValue("owner", "")).toBe("beta-11");
  });

  it("keeps writes locked whenever runtime advances past hydrated (profile, generation) even after releasing an older lock token (R9 P0)", async () => {
    const bridge = installBridge({
      kv: { "hermes.active-profile": "beta", owner: "beta-9" },
      profile: "beta",
      profileGeneration: 9,
    });
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      currentProfile: "beta",
      profileGeneration: 9,
    };

    const {
      initUiStore,
      reloadUiStoreForProfile,
      beginProfileReconciliationLock,
      releaseProfileReconciliationLock,
      isProfileAuthorityLocked,
      isUiStoreReady,
      writeUiValue,
      subscribeUiStore,
    } = await loadUiStore();
    const { applyRuntimeConfigUpdate } = await import("./runtime-transition");
    await initUiStore();
    expect(isProfileAuthorityLocked()).toBe(false);
    expect(isUiStoreReady()).toBe(true);

    // Restore commits at gen 10 and locks.
    const token10 = beginProfileReconciliationLock(10, "restored-work");
    expect(token10).not.toBeNull();

    // Runtime observes winning alpha@11 BEFORE alpha's switch_profile reply arrives.
    let notified = 0;
    const unsub = subscribeUiStore(() => { notified += 1; });
    applyRuntimeConfigUpdate(window.__HERMES_RUNTIME__ as any, {
      currentProfile: "alpha",
      profileGeneration: 11,
      backendReady: true,
    });
    expect(notified).toBeGreaterThan(0);

    // Releasing the superseded gen 10 token MUST NOT expose stale hydrated beta@9!
    releaseProfileReconciliationLock(token10);
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);
    expect(writeUiValue("probe", "blocked")).toBe(false);
    expect(bridge.uiStoreSetKv).not.toHaveBeenCalled();

    // Only hydrating matching alpha@11 unlocks the store.
    bridge.uiStoreSnapshot.mockResolvedValueOnce({
      kv: { "hermes.active-profile": "alpha", owner: "alpha-11" },
      profile: "alpha",
      profileGeneration: 11,
    });
    const hydrated = await reloadUiStoreForProfile({
      expectedProfile: "alpha",
      expectedNativeGeneration: 11,
    });
    expect(hydrated).toMatchObject({ ok: true, profile: "alpha", profileGeneration: 11 });
    expect(isProfileAuthorityLocked()).toBe(false);
    expect(isUiStoreReady()).toBe(true);

    // Same-profile generation bump (alpha@11 -> alpha@12) also locks until alpha@12 hydrates.
    applyRuntimeConfigUpdate(window.__HERMES_RUNTIME__ as any, {
      currentProfile: "alpha",
      profileGeneration: 12,
      backendReady: true,
    });
    expect(isProfileAuthorityLocked()).toBe(true);
    expect(isUiStoreReady()).toBe(false);
    unsub();
  });
});

it("forwards the full telemetry window and propagates a failed page without breaking local analytics", async () => {
  const { getUiTurnStatsWindow } = await loadUiStore();
  const query = { sinceMs: 10, untilMs: 20, limit: 3, allProfiles: true, minAllowedMs: 5, afterId: "a" };
  const uiStoreGetTurnStatsWindow = vi.fn().mockRejectedValue(new Error("locked"));
  Object.assign(installBridge(), { uiStoreGetTurnStatsWindow });
  await expect(getUiTurnStatsWindow(query)).rejects.toThrow("locked");
  expect(uiStoreGetTurnStatsWindow).toHaveBeenCalledWith(query);
  expect(await getUiTurnStatsWindow({ sinceMs: 10 })).toEqual([]);
});

it("orders telemetry writes and waits for them before loading another profile", async () => {
  const bridge = installBridge();
  const { __resetUiStoreForTests, writeUiValue, removeUiValue, reloadUiStore } = await loadUiStore();
  __resetUiStoreForTests({});
  const key = "hermes.telemetry-usage-min-allowed-at";
  let release!: () => void;
  bridge.uiStoreSetKv.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  writeUiValue(key, 100);
  removeUiValue(key);
  writeUiValue(key, 200);
  const loading = reloadUiStore();
  expect(bridge.uiStoreRemoveKv).not.toHaveBeenCalled();
  expect(bridge.uiStoreSnapshot).not.toHaveBeenCalled();
  release();
  await loading;
  expect(bridge.uiStoreRemoveKv.mock.invocationCallOrder[0]).toBeLessThan(bridge.uiStoreSetKv.mock.invocationCallOrder[1]!);
  expect(bridge.uiStoreSetKv.mock.invocationCallOrder[1]).toBeLessThan(bridge.uiStoreSnapshot.mock.invocationCallOrder[0]!);
});
