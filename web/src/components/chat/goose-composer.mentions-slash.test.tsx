// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSlashCatalog } from "@/lib/slash-catalog";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

describe("GooseComposer Slash Catalog & @ Mention completion", () => {
  it("renders full localized slash catalog, filters by keyword, and navigates with Arrow/Enter/Esc", async () => {
    const commands = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    render(
      <MemoryRouter>
        <GooseComposer
          slashCatalog={{ commands }}
          skillPicker={{ skills: [] }}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });

    const listbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(listbox.textContent).toContain("/compress");
    expect(listbox.textContent).toContain("/branch");
    expect(listbox.textContent).toContain("/status");
    expect(listbox.textContent).toContain("/diff");

    // Filter by Chinese keyword
    fireEvent.change(textarea, { target: { value: "/分叉", selectionStart: 3, selectionEnd: 3 } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" }).textContent).toContain("/branch");

    // Enter selects /branch
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("/branch ");

    // Typing / and pressing Escape dismisses the panel
    fireEvent.change(textarea, { target: { value: "/st", selectionStart: 3, selectionEnd: 3 } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "斜杠命令" })).toBeNull();
  });

  it("opens @ mention completion, injects @diff / @staged, and never intercepts IME composition keys", async () => {
    const completePath = vi.fn().mockResolvedValue({ items: [] });
    const onSend = vi.fn();

    render(
      <MemoryRouter>
        <GooseComposer
          sessionWorkspacePath="/repo"
          mentionPicker={{
            completePath,
            isGitRepo: true,
          }}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "请审查 @dif", selectionStart: 8, selectionEnd: 8 } });

    await waitFor(() => {
      const listbox = screen.getByRole("listbox", { name: "插入引用" });
      expect(listbox.textContent).toContain("@diff");
      const options = listbox.querySelectorAll('[role="option"]');
      expect(options.length).toBeGreaterThan(0);
      expect(Array.from(options).every((el) => el.getAttribute("data-kind") === "mention")).toBe(true);
    });

    // During CJK IME composition, Enter / Tab / ArrowDown must NOT accept mention or submit!
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true, keyCode: 229 });
    fireEvent.keyDown(textarea, { key: "Tab", isComposing: true, keyCode: 229 });
    expect(textarea.value).toBe("请审查 @dif");
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    // After composition ends, Tab inserts `@diff ` cleanly.
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("请审查 @diff ");
  });

  it("discovers installed custom skills directly from `/` slash menu and commits to `/skill <name>` chip without shadowing built-ins (#770)", async () => {
    const commands = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    const onSend = vi.fn();
    render(
      <MemoryRouter>
        <GooseComposer
          slashCatalog={{ commands }}
          skillPicker={{
            skills: [
              {
                name: "maps",
                description: "Maps lookup",
                category: "productivity",
                enabled: true,
                provenance: "bundled",
              },
              {
                name: "novel-splitter",
                description: "Split chapters automatically",
                category: "creative",
                enabled: true,
                provenance: "agent",
              },
              {
                name: "disabled-custom",
                description: "Disabled skill",
                category: "other",
                enabled: false,
                provenance: "agent",
              },
            ],
          }}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });

    // Bare `/` lists commands AND a dedicated 「技能」 group showing enabled custom skills
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
    const listbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(listbox.textContent).toContain("/compress");
    expect(listbox.textContent).toContain("技能");
    expect(listbox.textContent).toContain("novel-splitter");
    expect(listbox.textContent).not.toContain("disabled-custom");

    // Typing `/novel` filters straight to the custom skill even though no slash command matches
    fireEvent.change(textarea, { target: { value: "/novel", selectionStart: 6, selectionEnd: 6 } });
    const skillListbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(skillListbox.textContent).toContain("/skill novel-splitter");

    // Pressing Enter commits the skill chip and submits canonical `/skill novel-splitter <body...>`
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(screen.getByText("novel-splitter")).toBeTruthy();
    expect(textarea.value).toBe("");

    fireEvent.change(textarea, { target: { value: "拆分第一章", selectionStart: 5, selectionEnd: 5 } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]?.text).toBe("/skill novel-splitter 拆分第一章");
  });
});
