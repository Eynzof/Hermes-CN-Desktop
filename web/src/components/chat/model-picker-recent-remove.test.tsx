// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import {
  clearModelUsageLog,
  readModelUsageLog,
  recordModelUsage,
} from "@/lib/model-usage-log";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { GooseComposer } from "./goose-composer";

const options = {
  model: "cedar",
  provider: "custom:a",
  providers: [
    { slug: "custom:a", name: "服务 A", authenticated: true, models: ["cedar", "maple"] },
    { slug: "custom:b", name: "服务 B", authenticated: true, models: ["birch"] },
  ],
} as ModelOptionsResult;

beforeEach(() => {
  __resetUiStoreForTests();
  clearModelUsageLog();
});

afterEach(() => {
  cleanup();
  clearModelUsageLog();
  __resetUiStoreForTests();
});

async function openPicker() {
  const onSelect = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <GooseComposer
          initial=""
          submitShortcut="enter"
          onSend={vi.fn()}
          modelPicker={{
            selected: { model: "cedar", provider: "custom:a", providerName: "服务 A" },
            initialOptions: options,
            loadOptions: async () => options,
            onSelect,
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /模型.*cedar/ }));
  return { onSelect, dialog: await screen.findByRole("dialog") };
}

describe("Model picker recent-entry removal (#418)", () => {
  it("removes a single recent entry without selecting the model or affecting current model / other groups", async () => {
    const now = Date.now();
    recordModelUsage({ provider: "custom:a", model: "maple", providerName: "服务 A" }, now - 1000);
    recordModelUsage({ provider: "custom:b", model: "birch", providerName: "服务 B" }, now);

    const { dialog, onSelect } = await openPicker();
    const recentGroup = within(dialog).getByRole("group", { name: "最近" });
    expect(within(recentGroup).getAllByRole("option")).toHaveLength(2);

    const removeBtn = within(recentGroup).getByRole("button", {
      name: "从最近用过移除 服务 B 的 birch",
    });
    expect(removeBtn.tabIndex).toBeGreaterThanOrEqual(0);

    fireEvent.click(removeBtn);

    // Must not trigger model selection.
    expect(onSelect).not.toHaveBeenCalled();

    // Removed from persisted usage log and from the recent group immediately.
    expect(readModelUsageLog().map((entry) => entry.key)).toEqual(["custom:a:maple"]);
    expect(within(recentGroup).getAllByRole("option")).toHaveLength(1);
    expect(within(recentGroup).queryByRole("option", { name: "切换到 服务 B 的 birch" })).toBeNull();

    // Still available under its normal API / local group, and current selection stays unchanged.
    const apiGroup = within(dialog).getByRole("group", { name: "API / 本地模型" });
    expect(within(apiGroup).getByRole("option", { name: "切换到 服务 B 的 birch" })).toBeTruthy();
    expect(within(apiGroup).getByRole("option", { name: "切换到 服务 A 的 cedar" }).getAttribute("aria-selected")).toBe("true");

    // Removing the last recent item hides the recent section cleanly.
    fireEvent.click(
      within(recentGroup).getByRole("button", { name: "从最近用过移除 服务 A 的 maple" }),
    );
    expect(readModelUsageLog()).toEqual([]);
    expect(within(dialog).queryByRole("group", { name: "最近" })).toBeNull();
  });

  it("restores keyboard focus and active highlight after Enter/Space removal so ArrowDown continues navigating", async () => {
    const now = Date.now();
    recordModelUsage({ provider: "custom:a", model: "maple", providerName: "服务 A" }, now - 1000);
    recordModelUsage({ provider: "custom:b", model: "birch", providerName: "服务 B" }, now);

    const { dialog, onSelect } = await openPicker();
    const listbox = within(dialog).getByRole("listbox", { name: "模型列表" });
    const recentGroup = within(dialog).getByRole("group", { name: "最近" });

    // Remove first recent item via keyboard Enter (native button activation fires click).
    const removeBirch = within(recentGroup).getByRole("button", {
      name: "从最近用过移除 服务 B 的 birch",
    });
    removeBirch.focus();
    fireEvent.keyDown(removeBirch, { key: "Enter" });
    fireEvent.click(removeBirch);

    expect(onSelect).not.toHaveBeenCalled();
    // Focus must move onto the listbox (not stranded on dialog/body) with surviving recent row highlighted.
    expect(document.activeElement).toBe(listbox);
    const survivingMaple = within(recentGroup).getByRole("option", { name: "切换到 服务 A 的 maple" });
    expect(survivingMaple.getAttribute("data-highlighted")).toBe("true");
    expect(listbox.getAttribute("aria-activedescendant")).toBe(survivingMaple.id);

    // Pressing ArrowDown right away must advance highlight to the next option.
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    const nextActiveId = listbox.getAttribute("aria-activedescendant");
    expect(nextActiveId).toBeTruthy();
    expect(nextActiveId).not.toBe(survivingMaple.id);
    expect(document.getElementById(nextActiveId!)?.getAttribute("data-highlighted")).toBe("true");

    // Switch to the "最近" tab and remove the last remaining item via Space -> list becomes empty,
    // focus must recover to the search input or listbox container (never stranded on dialog/body).
    fireEvent.click(within(dialog).getByRole("button", { name: /^最近/ }));
    const removeMaple = within(dialog).getByRole("button", {
      name: "从最近用过移除 服务 A 的 maple",
    });
    removeMaple.focus();
    fireEvent.keyDown(removeMaple, { key: " " });
    fireEvent.click(removeMaple);

    const searchInput = within(dialog).getByRole("combobox", { name: "搜索模型或服务商" });
    expect([searchInput, listbox]).toContain(document.activeElement);
    expect(listbox.getAttribute("aria-activedescendant")).toBeNull();
  });
});
