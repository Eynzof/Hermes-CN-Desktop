// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { resolveDefaultPresentation, NARROW_PREVIEW_VIEWPORT_PX } from "./policy";
import {
  closePreviewModal,
  openPreviewModal,
  openPreviewRailItem,
  previewModalSlotAtom,
  previewRailSlotBySessionAtom,
  registerModalOwnedBlobUrl,
  resetPreviewSlotsForTests,
} from "./stores/preview-slots";
import {
  clearPreviewSnapshot,
  getPreviewSnapshot,
  savePreviewSnapshot,
} from "./stores/preview-snapshots";
import { UnifiedPreviewModal } from "./unified-preview-modal";
import type { PreviewItem } from "./model";

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;

function makeImageItem(id: string, title: string, src = PNG_DATA_URL): PreviewItem {
  return {
    id,
    title,
    ownerProfile: "default",
    category: "image",
    source: { kind: "media", src, alt: title },
  };
}

function stubWebImageClipboard() {
  const writtenItems: Array<Record<string, Blob>> = [];
  const write = vi.fn(async (items: Array<{ data: Record<string, Blob> }>) => {
    for (const item of items) writtenItems.push(item.data);
  });
  class FakeClipboardItem {
    data: Record<string, Blob>;
    constructor(data: Record<string, Blob>) {
      this.data = data;
    }
  }
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write },
  });
  return { write, writtenItems };
}

beforeEach(() => {
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  return () => platform.mockRestore();
});

afterEach(() => {
  cleanup();
  resetPreviewSlotsForTests();
  clearPreviewSnapshot();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.hermesDesktop;
});

describe("resolveDefaultPresentation (C2 host-aware policy & Cmd/Ctrl invert)", () => {
  it("routes media/mermaid/composer/tool-output to modal by default and supports C2 rail for documents", () => {
    const wideSession = { viewportWidth: 1280, isSessionRoute: true, railOpen: false };

    expect(
      resolveDefaultPresentation(
        { category: "image", source: { kind: "media", src: PNG_DATA_URL } },
        wideSession,
      ),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(
        { category: "video", source: { kind: "media", src: "https://example.test/v.mp4" } },
        wideSession,
      ),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(
        { category: "audio", source: { kind: "media", src: "https://example.test/a.mp3" } },
        wideSession,
      ),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(
        { category: "mermaid", source: { kind: "inline-text", text: "graph TD; A-->B" } },
        wideSession,
      ),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(
        { category: "text", source: { kind: "composer", attachmentId: "att-1" } },
        wideSession,
      ),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(
        { category: "text", source: { kind: "tool-output", content: "log line" } },
        wideSession,
      ),
    ).toBe("modal");

    // C2 host-aware: code/markdown on wide session route with free rail opens in rail
    expect(
      resolveDefaultPresentation(
        { category: "markdown", source: { kind: "local-workspace", path: "README.md" } },
        wideSession,
      ),
    ).toBe("rail");
  });

  it("forces modal on narrow viewport (<721px), non-session routes, and busy right rail", () => {
    const doc = { category: "code" as const, source: { kind: "local-workspace" as const, path: "app.ts" } };

    expect(
      resolveDefaultPresentation(doc, { viewportWidth: NARROW_PREVIEW_VIEWPORT_PX - 1, isSessionRoute: true }),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(doc, { viewportWidth: 1440, isSessionRoute: false }),
    ).toBe("modal");

    for (const busy of ["dirty-editor", "terminal", "changes", "trace", "subsession"] as const) {
      expect(
        resolveDefaultPresentation(doc, {
          viewportWidth: 1440,
          isSessionRoute: true,
          railOpen: true,
          railOccupiedBy: busy,
        }),
      ).toBe("modal");
    }

    expect(
      resolveDefaultPresentation(doc, {
        viewportWidth: 1440,
        isSessionRoute: true,
        hasDirtyEditor: true,
      }),
    ).toBe("modal");
  });

  it("inverts presentation on Cmd/Ctrl+click on rail-capable routes and stays modal when no rail exists", () => {
    const doc = { category: "markdown" as const, source: { kind: "local-workspace" as const, path: "plan.md" } };
    const img = { category: "image" as const, source: { kind: "media" as const, src: PNG_DATA_URL } };

    expect(
      resolveDefaultPresentation(doc, { viewportWidth: 1280, isSessionRoute: true, invertModifier: true }),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(img, { viewportWidth: 1280, isSessionRoute: true, invertModifier: true }),
    ).toBe("rail");

    // Non-session route & narrow viewport have no side rail, so stay modal even with modifier
    expect(
      resolveDefaultPresentation(doc, { viewportWidth: 640, isSessionRoute: true, invertModifier: true }),
    ).toBe("modal");
    expect(
      resolveDefaultPresentation(doc, { viewportWidth: 1280, isSessionRoute: false, invertModifier: true }),
    ).toBe("modal");
  });
});

