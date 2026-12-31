// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  applyFindMarks,
  clearFindMarks,
  findBarKeyAction,
  formatFindCounter,
  isOpenFindShortcut,
  scrollFindMarkToCenter,
  setActiveFindMark,
  stepFindIndex,
} from "./chat-find";

describe("isOpenFindShortcut", () => {
  it("matches Cmd+F and Ctrl+F", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(isOpenFindShortcut({ key: "f", metaKey: true })).toBe(true);
    expect(isOpenFindShortcut({ key: "f", ctrlKey: true })).toBe(false);
    platform.mockReturnValue("Win32");
    expect(isOpenFindShortcut({ key: "F", ctrlKey: true })).toBe(true);
    platform.mockRestore();
  });

  it("ignores modified or IME composing events", () => {
    expect(isOpenFindShortcut({ key: "f", metaKey: true, shiftKey: true })).toBe(false);
    expect(isOpenFindShortcut({ key: "f", metaKey: true, altKey: true })).toBe(false);
    expect(isOpenFindShortcut({ key: "f", metaKey: true, isComposing: true })).toBe(false);
    expect(isOpenFindShortcut({ key: "f", metaKey: true, keyCode: 229 })).toBe(false);
    expect(isOpenFindShortcut({ key: "f", metaKey: true }, true)).toBe(false);
  });
});

describe("findBarKeyAction", () => {
  it("routes Enter and Shift+Enter only when focused in input", () => {
    expect(findBarKeyAction({ key: "Enter" }, { inInput: true })).toBe("next");
    expect(findBarKeyAction({ key: "Enter", shiftKey: true }, { inInput: true })).toBe("previous");
    expect(findBarKeyAction({ key: "Enter" }, { inInput: false })).toBeNull();
  });

  it("routes Cmd/Ctrl+G and Escape regardless of input focus", () => {
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(findBarKeyAction({ key: "g", metaKey: true }, { inInput: false })).toBe("next");
    expect(findBarKeyAction({ key: "g", ctrlKey: true })).toBeNull();
    platform.mockReturnValue("Win32");
    expect(findBarKeyAction({ key: "G", ctrlKey: true, shiftKey: true }, { inInput: false })).toBe("previous");
    platform.mockRestore();
    expect(findBarKeyAction({ key: "Escape" }, { inInput: false })).toBe("close");
    expect(findBarKeyAction({ key: "Escape", metaKey: true }, { inInput: true })).toBeNull();
  });

  it("ignores keys during CJK IME composition", () => {
    expect(findBarKeyAction({ key: "Enter", isComposing: true }, { inInput: true })).toBeNull();
    expect(findBarKeyAction({ key: "Enter", keyCode: 229 }, { inInput: true })).toBeNull();
    expect(findBarKeyAction({ key: "Escape" }, { inInput: true, trackedComposing: true })).toBeNull();
  });
});

describe("formatFindCounter and stepFindIndex", () => {
  it("formats empty, zero, and 1-indexed match labels", () => {
    expect(formatFindCounter("", 0, 0)).toBe("");
    expect(formatFindCounter("   ", 0, 0)).toBe("");
    expect(formatFindCounter("hermes", 0, 0)).toBe("0 / 0");
    expect(formatFindCounter("hermes", 0, 5)).toBe("第 1 / 共 5 处");
    expect(formatFindCounter("hermes", 4, 5)).toBe("第 5 / 共 5 处");
    expect(formatFindCounter("hermes", 99, 5)).toBe("第 5 / 共 5 处");
  });

  it("wraps around cleanly forward and backward", () => {
    expect(stepFindIndex(0, 3, "next")).toBe(1);
    expect(stepFindIndex(2, 3, "next")).toBe(0);
    expect(stepFindIndex(0, 3, "previous")).toBe(2);
    expect(stepFindIndex(0, 0, "next")).toBe(0);
  });
});

describe("DOM highlighting and smooth center scroll", () => {
  it("highlights case-insensitive matches in searchable bubbles, skips streaming/ignored nodes, and cleans up", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div data-find-searchable="true"><p>Hello Hermes world, HERMES rocks.</p></div>
      <div data-find-searchable="true" data-streaming="true"><p>Streaming hermes text</p></div>
      <div data-find-ignore="true"><button>hermes action</button></div>
    `;

    const marks = applyFindMarks(root, "hermes", "find-mark");
    expect(marks).toHaveLength(2);
    expect(marks.map((m) => m.textContent)).toEqual(["Hermes", "HERMES"]);

    const active = setActiveFindMark(marks, 1);
    expect(active).toBe(marks[1]);
    expect(marks[0]!.hasAttribute("data-find-active")).toBe(false);
    expect(marks[1]!.getAttribute("data-find-active")).toBe("true");

    clearFindMarks(root);
    expect(root.querySelectorAll("mark[data-find-match]")).toHaveLength(0);
    expect(root.querySelector("p")?.textContent).toBe("Hello Hermes world, HERMES rocks.");
  });

  it("scrolls the active mark to viewport center via scrollToPosition when rects are available", () => {
    const container = document.createElement("div");
    const mark = document.createElement("mark");
    Object.defineProperty(container, "scrollTop", { value: 100, configurable: true });
    Object.defineProperty(container, "scrollHeight", { value: 2000, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 400, configurable: true });
    container.getBoundingClientRect = () =>
      ({ top: 50, height: 400, left: 0, right: 800, bottom: 450, width: 800, x: 0, y: 50, toJSON: () => {} }) as DOMRect;
    mark.getBoundingClientRect = () =>
      ({ top: 650, height: 20, left: 0, right: 100, bottom: 670, width: 100, x: 0, y: 650, toJSON: () => {} }) as DOMRect;

    const scrollToPosition = vi.fn();
    scrollFindMarkToCenter(mark, container, scrollToPosition);
    // 100 + (650 - 50) - 200 + 10 = 510
    expect(scrollToPosition).toHaveBeenCalledWith(510, "smooth", true);
  });
});
