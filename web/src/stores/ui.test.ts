import { createStore } from "jotai/vanilla";
import { beforeEach, describe, expect, it, vi } from "vitest";

async function loadUi(seed: Record<string, unknown> = {}) {
  vi.resetModules();
  const uiStore = await import("@/lib/ui-store");
  uiStore.__resetUiStoreForTests(seed);
  const ui = await import("./ui");
  return { ...ui, uiStore };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("activeSessionIdAtom", () => {
  it("starts null and accepts a string id", async () => {
    const { activeSessionIdAtom } = await loadUi();
    const store = createStore();
    expect(store.get(activeSessionIdAtom)).toBeNull();
    store.set(activeSessionIdAtom, "session-1");
    expect(store.get(activeSessionIdAtom)).toBe("session-1");
  });

  it("persists writes to the UI store and removes the key when cleared", async () => {
    const { activeSessionIdAtom, uiStore } = await loadUi();
    const store = createStore();
    store.set(activeSessionIdAtom, "session-xyz-456");
    expect(uiStore.readUiValue("hermes.active-session-id", null)).toBe("session-xyz-456");
    store.set(activeSessionIdAtom, null);
    expect(uiStore.readUiValue("hermes.active-session-id", "fallback")).toBe("fallback");
  });

  it("restores a persisted active session id after a reload (F5)", async () => {
    const first = await loadUi();
    createStore().set(first.activeSessionIdAtom, "session-persisted-789");
    const second = await loadUi({ "hermes.active-session-id": "session-persisted-789" });
    expect(createStore().get(second.activeSessionIdAtom)).toBe("session-persisted-789");
  });
});

describe("sidebarSearchAtom", () => {
  const ssStore: Record<string, string> = {};
  const mockSessionStorage: Storage = {
    getItem: (key) => ssStore[key] ?? null,
    setItem: (key, value) => {
      ssStore[key] = String(value);
    },
    removeItem: (key) => {
      delete ssStore[key];
    },
    clear: () => {
      Object.keys(ssStore).forEach((k) => delete ssStore[k]);
    },
    get length() {
      return Object.keys(ssStore).length;
    },
    key: (index) => Object.keys(ssStore)[index] ?? null,
  };

  beforeEach(() => {
    Object.keys(ssStore).forEach((k) => delete ssStore[k]);
    vi.stubGlobal("sessionStorage", mockSessionStorage);
  });

  it("defaults to empty string", async () => {
    const { sidebarSearchAtom } = await loadUi();
    const store = createStore();
    expect(store.get(sidebarSearchAtom)).toBe("");
  });

  it("round-trips a search query", async () => {
    const { sidebarSearchAtom } = await loadUi();
    const store = createStore();
    store.set(sidebarSearchAtom, "tavily");
    expect(store.get(sidebarSearchAtom)).toBe("tavily");
  });

  it("persists the query to sessionStorage and removes it when cleared", async () => {
    const { sidebarSearchAtom } = await loadUi();
    const store = createStore();
    store.set(sidebarSearchAtom, "tavily research");
    expect(sessionStorage.getItem("hermes.sidebar-search")).toBe("tavily research");
    store.set(sidebarSearchAtom, "");
    expect(sessionStorage.getItem("hermes.sidebar-search")).toBeNull();
  });

  it("restores the query from sessionStorage after a module reload (F5)", async () => {
    const first = await loadUi();
    createStore().set(first.sidebarSearchAtom, "tavily research");
    // F5: modules reset, sessionStorage survives
    const second = await loadUi();
    expect(createStore().get(second.sidebarSearchAtom)).toBe("tavily research");
  });
});

describe("appSidebarVisibleAtom (persisted)", () => {
  it("defaults to visible and restores a hidden sidebar", async () => {
    const visibleUi = await loadUi();
    expect(createStore().get(visibleUi.appSidebarVisibleAtom)).toBe(true);

    const hiddenUi = await loadUi({ "hermes.app-sidebar-visible": false });
    expect(createStore().get(hiddenUi.appSidebarVisibleAtom)).toBe(false);
  });

  it("persists visibility changes", async () => {
    const { appSidebarVisibleAtom, uiStore } = await loadUi();
    const store = createStore();
    store.set(appSidebarVisibleAtom, false);
    expect(store.get(appSidebarVisibleAtom)).toBe(false);
    expect(uiStore.readUiValue("hermes.app-sidebar-visible", true)).toBe(false);

    store.set(appSidebarVisibleAtom, true);
    expect(uiStore.readUiValue("hermes.app-sidebar-visible", false)).toBe(true);
  });
});

describe("activeProfileAtom (persisted)", () => {
  it("defaults to 'default' when nothing is stored", async () => {
    const { activeProfileAtom } = await loadUi();
    const store = createStore();
    expect(store.get(activeProfileAtom)).toBe("default");
  });

  it("persists writes to the UI store under hermes.active-profile", async () => {
    const { activeProfileAtom, uiStore } = await loadUi();
    const store = createStore();
    store.set(activeProfileAtom, "work");
    expect(uiStore.readUiValue("hermes.active-profile", "")).toBe("work");
  });
});

describe("showReasoningAtom (persisted)", () => {
  it("defaults to false", async () => {
    const { showReasoningAtom } = await loadUi();
    const store = createStore();
    expect(store.get(showReasoningAtom)).toBe(false);
  });

  it("persists boolean toggles", async () => {
    const { showReasoningAtom, uiStore } = await loadUi();
    const store = createStore();
    store.set(showReasoningAtom, true);
    expect(uiStore.readUiValue("hermes.show-reasoning", false)).toBe(true);
    store.set(showReasoningAtom, false);
    expect(uiStore.readUiValue("hermes.show-reasoning", true)).toBe(false);
  });
});

describe("composerSubmitShortcutAtom (persisted)", () => {
  it("defaults to Enter submit when nothing is stored", async () => {
    const { composerSubmitShortcutAtom } = await loadUi();
    const store = createStore();
    expect(store.get(composerSubmitShortcutAtom)).toBe("enter");
  });

  it("restores Ctrl+Enter submit from the UI store", async () => {
    const { composerSubmitShortcutAtom } = await loadUi({
      "hermes.composer-submit-shortcut": "ctrl-enter",
    });
    const store = createStore();
    expect(store.get(composerSubmitShortcutAtom)).toBe("ctrl-enter");
  });

  it("persists shortcut changes and normalizes unsupported values", async () => {
    const { composerSubmitShortcutAtom, uiStore } = await loadUi();
    const store = createStore();
    store.set(composerSubmitShortcutAtom, "ctrl-enter");
    expect(uiStore.readUiValue("hermes.composer-submit-shortcut", "")).toBe("ctrl-enter");

    store.set(composerSubmitShortcutAtom, "shift-enter" as never);
    expect(store.get(composerSubmitShortcutAtom)).toBe("enter");
    expect(uiStore.readUiValue("hermes.composer-submit-shortcut", "")).toBe("enter");
  });
});

describe("conversationWidthModeAtom (persisted)", () => {
  it("defaults to large when nothing is stored", async () => {
    const { conversationWidthModeAtom } = await loadUi();
    const store = createStore();
    expect(store.get(conversationWidthModeAtom)).toBe("large");
  });

  it("restores a supported width from the UI store", async () => {
    const { conversationWidthModeAtom } = await loadUi({
      "hermes.conversation-width": "large",
    });
    const store = createStore();
    expect(store.get(conversationWidthModeAtom)).toBe("large");
  });

  it("normalizes unsupported stored and written values back to large", async () => {
    const { conversationWidthModeAtom, uiStore } = await loadUi({
      "hermes.conversation-width": "wide",
    });
    const store = createStore();
    expect(store.get(conversationWidthModeAtom)).toBe("large");

    store.set(conversationWidthModeAtom, "full");
    expect(uiStore.readUiValue("hermes.conversation-width", "")).toBe("full");

    store.set(conversationWidthModeAtom, "tiny" as never);
    expect(store.get(conversationWidthModeAtom)).toBe("large");
    expect(uiStore.readUiValue("hermes.conversation-width", "")).toBe("large");
  });

  it("maps the four width modes to concrete CSS max-width values", async () => {
    const { conversationWidthMaxWidth } = await loadUi();
    expect(conversationWidthMaxWidth("small")).toBe("780px");
    expect(conversationWidthMaxWidth("medium")).toBe("960px");
    expect(conversationWidthMaxWidth("large")).toBe("1008px");
    expect(conversationWidthMaxWidth("full")).toBe("100%");
  });
});

describe("conversationFontSizeAtom (persisted)", () => {
  it("defaults to standard when nothing is stored", async () => {
    const { conversationFontSizeAtom } = await loadUi();
    const store = createStore();
    expect(store.get(conversationFontSizeAtom)).toBe("standard");
  });

  it("restores a supported font size from the UI store", async () => {
    const { conversationFontSizeAtom } = await loadUi({
      "hermes.conversation-font-size": "large",
    });
    const store = createStore();
    expect(store.get(conversationFontSizeAtom)).toBe("large");
  });

  it("persists font size changes and normalizes unsupported values", async () => {
    const { conversationFontSizeAtom, uiStore } = await loadUi({
      "hermes.conversation-font-size": "tiny",
    });
    const store = createStore();
    expect(store.get(conversationFontSizeAtom)).toBe("standard");

    store.set(conversationFontSizeAtom, "small");
    expect(uiStore.readUiValue("hermes.conversation-font-size", "")).toBe("small");

    store.set(conversationFontSizeAtom, "huge" as never);
    expect(store.get(conversationFontSizeAtom)).toBe("standard");
    expect(uiStore.readUiValue("hermes.conversation-font-size", "")).toBe("standard");
  });

  it("maps the three font size modes to concrete CSS variables", async () => {
    const { conversationFontSizeVars } = await loadUi();
    expect(conversationFontSizeVars("small")).toEqual({ fontSize: "13px", lineHeight: "1.72" });
    expect(conversationFontSizeVars("standard")).toEqual({ fontSize: "14px", lineHeight: "1.78" });
    expect(conversationFontSizeVars("large")).toEqual({ fontSize: "15.5px", lineHeight: "1.82" });
  });
});

describe("notification settings atoms (persisted)", () => {
  const atomKeyPairs = [
    ["notifySystemAtom", "hermes.notify-system"],
    ["notifySoundAtom", "hermes.notify-sound"],
    ["notifyOnCompleteAtom", "hermes.notify-on-complete"],
    ["notifyOnApprovalAtom", "hermes.notify-on-approval"],
    ["notifyOnlyBackgroundAtom", "hermes.notify-only-background"],
  ] as const;

  it("all five toggles default to enabled", async () => {
    const ui = await loadUi();
    const store = createStore();
    for (const [atomName] of atomKeyPairs) {
      expect(store.get(ui[atomName])).toBe(true);
    }
  });

  it("persists toggles under their hermes.notify-* keys", async () => {
    const ui = await loadUi();
    const store = createStore();
    for (const [atomName, key] of atomKeyPairs) {
      store.set(ui[atomName], false);
      expect(ui.uiStore.readUiValue(key, true)).toBe(false);
      store.set(ui[atomName], true);
      expect(ui.uiStore.readUiValue(key, false)).toBe(true);
    }
  });

  it("restores stored false values and treats non-boolean junk as enabled", async () => {
    const ui = await loadUi({
      "hermes.notify-system": false,
      "hermes.notify-sound": "yes",
    });
    const store = createStore();
    expect(store.get(ui.notifySystemAtom)).toBe(false);
    expect(store.get(ui.notifySoundAtom)).toBe(true);
  });

  it("readNotificationSettings mirrors the persisted kv values", async () => {
    const ui = await loadUi({ "hermes.notify-on-complete": false });
    expect(ui.readNotificationSettings()).toEqual({
      system: true,
      sound: true,
      onComplete: false,
      onApproval: true,
      onCron: true,
      onlyBackground: true,
    });

    const store = createStore();
    store.set(ui.notifyOnlyBackgroundAtom, false);
    expect(ui.readNotificationSettings().onlyBackground).toBe(false);
  });
});

describe("profileSwitchingAtom", () => {
  it("defaults to { active: false }", async () => {
    const { profileSwitchingAtom } = await loadUi();
    const store = createStore();
    expect(store.get(profileSwitchingAtom)).toEqual({ active: false });
  });

  it("carries the targetName when activating", async () => {
    const { profileSwitchingAtom } = await loadUi();
    const store = createStore();
    store.set(profileSwitchingAtom, { active: true, targetName: "work" });
    expect(store.get(profileSwitchingAtom)).toEqual({
      active: true,
      targetName: "work",
    });
  });

  it("notifies subscribers on each change", async () => {
    const { profileSwitchingAtom } = await loadUi();
    const store = createStore();
    let calls = 0;
    const unsubscribe = store.sub(profileSwitchingAtom, () => {
      calls += 1;
    });
    store.set(profileSwitchingAtom, { active: true, targetName: "a" });
    store.set(profileSwitchingAtom, { active: false });
    unsubscribe();
    expect(calls).toBe(2);
  });
});

describe("runtimeUpdatingAtom", () => {
  it("defaults to { active: false }", async () => {
    const { runtimeUpdatingAtom } = await loadUi();
    const store = createStore();
    expect(store.get(runtimeUpdatingAtom)).toEqual({ active: false });
  });

  it("carries the mode when activating", async () => {
    const { runtimeUpdatingAtom } = await loadUi();
    const store = createStore();
    store.set(runtimeUpdatingAtom, { active: true, mode: "install" });
    expect(store.get(runtimeUpdatingAtom)).toEqual({ active: true, mode: "install" });
    store.set(runtimeUpdatingAtom, { active: true, mode: "rollback" });
    expect(store.get(runtimeUpdatingAtom)).toEqual({ active: true, mode: "rollback" });
  });
});

describe("assistant display profile atoms (persisted)", () => {
  it("defaults to Hermes and restores a saved custom name", async () => {
    const { assistantDisplayNameAtom } = await loadUi();
    const store = createStore();
    expect(store.get(assistantDisplayNameAtom)).toBe("Hermes");

    const restored = await loadUi({ "hermes.assistant-display-name": "Claudia" });
    const restoredStore = createStore();
    expect(restoredStore.get(restored.assistantDisplayNameAtom)).toBe("Claudia");
  });

  it("trims, limits and persists custom assistant names", async () => {
    const { assistantDisplayNameAtom, uiStore } = await loadUi();
    const store = createStore();
    store.set(assistantDisplayNameAtom, "  Claudia   Agent  ");
    expect(store.get(assistantDisplayNameAtom)).toBe("Claudia Agent");
    expect(uiStore.readUiValue("hermes.assistant-display-name", "")).toBe("Claudia Agent");

    store.set(assistantDisplayNameAtom, "");
    expect(store.get(assistantDisplayNameAtom)).toBe("Hermes");
    expect(uiStore.readUiValue("hermes.assistant-display-name", "fallback")).toBe("");
  });

  it("accepts raster base64 image data URLs and rejects svg+xml, arbitrary URLs, and control characters", async () => {
    const { assistantAvatarDataUrlAtom, normalizeAssistantAvatarDataUrl, uiStore } = await loadUi();
    const store = createStore();

    for (const valid of [
      "data:image/png;base64,AAAA",
      "data:image/jpeg;base64,/9j/4AAQ",
      "data:image/jpg;base64,/9j/4AAQ",
      "data:image/gif;base64,R0lGODlh",
      "data:image/webp;base64,UklGRg==",
      "data:image/avif;base64,AAAAIGZ0eXA=",
    ]) {
      expect(normalizeAssistantAvatarDataUrl(valid)).toBe(valid);
    }

    const avatar = "data:image/png;base64,AAAA";
    store.set(assistantAvatarDataUrlAtom, avatar);
    expect(store.get(assistantAvatarDataUrlAtom)).toBe(avatar);
    expect(uiStore.readUiValue("hermes.assistant-avatar-data-url", "")).toBe(avatar);

    for (const unsafe of [
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
      "https://example.test/avatar.png",
      "http://example.test/avatar.png",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "data:image/png;base64,AA\nBB",
      "data:image/png;base64,AA\rBB",
      "data:image/png;base64,AA\u0000BB",
    ]) {
      expect(normalizeAssistantAvatarDataUrl(unsafe)).toBe("");
      store.set(assistantAvatarDataUrlAtom, unsafe);
      expect(store.get(assistantAvatarDataUrlAtom)).toBe("");
      expect(uiStore.readUiValue("hermes.assistant-avatar-data-url", "fallback")).toBe("");
    }
  });

  it("falls back to the default blob avatar with theme-aware background when unset", async () => {
    const {
      DEFAULT_ASSISTANT_BLOB_ID,
      assistantAvatarDataUrlAtom,
      assistantAvatarEffectiveAtom,
    } = await loadUi();
    const { DEFAULT_THEME_CONFIG, themeAtom } = await import("@hermes/shared-ui");
    const { blobAvatar, blobIdOf } = await import("@/lib/bots/blob-avatars");
    const store = createStore();

    expect(DEFAULT_ASSISTANT_BLOB_ID).toBe(blobIdOf("default"));

    const lightUrl = store.get(assistantAvatarEffectiveAtom);
    expect(lightUrl.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    const lightSvg = decodeURIComponent(lightUrl.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
    expect(lightSvg).toContain('<rect width="64" height="64" fill="#ececeb"/>');
    expect(lightSvg).toContain(
      blobAvatar(DEFAULT_ASSISTANT_BLOB_ID).svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, ""),
    );

    store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: "dark-modern" });
    const darkSvg = decodeURIComponent(
      store.get(assistantAvatarEffectiveAtom).replace(/^data:image\/svg\+xml;charset=utf-8,/, ""),
    );
    expect(darkSvg).toContain('<rect width="64" height="64" fill="#2a2a2a"/>');

    const customAvatar = "data:image/png;base64,AAAA";
    store.set(assistantAvatarDataUrlAtom, customAvatar);
    expect(store.get(assistantAvatarEffectiveAtom)).toBe(customAvatar);

    store.set(assistantAvatarDataUrlAtom, "");
    expect(store.get(assistantAvatarEffectiveAtom)).toContain("data:image/svg+xml;charset=utf-8,");
  });
});