describe("Dual-slot preview store & snapshots", () => {
  it("keeps modalSlot and railSlotBySession isolated and revokes owned Blob URLs on close", () => {
    const store = createStore();
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    const railDoc: PreviewItem = {
      id: "doc-1",
      title: "spec.md",
      ownerProfile: "default",
      category: "markdown",
      source: { kind: "local-workspace", path: "spec.md" },
    };
    openPreviewRailItem("session-a", railDoc, store);

    const openSeq = openPreviewModal(
      { items: [makeImageItem("img-1", "图 1")], activeIndex: 0, originKey: "test" },
      store,
    );
    registerModalOwnedBlobUrl(openSeq, "blob:temp-preview-1", store);

    expect(store.get(previewModalSlotAtom)?.items[0]?.id).toBe("img-1");
    expect(store.get(previewRailSlotBySessionAtom)["session-a"]?.item.id).toBe("doc-1");

    // Closing modal leaves rail slot untouched and revokes owned blob URL
    closePreviewModal(undefined, store);
    expect(store.get(previewModalSlotAtom)).toBeNull();
    expect(store.get(previewRailSlotBySessionAtom)["session-a"]?.item.id).toBe("doc-1");
    expect(revokeSpy).toHaveBeenCalledWith("blob:temp-preview-1");
  });

  it("stores and restores image zoom/pan snapshots cleanly", () => {
    const store = createStore();
    savePreviewSnapshot("img-snap", { image: { zoom: 2.5, panX: 40, panY: -20, fitMode: "custom" } }, store);
    expect(getPreviewSnapshot("img-snap", store)?.image).toEqual({
      zoom: 2.5,
      panX: 40,
      panY: -20,
      fitMode: "custom",
    });
    clearPreviewSnapshot("img-snap", store);
    expect(getPreviewSnapshot("img-snap", store)).toBeUndefined();
  });
});

