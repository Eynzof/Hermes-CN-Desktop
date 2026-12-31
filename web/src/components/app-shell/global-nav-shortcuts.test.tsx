// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewPanelStorageKey } from "@/hooks/use-session-preview-panel";
import { invalidateAttachedSessions, rememberSessionMapping } from "@/lib/session-map";
import { __resetUiStoreForTests, readUiValue, writeUiValue } from "@/lib/ui-store";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import {
  shortcutCheatsheetOpenAtom,
  sidebarCollapsedAtom,
  sidebarPeekingAtom,
  visibleSidebarSessionsAtom,
} from "@/stores/sidebar-collapse";
import { activeSessionIdAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { GlobalNavigationShortcuts, resolveOpenPreviewRailTarget } from "./global-nav-shortcuts";

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

function setOs(os: "macos" | "windows") {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: os === "macos" ? "MacIntel" : "Win32",
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: os === "macos" ? "Macintosh; Intel Mac OS X" : "Windows NT 10.0; Win64",
  });
}

function renderHarness(initialEntries: string[], store = createStore()) {
  const utils = render(
    <JotaiProvider store={store}>
      <MemoryRouter initialEntries={initialEntries} initialIndex={initialEntries.length - 1}>
        <GlobalNavigationShortcuts />
        <LocationProbe />
        <Routes>
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </JotaiProvider>,
  );
  return { ...utils, store };
}

beforeEach(() => {
  __resetUiStoreForTests();
  setOs("macos");
});

afterEach(() => {
  cleanup();
  __resetUiStoreForTests();
});

