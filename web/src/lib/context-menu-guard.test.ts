// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
describe("native context menu guard (#468)", () => {
  it("keeps the menu for inputs and selected text only", async () => {
    const { shouldKeepNativeContextMenu } = await import("./tauri-bridge");
    const input = document.createElement("input");
    const div = document.createElement("div");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const inner = document.createElement("span");
    editable.appendChild(inner);
    expect(shouldKeepNativeContextMenu(input, "")).toBe(true);
    expect(shouldKeepNativeContextMenu(inner, "")).toBe(true);
    expect(shouldKeepNativeContextMenu(div, "")).toBe(false);
    expect(shouldKeepNativeContextMenu(div, "copied text")).toBe(true);
    expect(shouldKeepNativeContextMenu(null, "")).toBe(false);
  });
});