describe("persisted atoms follow late ui-store hydration (#480)", () => {
  it("restores common settings when the snapshot arrives after module evaluation", async () => {
    const {
      assistantAvatarDataUrlAtom,
      assistantDisplayNameAtom,
      composerSubmitShortcutAtom,
      conversationFontSizeAtom,
      conversationWidthModeAtom,
      showReasoningAtom,
      uiStore,
    } = await loadUi();
    const store = createStore();
    const atoms = [
      showReasoningAtom,
      composerSubmitShortcutAtom,
      assistantDisplayNameAtom,
      assistantAvatarDataUrlAtom,
      conversationWidthModeAtom,
      conversationFontSizeAtom,
    ] as const;
    const unsubscribes = atoms.map((targetAtom) => store.sub(targetAtom, () => {}));

    expect(store.get(showReasoningAtom)).toBe(false);
    expect(store.get(composerSubmitShortcutAtom)).toBe("enter");
    expect(store.get(assistantDisplayNameAtom)).toBe("Hermes");
    expect(store.get(assistantAvatarDataUrlAtom)).toBe("");
    expect(store.get(conversationWidthModeAtom)).toBe("large");
    expect(store.get(conversationFontSizeAtom)).toBe("standard");

    const avatar = "data:image/png;base64,AAAA";
    uiStore.__resetUiStoreForTests({
      "hermes.show-reasoning": true,
      "hermes.composer-submit-shortcut": "ctrl-enter",
      "hermes.assistant-display-name": "Claudia",
      "hermes.assistant-avatar-data-url": avatar,
      "hermes.conversation-width": "small",
      "hermes.conversation-font-size": "large",
    });

    expect(store.get(showReasoningAtom)).toBe(true);
    expect(store.get(composerSubmitShortcutAtom)).toBe("ctrl-enter");
    expect(store.get(assistantDisplayNameAtom)).toBe("Claudia");
    expect(store.get(assistantAvatarDataUrlAtom)).toBe(avatar);
    expect(store.get(conversationWidthModeAtom)).toBe("small");
    expect(store.get(conversationFontSizeAtom)).toBe("large");
    unsubscribes.forEach((unsubscribe) => unsubscribe());
  });

  it("reads hydrated values on first mount without another notification", async () => {
    const { composerSubmitShortcutAtom, showReasoningAtom, uiStore } = await loadUi();
    uiStore.__resetUiStoreForTests({
      "hermes.show-reasoning": true,
      "hermes.composer-submit-shortcut": "ctrl-enter",
    });

    const store = createStore();
    const unsubscribes = [
      store.sub(showReasoningAtom, () => {}),
      store.sub(composerSubmitShortcutAtom, () => {}),
    ];
    expect(store.get(showReasoningAtom)).toBe(true);
    expect(store.get(composerSubmitShortcutAtom)).toBe("ctrl-enter");
    unsubscribes.forEach((unsubscribe) => unsubscribe());
  });
});
