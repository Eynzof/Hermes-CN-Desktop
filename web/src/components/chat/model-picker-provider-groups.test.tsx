// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

const multiApiProviders: ModelOptionsResult = {
  provider: "custom:micu",
  model: "micu-1",
  providers: [
    {
      slug: "custom:micu",
      name: "Micu",
      authenticated: true,
      models: ["micu-1", "micu-2", "micu-3", "micu-4"],
    },
    {
      slug: "custom:micu-claude",
      name: "Micu-Claude",
      authenticated: true,
      models: [
        "claude-1",
        "claude-2",
        "claude-3",
        "claude-4",
        "claude-5",
        "claude-6",
        "claude-7",
      ],
    },
  ],
};

function openMultiProviderPicker(onSelect = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GooseComposer
          onSend={vi.fn()}
          modelPicker={{
            selected: { provider: "custom:micu", model: "micu-1" },
            initialOptions: multiApiProviders,
            loadOptions: async () => multiApiProviders,
            onSelect,
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /模型.*micu-1/ }));
  return { dialog: screen.getByRole("dialog"), onSelect };
}

describe("H261 Item 4: Model picker per-provider sub-headers, boundaries & 5-model cap", () => {
  it("renders compact provider sub-headers with total counts, caps each provider at 5 rows, and separates providers cleanly", () => {
    const { dialog } = openMultiProviderPicker();
    const apiGroup = within(dialog).getByRole("group", { name: "API / 本地模型" });

    const subheaders = within(apiGroup).getAllByTestId("model-picker-provider-subheader");
    expect(subheaders).toHaveLength(2);
    expect(subheaders[0]!.textContent).toContain("Micu");
    expect(subheaders[0]!.textContent).toContain("4");
    expect(subheaders[1]!.textContent).toContain("Micu-Claude");
    expect(subheaders[1]!.textContent).toContain("7");

    const providerBlocks = apiGroup.querySelectorAll("[data-provider-group]");
    expect(providerBlocks).toHaveLength(2);

    // Micu shows 4 rows (no expand button), Micu-Claude capped at 5 rows + expand button for all 7
    const visibleOptions = within(apiGroup).getAllByRole("option");
    expect(visibleOptions).toHaveLength(9);
    expect(within(apiGroup).queryByRole("option", { name: /claude-6/ })).toBeNull();
    const expandBtn = within(apiGroup).getByRole("button", { name: /Micu-Claude 显示全部（7）/ });
    expect(expandBtn.textContent).toContain("展开 Micu-Claude 全部 7 个模型");

    fireEvent.click(expandBtn);
    expect(within(apiGroup).getAllByRole("option")).toHaveLength(11);
    expect(within(apiGroup).getByRole("option", { name: /claude-7/ })).toBeTruthy();
  });

  it("keeps keyboard ArrowDown/ArrowUp/Enter navigation seamless across provider sub-headers and auto-expands on search", async () => {
    const { dialog, onSelect } = openMultiProviderPicker();
    const search = within(dialog).getByLabelText("搜索模型或服务商");
    const list = within(dialog).getByRole("listbox");
    const rows = within(list).getAllByRole("option");
    expect(rows).toHaveLength(9);

    // Move across the 4 Micu rows directly onto Micu-Claude's first row (index 4)
    for (let i = 0; i < 5; i += 1) {
      fireEvent.keyDown(search, { key: "ArrowDown" });
    }
    expect(search.getAttribute("aria-activedescendant")).toBe(rows[4]!.id);
    expect(rows[4]!.getAttribute("aria-label")).toContain("Micu-Claude");

    // Search for overflow model claude-7 -> auto-expands and Enter selects it
    fireEvent.change(search, { target: { value: "claude-7" } });
    const matched = await within(list).findByRole("option", { name: /claude-7/ });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(search.getAttribute("aria-activedescendant")).toBe(matched.id);
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() =>
      expect(onSelect).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "custom:micu-claude", model: "claude-7" }),
      ),
    );
  });
});
