// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { composerSubmitShortcutAtom } from "@/stores/ui";
import { ShortcutCheatsheetDialog } from "./shortcut-cheatsheet-dialog";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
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

beforeEach(() => {
  __resetUiStoreForTests();
  setOs("macos");
});

afterEach(() => {
  cleanup();
  __resetUiStoreForTests();
});

describe("ShortcutCheatsheetDialog (1.14)", () => {
  it("renders auto-generated groups with platform-correct keycaps and current send-key preference", () => {
    const unsubs = [
      registerGlobalShortcut({
        id: "nav.new-chat",
        label: "新建对话",
        group: "navigation",
        keys: { mac: "⌘N", other: "Ctrl+N" },
        handler: () => false,
      }),
      registerGlobalShortcut({
        id: "panel.sidebar-toggle",
        label: "折叠 / 展开侧边栏",
        group: "panels",
        keys: { mac: "⌘\\", other: "Ctrl+\\" },
        handler: () => false,
      }),
    ];

    try {
      const store = createStore();
      store.set(shortcutCheatsheetOpenAtom, true);
      store.set(composerSubmitShortcutAtom, "enter");

      const { rerender } = render(
        <JotaiProvider store={store}>
          <MemoryRouter initialEntries={["/"]}>
            <ShortcutCheatsheetDialog />
            <LocationProbe />
            <Routes>
              <Route path="*" element={null} />
            </Routes>
          </MemoryRouter>
        </JotaiProvider>,
      );

      const dialog = screen.getByTestId("shortcut-cheatsheet-dialog");
      expect(within(dialog).getByText("全局导航")).toBeTruthy();
      expect(within(dialog).getByText("对话与输入")).toBeTruthy();
      expect(within(dialog).getByText("预览与终端")).toBeTruthy();
      expect(within(dialog).getByText("编辑器与看板")).toBeTruthy();
      for (const chord of ["⌘⇧W", "⌘⇧A", "⌘.", "⌘L", "⌘/", "⌘F", "⌘B", "⌘⇧C", "⌘J", "⌘↓", "⌘U", "⌘⇧E"]) {
        expect(within(dialog).getAllByText(chord).length).toBeGreaterThan(0);
      }
      expect(dialog.textContent).not.toContain("Ctrl+");
      expect(within(dialog).getByText("⌘N")).toBeTruthy();
      expect(within(dialog).getByText("⌘\\")).toBeTruthy();
      expect(screen.getByTestId("shortcut-send-preference").textContent).toContain("Enter 发送");

      // Switch to Windows + ctrl-enter preference -> keycaps & preference update
      setOs("windows");
      store.set(composerSubmitShortcutAtom, "ctrl-enter");
      rerender(
        <JotaiProvider store={store}>
          <MemoryRouter initialEntries={["/"]}>
            <ShortcutCheatsheetDialog />
            <LocationProbe />
            <Routes>
              <Route path="*" element={null} />
            </Routes>
          </MemoryRouter>
        </JotaiProvider>,
      );

      for (const chord of ["Ctrl+Shift+W", "Ctrl+Shift+A", "Ctrl+.", "Ctrl+L", "Ctrl+/", "Ctrl+F", "Ctrl+B", "Ctrl+J"]) {
        expect(within(dialog).getAllByText(chord).length).toBeGreaterThan(0);
      }
      expect(dialog.textContent).not.toMatch(/[⌘⌥⌃⇧]/);
      expect(within(dialog).getByText("Ctrl+N")).toBeTruthy();
      expect(within(dialog).getByText("Ctrl+\\")).toBeTruthy();
      expect(screen.getByTestId("shortcut-send-preference").textContent).toContain("Ctrl+Enter 发送");

      // Clicking "调整发送键" closes dialog and navigates to /common
      fireEvent.click(within(dialog).getByRole("button", { name: "调整发送键" }));
      expect(store.get(shortcutCheatsheetOpenAtom)).toBe(false);
      expect(screen.getByTestId("loc").textContent).toBe("/common");
    } finally {
      for (const unsub of unsubs) unsub();
    }
  });
});
