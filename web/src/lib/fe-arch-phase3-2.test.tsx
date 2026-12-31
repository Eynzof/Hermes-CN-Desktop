// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedPreviewModal, openPreviewModal, resetPreviewSlotsForTests } from "@/features/preview";
import { WorkspacePickerModal } from "@/components/composer/workspace-picker/workspace-picker-modal";

vi.mock("@/hooks/use-fs-list", () => ({
  useFsList: () => ({
    isPending: false,
    isError: false,
    data: {
      path: "/Users/test/workspace",
      parent: "/Users/test",
      entries: [{ name: "docs", path: "/Users/test/workspace/docs", is_dir: true }],
    },
  }),
}));

afterEach(() => {
  cleanup();
  resetPreviewSlotsForTests();
});

describe("Phase 3.2 — Modal accessibility & IME-safe Escape", () => {
  it("WorkspacePickerModal mounts via Radix Dialog portal, closes on Escape, and ignores IME Escape (229)", () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const client = new QueryClient();

    render(
      <QueryClientProvider client={client}>
        <WorkspacePickerModal open onCancel={onCancel} onConfirm={onConfirm} />
      </QueryClientProvider>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("data-state")).toBe("open");

    // IME composing Escape (keyCode 229) must not close the dialog.
    fireEvent.keyDown(dialog, { key: "Escape", keyCode: 229 });
    expect(onCancel).not.toHaveBeenCalled();

    // Real Escape closes the dialog via Radix Dialog.
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("UnifiedPreviewModal mounts into document.body portal, closes via shortcut-registry Escape (IME-safe), and navigates with Arrow keys", () => {
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal(
        {
          items: [
            {
              id: "p32-1",
              title: "图 1",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: "https://example.test/1.png" },
            },
            {
              id: "p32-2",
              title: "图 2",
              ownerProfile: "default",
              category: "image",
              source: { kind: "artifact", src: "https://example.test/2.png" },
            },
          ],
          activeIndex: 0,
        },
        store,
      );
    });

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-testid")).toBe("unified-preview-modal");
    expect(dialog.getAttribute("data-state")).toBe("open");
    expect(dialog.parentElement).toBe(document.body);

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(dialog.textContent).toContain("图 2");

    fireEvent.keyDown(dialog, { key: "Escape", keyCode: 229 });
    expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();
  });
});
