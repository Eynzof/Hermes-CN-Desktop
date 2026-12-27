// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageLightbox } from "@/components/artifacts/image-renderer";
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
});

describe("Phase 3.2 — Radix Dialog consolidation accessibility & IME-safe Escape", () => {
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

  it("ImageLightbox mounts via Radix Dialog portal, closes on Escape, and navigates with Arrow keys", () => {
    const onClose = vi.fn();
    const onIndexChange = vi.fn();

    render(
      <ImageLightbox
        items={[
          { title: "图 1", src: "https://example.test/1.png" },
          { title: "图 2", src: "https://example.test/2.png" },
        ]}
        index={0}
        onIndexChange={onIndexChange}
        onClose={onClose}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-testid")).toBe("artifact-image-lightbox");
    expect(dialog.getAttribute("data-state")).toBe("open");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(onIndexChange).toHaveBeenCalledWith(1);

    fireEvent.keyDown(dialog, { key: "Escape", keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
