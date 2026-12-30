// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { buildXtermTheme } from "./terminal-theme";

const oscHandlers = new Map<number, (data: string) => boolean>();
const mockOptions: Record<string, unknown> = {};
const mockDispose = vi.fn();

vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    unicode = { activeVersion: "6" };
    parser = {
      registerOscHandler: (ident: number, cb: (data: string) => boolean) => {
        oscHandlers.set(ident, cb);
        return { dispose: () => oscHandlers.delete(ident) };
      },
    };
    constructor(opts: Record<string, unknown>) {
      Object.assign(mockOptions, opts);
      this.options = mockOptions;
    }
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    onSelectionChange() {
      return { dispose() {} };
    }
    onData() {
      return { dispose() {} };
    }
    getSelection() {
      return "";
    }
    hasSelection() {
      return false;
    }
    clearSelection() {}
    clear() {}
    focus() {}
    write() {}
    writeln() {}
    paste() {}
    selectAll() {}
    dispose() {
      mockDispose();
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {
      return { dispose() {} };
    }
    findNext() {
      return false;
    }
    findPrevious() {
      return false;
    }
    clearDecorations() {}
  },
}));
vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class {
    serialize() {
      return "";
    }
  },
}));
vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {},
}));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {},
}));
vi.mock("./terminal-webgl-gate", () => ({
  probeWebglSupport: () => ({ supported: false, reason: "test" }),
  releaseWebglContexts: vi.fn(),
}));

import { createTerminalEngine } from "./terminal-engine";

describe("createTerminalEngine OSC 10/11 & dynamic contrast (V2.1)", () => {
  it("answers OSC 10/11 queries dynamically and updates minimumContrastRatio & fontSize live", () => {
    oscHandlers.clear();
    const sent: string[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);

    const light = buildXtermTheme("light");
    const dark = buildXtermTheme("dark");

    const engine = createTerminalEngine(container, light, {
      initialFontSize: 13,
      onData: (data) => sent.push(data),
      onResize: vi.fn(),
      onOpenSearch: vi.fn(),
      onCloseActiveTab: vi.fn(),
      getTabCount: () => 1,
    });

    try {
      expect(mockOptions.minimumContrastRatio).toBe(4.5);
      expect(mockOptions.fontSize).toBe(13);

      // OSC 10 & 11 queries in light mode -> pure white bg & ink fg
      expect(oscHandlers.get(10)?.("?")).toBe(true);
      expect(oscHandlers.get(11)?.("?")).toBe(true);
      expect(sent).toEqual([
        "\x1b]10;rgb:1818/1818/1b1b\x1b\\",
        "\x1b]11;rgb:ffff/ffff/ffff\x1b\\",
      ]);

      // Hot-swap to dark theme -> minimumContrastRatio drops to 3.0 & OSC replies update immediately
      sent.length = 0;
      engine.setTheme(dark);
      expect(mockOptions.minimumContrastRatio).toBe(3.0);
      expect(oscHandlers.get(10)?.("?")).toBe(true);
      expect(oscHandlers.get(11)?.("?")).toBe(true);
      expect(sent).toEqual([
        "\x1b]10;rgb:eded/eded/ebeb\x1b\\",
        "\x1b]11;rgb:1111/1111/1111\x1b\\",
      ]);

      // Suppressing OSC color replies consumes the query cleanly without emitting onData
      sent.length = 0;
      engine.setOscColorReplyEnabled(false);
      expect(oscHandlers.get(10)?.("?")).toBe(true);
      expect(oscHandlers.get(11)?.("?")).toBe(true);
      expect(sent).toEqual([]);

      engine.setOscColorReplyEnabled(true);
      expect(oscHandlers.get(11)?.("?")).toBe(true);
      expect(sent).toEqual(["\x1b]11;rgb:1111/1111/1111\x1b\\"]);

      // Non-query OSC data is ignored
      expect(oscHandlers.get(11)?.("rgb:0000/0000/0000")).toBe(false);

      // Font-size scaling clamps to 11..18
      engine.setFontSize(16);
      expect(mockOptions.fontSize).toBe(16);
      engine.setFontSize(40);
      expect(mockOptions.fontSize).toBe(18);
      engine.setFontSize(4);
      expect(mockOptions.fontSize).toBe(11);
    } finally {
      engine.dispose();
      container.remove();
    }
  });
});