describe("UnifiedPreviewModal & UnifiedImageStage interactions", () => {
  it("closes via shortcut-registry Esc (priority 70), skips IME composition, restores focus, and supports zoom/pan/gallery keys", async () => {
    const store = createStore();
    const lowerEsc = vi.fn(() => true);
    const unsubLower = registerEscapeHandler({
      id: "test.lower-esc",
      priority: -100,
      allowInEditable: true,
      handler: lowerEsc,
    });

    const trigger = document.createElement("button");
    trigger.type = "button";
    document.body.appendChild(trigger);
    trigger.focus();

    try {
      render(
        <JotaiProvider store={store}>
          <UnifiedPreviewModal />
        </JotaiProvider>,
      );

      act(() => {
        openPreviewModal(
          {
            items: [
              makeImageItem("g-1", "架构图 1", PNG_DATA_URL),
              makeImageItem("g-2", "架构图 2", `${PNG_DATA_URL}#2`),
              makeImageItem("g-3", "架构图 3", `${PNG_DATA_URL}#3`),
            ],
            activeIndex: 0,
            returnFocusEl: trigger,
          },
          store,
        );
      });

      const dialog = await screen.findByTestId("unified-preview-modal");
      expect(dialog.getAttribute("role")).toBe("dialog");
      expect(within(dialog).getByText(/架构图 1/)).toBeTruthy();
      expect(within(dialog).getByTestId("unified-preview-thumb-strip")).toBeTruthy();

      // Keyboard ArrowRight / ArrowLeft switch gallery items
      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(within(dialog).getByText(/架构图 2/)).toBeTruthy();
      fireEvent.keyDown(window, { key: "ArrowLeft" });
      expect(within(dialog).getByText(/架构图 1/)).toBeTruthy();

      // Zoom via +, -, 0 and wheel (within 25%–500%)
      fireEvent.keyDown(window, { key: "+" });
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("125%");
      fireEvent.keyDown(window, { key: "0" });
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("100%");
      fireEvent.keyDown(window, { key: "-" });
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("75%");

      const stage = within(dialog).getByTestId("unified-preview-stage");
      fireEvent.wheel(stage, { deltaY: -120 });
      expect(Number.parseInt(within(dialog).getByTestId("unified-preview-zoom-label").textContent ?? "0", 10)).toBeGreaterThan(75);

      // Double-click image resets to 100% when zoomed, and toggles to 200% from 100%
      const img = within(dialog).getByRole("img", { name: "架构图 1" });
      fireEvent.doubleClick(img);
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("100%");
      fireEvent.doubleClick(img);
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("200%");
      fireEvent.doubleClick(img);
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("100%");

      // IME composing Escape must NOT close
      fireEvent.keyDown(dialog, { key: "Escape", isComposing: true });
      expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();
      fireEvent.keyDown(dialog, { key: "Escape", keyCode: 229 });
      expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();

      // Real Escape closes modal, blocks lower handler, and restores focus to trigger
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
      expect(lowerEsc).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    } finally {
      unsubLower();
      trigger.remove();
    }
  });

  it("supports original image copy and desktop Save As with graceful browser fallback", async () => {
    const store = createStore();
    const { write } = stubWebImageClipboard();
    const saveArtifactExport = vi.fn().mockResolvedValue("/Users/test/Desktop/架构图.png");
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), saveArtifactExport };

    render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal({ items: [makeImageItem("copy-1", "架构图", PNG_DATA_URL)], activeIndex: 0 }, store);
    });

    const dialog = await screen.findByTestId("unified-preview-modal");
    fireEvent.click(within(dialog).getByTestId("unified-preview-copy-btn"));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

    fireEvent.click(within(dialog).getByTestId("unified-preview-save-btn"));
    await waitFor(() => expect(saveArtifactExport).toHaveBeenCalledTimes(1));
  });

  it("supports drag-to-pan when zoomed, preloads only adjacent ±1 gallery items, and respects higher-priority Esc handlers", async () => {
    const store = createStore();
    const preloadedSrcs: string[] = [];
    const OriginalImage = globalThis.Image;
    class TrackingImage {
      private _src = "";
      set src(value: string) {
        this._src = value;
        preloadedSrcs.push(value);
      }
      get src() {
        return this._src;
      }
    }
    vi.stubGlobal("Image", TrackingImage);

    const higherEsc = vi.fn(() => true);
    const unsubHigher = registerEscapeHandler({
      id: "test.higher-overlay",
      priority: 85,
      capture: true,
      allowInEditable: true,
      overlay: '[data-testid="unified-preview-modal"]',
      handler: higherEsc,
    });

    try {
      render(
        <JotaiProvider store={store}>
          <UnifiedPreviewModal />
        </JotaiProvider>,
      );

      act(() => {
        openPreviewModal(
          {
            items: [
              makeImageItem("p-0", "图 0", `${PNG_DATA_URL}#0`),
              makeImageItem("p-1", "图 1", `${PNG_DATA_URL}#1`),
              makeImageItem("p-2", "图 2", `${PNG_DATA_URL}#2`),
              makeImageItem("p-3", "图 3", `${PNG_DATA_URL}#3`),
              makeImageItem("p-4", "图 4", `${PNG_DATA_URL}#4`),
            ],
            activeIndex: 2,
          },
          store,
        );
      });

      const dialog = await screen.findByTestId("unified-preview-modal");
      // Only ±1 neighbors (index 1 and 3) should be preloaded, NOT 0 or 4
      expect(preloadedSrcs).toContain(`${PNG_DATA_URL}#1`);
      expect(preloadedSrcs).toContain(`${PNG_DATA_URL}#3`);
      expect(preloadedSrcs).not.toContain(`${PNG_DATA_URL}#0`);
      expect(preloadedSrcs).not.toContain(`${PNG_DATA_URL}#4`);

      // Zoom in and drag-to-pan updates transform snapshot
      fireEvent.keyDown(window, { key: "+" });
      const stage = within(dialog).getByTestId("unified-preview-stage");
      expect(stage.getAttribute("data-pannable")).toBe("true");
      const down = new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100 });
      const move = new MouseEvent("pointermove", { bubbles: true, clientX: 148, clientY: 124 });
      const up = new MouseEvent("pointerup", { bubbles: true });
      fireEvent(stage, down);
      fireEvent(stage, move);
      fireEvent(stage, up);
      expect(getPreviewSnapshot("p-2", store)?.image).toMatchObject({ panX: 48, panY: 24 });

      // Higher priority Escape (85) runs before modal Escape (70) and keeps modal open
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(higherEsc).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();
    } finally {
      unsubHigher();
      vi.stubGlobal("Image", OriginalImage);
    }
  });

  it("enforces zero box-shadow and reserves 80px macOS traffic-light safe area in CSS", () => {
    const css = fs.readFileSync(
      path.resolve(import.meta.dirname, "unified-preview.module.css"),
      "utf8",
    );
    const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const shadowValues = [...uncommented.matchAll(/box-shadow\s*:\s*([^;}\n]+)/g)].map((m) => m[1]!.trim());
    expect(shadowValues.length).toBeGreaterThan(0);
    expect(shadowValues.every((value) => value === "none")).toBe(true);
    expect(uncommented).toContain('body[data-hermes-host-os="macos"][data-hermes-window-type="tauri"]');
    expect(uncommented).toContain("80px");
  });
});