describe("GlobalNavigationShortcuts (1.14)", () => {
  it("handles ⌘\\, ⌘N, ⌘[, ⌘], ⌥↑/⌥↓ (in visible sidebar order), ⌘,, and ⌘/ on macOS", () => {
    const store = createStore();
    store.set(visibleSidebarSessionsAtom, [
      { id: "s1", profile: "default" },
      { id: "s2", profile: "work" },
      { id: "s3", profile: "default" },
    ]);
    store.set(activeSessionIdAtom, "s2");

    renderHarness(["/common", "/tasks/s2?profile=work"], store);
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/s2?profile=work");

    // ⌘\ toggles sidebar collapse
    act(() => {
      fireEvent.keyDown(window, { key: "\\", code: "Backslash", metaKey: true });
    });
    expect(store.get(sidebarCollapsedAtom)).toBe(true);

    // ⌥↑ steps to previous visible session (s1)
    act(() => {
      fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/s1");
    expect(store.get(activeSessionIdAtom)).toBe("s1");

    // ⌥↓ steps to next visible session (s2 in profile work)
    act(() => {
      fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/s2?profile=work");

    // ⌘[ navigates history back, ⌘] navigates history forward
    act(() => {
      fireEvent.keyDown(window, { key: "[", code: "BracketLeft", metaKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/s1");

    act(() => {
      fireEvent.keyDown(window, { key: "]", code: "BracketRight", metaKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/s2?profile=work");

    // ⌘N navigates to new chat (/)
    act(() => {
      fireEvent.keyDown(window, { key: "n", metaKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/");
    expect(store.get(activeSessionIdAtom)).toBeNull();

    // ⌘, opens Settings (/common)
    act(() => {
      fireEvent.keyDown(window, { key: ",", code: "Comma", metaKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/common");

    // ⌘/ toggles shortcut cheatsheet dialog
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(false);
    act(() => {
      fireEvent.keyDown(window, { key: "/", code: "Slash", metaKey: true });
    });
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(true);
  });

  it("handles Windows/Linux shortcuts (Ctrl+\\, Ctrl+N, Alt+←/→, Ctrl+,, Ctrl+/)", () => {
    setOs("windows");
    const store = createStore();
    renderHarness(["/common", "/tasks/s1"], store);

    act(() => {
      fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    });
    expect(store.get(sidebarCollapsedAtom)).toBe(true);

    act(() => {
      fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/common");

    act(() => {
      fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/s1");

    act(() => {
      fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/");

    act(() => {
      fireEvent.keyDown(window, { key: ",", code: "Comma", ctrlKey: true });
    });
    expect(screen.getByTestId("loc").textContent).toBe("/common");

    act(() => {
      fireEvent.keyDown(window, { key: "/", code: "Slash", ctrlKey: true });
    });
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(true);
  });

  it("⌘⇧W closes open Preview Rail with preventDefault() and leaves default close untouched when Preview Rail is closed", () => {
    const store = createStore();
    const storageKey = previewPanelStorageKey("default", "sess-1");
    writeUiValue(storageKey, "files");

    renderHarness(["/tasks/sess-1?panel=files"], store);

    expect(fireEvent.keyDown(window, { key: "w", metaKey: true })).toBe(true);
    expect(readUiValue(storageKey, null)).toBe("files");

    // Preview Rail is open -> ⌘⇧W intercepts, calls preventDefault(), clears storage key & ?panel param
    const closeOpenEvent = new KeyboardEvent("keydown", {
      key: "w", shiftKey: true,
      metaKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(closeOpenEvent);
    });
    expect(closeOpenEvent.defaultPrevented).toBe(true);
    expect(readUiValue(storageKey, null)).toBeNull();
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/sess-1");

    // Preview Rail is now closed -> ⌘⇧W must NOT preventDefault()
    const closeWhenClosedEvent = new KeyboardEvent("keydown", {
      key: "w", shiftKey: true,
      metaKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(closeWhenClosedEvent);
    });
    expect(closeWhenClosedEvent.defaultPrevented).toBe(false);
  });

  it("uses Shift+W only on Windows, and opens help with ? only outside editors and overlays", () => {
    setOs("windows");
    const store = createStore();
    const storageKey = previewPanelStorageKey("default", "sess-1");
    writeUiValue(storageKey, "files");
    renderHarness(["/tasks/sess-1?panel=files"], store);
    expect(fireEvent.keyDown(window, { key: "w", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: "W", ctrlKey: true, shiftKey: true })).toBe(false);
    expect(readUiValue(storageKey, null)).toBeNull();
    for (const tag of ["textarea", "input", "div", "dialog"]) {
      const el = document.createElement(tag);
      if (tag === "div") el.className = "xterm";
      if (tag === "dialog") el.setAttribute("open", "");
      document.body.append(el);
      expect(fireEvent.keyDown(el, { key: "?", shiftKey: true })).toBe(true);
      el.remove();
    }
    expect(fireEvent.keyDown(window, { key: "?", shiftKey: true })).toBe(false);
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(true);
  });

  it("enforces strict IME and editable-field guards so text typing is never hijacked", () => {
    const store = createStore();
    store.set(visibleSidebarSessionsAtom, [
      { id: "s1", profile: "default" },
      { id: "s2", profile: "default" },
    ]);
    renderHarness(["/tasks/s1"], store);

    // IME composing blocks even ⌘\ and ⌘/
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "\\", code: "Backslash", metaKey: true, isComposing: true }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", code: "Slash", metaKey: true, keyCode: 229 }),
      );
    });
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(false);

    // Inside textarea: ⌥↓, ⌘[, and ⌘N must NOT hijack text editing
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    try {
      act(() => {
        fireEvent.keyDown(textarea, { key: "ArrowDown", altKey: true });
        fireEvent.keyDown(textarea, { key: "[", code: "BracketLeft", metaKey: true });
        fireEvent.keyDown(textarea, { key: "n", metaKey: true });
      });
      expect(screen.getByTestId("loc").textContent).toBe("/tasks/s1");
    } finally {
      textarea.remove();
    }

    // Inside CodeMirror (.cm-content): ⌘/ must not hijack editor line-comment shortcut
    const cm = document.createElement("div");
    cm.className = "cm-content";
    document.body.appendChild(cm);
    try {
      act(() => {
        fireEvent.keyDown(cm, { key: "/", code: "Slash", metaKey: true });
      });
      expect(store.get(shortcutCheatsheetOpenAtom)).toBe(false);
    } finally {
      cm.remove();
    }

    // Escape dismisses active sidebar peek
    store.set(sidebarPeekingAtom, true);
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(store.get(sidebarPeekingAtom)).toBe(false);
  });

  it("P0-2 & P1-4: layered Escape yields to inputs/dialogs/menus, nav shortcuts yield to modals, ⌘⇧W ignores dirty flag on non-files tab, and ⌥↑/↓ matches gateway alias IDs", () => {
    const store = createStore();
    store.set(visibleSidebarSessionsAtom, [
      { id: "pers-1", profile: "default" },
      { id: "pers-2", profile: "default" },
      { id: "pers-3", profile: "default" },
    ]);
    rememberSessionMapping("gw-alias-2", "pers-2");

    try {
      renderHarness(["/tasks/gw-alias-2"], store);

      // P1-4: ⌥↓ from gateway alias URL resolves persistent ID pers-2 -> jumps to pers-3 (not pers-1!)
      act(() => {
        fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
      });
      expect(screen.getByTestId("loc").textContent).toBe("/tasks/pers-3");

      // P0-2: Escape while focus is inside an input OR a dialog/menu exists in DOM must NOT dismiss sidebar peek
      store.set(sidebarPeekingAtom, true);
      const input = document.createElement("input");
      document.body.appendChild(input);
      try {
        act(() => {
          fireEvent.keyDown(input, { key: "Escape" });
        });
        expect(store.get(sidebarPeekingAtom)).toBe(true);
      } finally {
        input.remove();
      }

      const modal = document.createElement("div");
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      document.body.appendChild(modal);
      try {
        // Both Escape and nav shortcuts (⌘N, ⌘,) yield while blocking modal is present
        act(() => {
          fireEvent.keyDown(window, { key: "Escape" });
          fireEvent.keyDown(window, { key: "n", metaKey: true });
          fireEvent.keyDown(window, { key: ",", code: "Comma", metaKey: true });
        });
        expect(store.get(sidebarPeekingAtom)).toBe(true);
        expect(screen.getByTestId("loc").textContent).toBe("/tasks/pers-3");
      } finally {
        modal.remove();
      }

      // P1-4: ⌘⇧W on non-"files" tab closes immediately even if previewEditorDirtyAtom is stale true
      const storageKey = previewPanelStorageKey("default", "pers-3");
      writeUiValue(storageKey, "logs");
      store.set(previewEditorDirtyAtom, true);
      const closeLogsEvent = new KeyboardEvent("keydown", {
        key: "w", shiftKey: true,
        metaKey: true,
        cancelable: true,
      });
      act(() => {
        window.dispatchEvent(closeLogsEvent);
      });
      expect(closeLogsEvent.defaultPrevented).toBe(true);
      expect(readUiValue(storageKey, null)).toBeNull();
    } finally {
      invalidateAttachedSessions();
    }
  });

  it("H284b: preserves both 'review' and 'terminal' preview panels and guards dirty 'files' on ⌘⇧W", () => {
    const store = createStore();
    const storageKey = previewPanelStorageKey("default", "sess-legacy");

    writeUiValue(storageKey, "review");
    expect(resolveOpenPreviewRailTarget("/tasks/sess-legacy", "", "default")).toEqual({
      storageKey,
      hasUrlParam: false,
      activePanel: "review",
    });

    writeUiValue(storageKey, "terminal");
    expect(resolveOpenPreviewRailTarget("/tasks/sess-legacy", "", "default")).toEqual({
      storageKey,
      hasUrlParam: false,
      activePanel: "terminal",
    });

    // With persisted "files" and dirty editor, ⌘⇧W must open discard confirm instead of closing silently
    writeUiValue(storageKey, "files");
    store.set(previewEditorDirtyAtom, true);
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/sess-legacy"]}>
          <ConfirmProvider>
            <GlobalNavigationShortcuts />
            <LocationProbe />
          </ConfirmProvider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const event = new KeyboardEvent("keydown", { key: "w", shiftKey: true, metaKey: true, cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    // Storage key must remain intact until user confirms discard
    expect(readUiValue(storageKey, null)).toBe("files");
    expect(screen.getByText("放弃未保存的修改？")).toBeTruthy();

    // Ctrl+` no longer intercepts globally now that bottom terminal dock is removed
    const backquoteEvent = new KeyboardEvent("keydown", {
      key: "`",
      code: "Backquote",
      ctrlKey: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(backquoteEvent);
    });
    expect(backquoteEvent.defaultPrevented).toBe(false);
  });
});
