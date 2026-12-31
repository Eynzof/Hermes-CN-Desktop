// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalEngineController } from "./terminal-engine";
import { buildXtermTheme } from "./terminal-theme";

// Exercise xterm's real keydown/keypress/input/CompositionHelper listeners, not a mock.
let engine: TerminalEngineController;
let helper: HTMLTextAreaElement;
let sent: string[];

beforeEach(async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh AppleWebKit/605.1.15");
  vi.stubGlobal("matchMedia", () => ({ addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { createTerminalEngine } = await import("./terminal-engine");
  const host = document.createElement("div");
  document.body.appendChild(host);
  sent = [];
  engine = createTerminalEngine(host, buildXtermTheme("dark"), {
    onData: (s) => sent.push(s),
    onResize: vi.fn(),
    onOpenSearch: vi.fn(),
    onCloseActiveTab: vi.fn(),
    getTabCount: () => 1,
  });
  helper = engine.terminal.textarea!;
});

afterEach(() => {
  engine?.dispose();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function key(type: string, key: string, keyCode: number) {
  helper.dispatchEvent(new KeyboardEvent(type, {
    key, keyCode, charCode: type === "keypress" ? keyCode : 0, bubbles: true, cancelable: true,
  }));
}

function insert(data: string, inputType = "insertText", isComposing = false, composed = true) {
  const init = { data, inputType, isComposing, bubbles: true, composed };
  if (!helper.dispatchEvent(new InputEvent("beforeinput", { ...init, cancelable: true }))) return;
  helper.value += data;
  helper.dispatchEvent(new InputEvent("input", init));
}

describe("WebKit terminal text commits", () => {
  it("keeps insertText between keydown and keyup, even when it repeats the held letter", () => {
    key("keydown", "h", 72);
    insert("e");
    key("keyup", "h", 72);
    key("keydown", "l", 76);
    insert("l");
    key("keyup", "l", 76);
    expect(sent.join("")).toBe("hell");
  });

  it("does not duplicate a keypress or native input-only text, and ignores autocorrection", () => {
    key("keydown", "H", 72);
    key("keypress", "H", 72);
    insert("H");
    insert("e");
    key("keyup", "H", 72);
    insert("r");
    insert("m", "insertText", false, false);
    insert("es");
    insert("Hermès", "insertReplacementText");
    expect(sent.join("")).toBe("Hermes");
  });

  it("commits non-composing 229 input once before Enter can clear the textarea", async () => {
    for (const c of "hermes") {
      key("keydown", "Process", 229);
      insert(c);
      key("keyup", "Process", 229);
    }
    key("keydown", "Enter", 13);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.join("")).toBe("hermes\r");
  });

  it("leaves Pinyin composition and final commit to xterm", async () => {
    key("keydown", "Process", 229);
    helper.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    helper.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "zhong" }));
    insert("zhong", "insertCompositionText", true);
    expect(sent).toEqual([]);
    helper.value = "中";
    helper.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中" }));
    key("keyup", "Process", 229);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.join("")).toBe("中");
  });
});

describe("WebKit composition boundaries", () => {
  function compose(text: string) {
    key("keydown", "Process", 229);
    helper.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    helper.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: text }));
    insert(text, "insertCompositionText", true);
    helper.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
    key("keyup", "Process", 229);
  }

  it("never forwards a composing key with a regular keyCode", async () => {
    key("keydown", "Process", 229);
    helper.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    insert("zhong", "insertCompositionText", true);
    helper.dispatchEvent(new KeyboardEvent("keydown", {
      key: "w", keyCode: 87, isComposing: true, bubbles: true,
    }));
    expect(sent).toEqual([]);
    helper.value = "中文";
    helper.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.join("")).toBe("中文");
  });

  it("does not echo a trailing text event twice while xterm finishes the commit", async () => {
    compose("你好");
    insert("!");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.join("")).toBe("你好!");
  });

  it("preserves the committed range when Enter arrives before xterm updates its end offset", async () => {
    insert("prefix");
    compose("你好");
    key("keydown", "Process", 229);
    insert("!");
    key("keyup", "Process", 229);
    key("keydown", "Enter", 13);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent.join("")).toBe("prefix你好!\r");
  });
});
