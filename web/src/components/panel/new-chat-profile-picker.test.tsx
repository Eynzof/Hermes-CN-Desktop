// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewChatProfilePicker } from "./new-chat-profile-picker";

afterEach(() => {
  cleanup();
});

describe("NewChatProfilePicker baseline alignment", () => {
  it("renders label, profile name, and chevron inside the trigger pill", () => {
    render(
      <NewChatProfilePicker
        profiles={["default", "work"]}
        launchProfile="default"
        value="default"
        onChange={vi.fn()}
      />,
    );

    const button = screen.getByRole("button", { name: /新对话发给档案 default/ });
    expect(button.textContent).toContain("档案");
    expect(button.textContent).toContain("默认档案");
    expect(button.querySelector("svg")).not.toBeNull();
  });

  it("keeps .label, .name, and chevron aligned on the same baseline without mono font mismatch", () => {
    const cssPath = path.resolve(__dirname, "./new-chat-profile-picker.module.css");
    const css = fs.readFileSync(cssPath, "utf8");

    const triggerBlock = css.match(/\.trigger\s*\{[^}]*\}/)?.[0] ?? "";
    const triggerSvgBlock = css.match(/\.trigger\s+svg\s*\{[^}]*\}/)?.[0] ?? "";
    const labelBlock = css.match(/\.label\s*\{[^}]*\}/)?.[0] ?? "";
    const nameBlock = css.match(/\.name\s*\{[^}]*\}/)?.[0] ?? "";

    expect(triggerBlock).toMatch(/line-height:\s*1\s*;/);
    expect(labelBlock).toMatch(/line-height:\s*1\s*;/);
    expect(nameBlock).toMatch(/line-height:\s*1\s*;/);
    expect(nameBlock).not.toMatch(/font-family:\s*var\(--h-font-mono\)/);
    expect(triggerSvgBlock).toMatch(/display:\s*block\s*;/);
    expect(triggerSvgBlock).toMatch(/flex-shrink:\s*0\s*;/);
  });
});
