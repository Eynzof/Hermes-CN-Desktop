// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentRosterKey } from "@/hooks/use-agents";
import type { RosterProfile } from "@/lib/bots/roster";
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

  it("renders avatars in both the trigger pill and every dropdown row including default profile fallback", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const roster: RosterProfile[] = [
      {
        name: "master",
        isDefault: false,
        displayName: "",
        description: "",
        model: "",
        provider: "",
        hasAvatar: false,
        uiMeta: { "hermes-bots": { title: "马库斯", blob: "blob-03" } },
        revisions: {},
        canonical: null,
      },
    ];
    qc.setQueryData(agentRosterKey, roster);

    render(
      <QueryClientProvider client={qc}>
        <NewChatProfilePicker
          profiles={["default", "master", "work"]}
          launchProfile="default"
          value="master"
          onChange={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const trigger = screen.getByRole("button", { name: /新对话发给档案 master/ });
    expect(trigger.querySelector('[data-testid="new-chat-profile-trigger-avatar"]')).not.toBeNull();
    expect(trigger.textContent).toContain("马库斯");

    fireEvent.click(trigger);

    const avatarSlots = document.querySelectorAll('[data-testid="new-chat-profile-option-avatar"]');
    expect(avatarSlots.length).toBe(3);
    for (const slot of avatarSlots) {
      expect(slot.querySelector("svg, img")).not.toBeNull();
    }
  });
});
