// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, themeAtom } from "@hermes/shared-ui";
import { registerInterfaceScaleShortcut } from "@/lib/interface-scale";
import { hasBlockingOverlay } from "@/lib/shortcut-registry";
import * as artifactGrantsMod from "@/hooks/use-artifact-grants";
import * as artifactsMod from "@/hooks/use-artifacts";
import * as transportMod from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import { AttachmentTray } from "@/components/chat/goose-composer-attachments";
import type { ComposerAttachment } from "@/components/chat/composer-types";
import { MessageImage } from "@/components/chat/message-image";
import { ImageRenderer } from "@/components/artifacts/image-renderer";
import {
  UnifiedPreviewModal,
  openPreviewModal,
  previewModalSlotAtom,
  resetPreviewSlotsForTests,
  savePreviewImage,
} from "./index";
import { clearPreviewSnapshot, getPreviewSnapshot, previewSnapshotsAtom } from "./stores/preview-snapshots";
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

function makeImageItem(id: string, title: string, src = PNG_DATA_URL, extra?: Partial<PreviewItem>): PreviewItem {
  return {
    id,
    title,
    ownerProfile: "default",
    category: "image",
    source: { kind: "media", src, alt: title },
    ...extra,
  };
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
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  document.body.replaceChildren();
});

describe("H310 R1 review regressions (P1-1 ~ P1-7 & P2-1 ~ P2-4)", () => {
  it("P1-1 & P2-4: resolves desktop path thumbnails under StrictMode + concurrent appends, rejects SVG data URLs, and tags activeProfile", async () => {
    const pending: Record<string, (val: string) => void> = {};
    const readAttachmentDataUrl = vi.fn((p: string) => new Promise<string>((resolve) => {
      pending[p] = resolve;
    }));
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };

    const store = createStore();
    store.set(activeProfileAtom, "work");

    const att1: ComposerAttachment = {
      id: "path-1",
      source: "path",
      path: "/Users/test/a.png",
      name: "a.png",
      kind: "image",
      status: "ready",
    };
    const att2: ComposerAttachment = {
      id: "path-2",
      source: "path",
      path: "/Users/test/b.png",
      name: "b.png",
      kind: "image",
      status: "ready",
    };
    const attSvg: ComposerAttachment = {
      id: "path-svg",
      source: "path",
      path: "/Users/test/bad.svg",
      name: "bad.svg",
      kind: "image",
      status: "ready",
    };

    const { rerender } = render(
      <StrictMode>
        <JotaiProvider store={store}>
          <AttachmentTray attachments={[att1]} onRemove={vi.fn()} />
          <UnifiedPreviewModal />
        </JotaiProvider>
      </StrictMode>,
    );

    // Concurrently append att2 + attSvg while att1 is still in flight
    rerender(
      <StrictMode>
        <JotaiProvider store={store}>
          <AttachmentTray attachments={[att1, att2, attSvg]} onRemove={vi.fn()} />
          <UnifiedPreviewModal />
        </JotaiProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(pending["/Users/test/a.png"]).toBeTypeOf("function");
      expect(pending["/Users/test/b.png"]).toBeTypeOf("function");
      expect(pending["/Users/test/bad.svg"]).toBeTypeOf("function");
    });

    await act(async () => {
      pending["/Users/test/a.png"]!(PNG_DATA_URL);
      pending["/Users/test/b.png"]!(`${PNG_DATA_URL}`);
      pending["/Users/test/bad.svg"]!("data:image/svg+xml;base64,PHN2Zy8+");
    });

    // Both raster thumbnails must survive StrictMode + concurrent append
    await waitFor(() => {
      expect(screen.getByRole("img", { name: "a.png" }).getAttribute("src")).toBe(PNG_DATA_URL);
      expect(screen.getByRole("img", { name: "b.png" }).getAttribute("src")).toBe(PNG_DATA_URL);
    });
    // SVG data URL must NOT be rendered as a thumbnail image
    expect(screen.queryByRole("img", { name: "bad.svg" })).toBeNull();

    // Opening modal tags real activeProfile ("work") instead of hardcoded "default"
    fireEvent.click(screen.getByRole("button", { name: "预览图片 a.png" }));
    expect(store.get(previewModalSlotAtom)?.items[0]?.ownerProfile).toBe("work");
  });

  it("P1-2: releasing a zoomed pan drag does not close modal on subsequent click, while plain backdrop click still closes", async () => {
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal({ items: [makeImageItem("pan-1", "平移测试")], activeIndex: 0 }, store);
    });

    const dialog = await screen.findByTestId("unified-preview-modal");
    fireEvent.keyDown(window, { key: "+" });
    const stage = within(dialog).getByTestId("unified-preview-stage");

    // Full pointerdown -> pointermove (>3px) -> pointerup -> click chain
    fireEvent(stage, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 120, clientY: 120 }));
    fireEvent(stage, new MouseEvent("pointermove", { bubbles: true, clientX: 164, clientY: 144 }));
    fireEvent(stage, new MouseEvent("pointerup", { bubbles: true, clientX: 164, clientY: 144 }));
    fireEvent.click(stage);

    expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();

    // Next plain click without drag closes modal cleanly
    fireEvent.click(stage);
    await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
  });

  it("P1-3: artifact Save As enforces cross-profile match, fails closed without external/canvas fallback, and blocks loopback /p/ & /w/ downloads", async () => {
    const downloadSpy = vi.spyOn(transportMod, "downloadExternalImageFile").mockResolvedValue(
      new File([PNG_BYTES], "leak.png", { type: "image/png" }),
    );
    const getArtifactSpy = vi.spyOn(artifactsMod, "getArtifactContent");
    const saveArtifactExport = vi.fn().mockResolvedValue("/tmp/out.png");
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), saveArtifactExport };

    const grantUrl = "http://127.0.0.1:41234/p/0123456789abcdef0123456789abcdef/diagram.png";

    // 1. Expired / missing grant -> fail closed, no external download
    vi.spyOn(artifactGrantsMod, "lookupArtifactGrant").mockReturnValueOnce(null);
    const expiredItem: PreviewItem = {
      id: "art-expired",
      title: "过期产物图",
      ownerProfile: "work",
      category: "image",
      source: { kind: "artifact", src: grantUrl },
    };
    const res1 = await savePreviewImage(expiredItem, grantUrl, null);
    expect(res1.status).toBe("error");
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(getArtifactSpy).not.toHaveBeenCalled();
    expect(saveArtifactExport).not.toHaveBeenCalled();

    // 2. Cross-profile mismatch -> fail closed even with explicit slug/version/path
    vi.spyOn(artifactGrantsMod, "lookupArtifactGrant").mockReturnValueOnce({
      baseUrl: "http://127.0.0.1:41234",
      pureOffline: false,
      nonce: "0123456789abcdef0123456789abcdef",
      profile: "other-profile",
      slug: "demo",
      version: 1,
    });
    const crossProfileItem: PreviewItem = {
      id: "art-cross",
      title: "跨档案产物图",
      ownerProfile: "work",
      category: "image",
      source: { kind: "artifact", slug: "demo", version: 1, path: "diagram.png", src: grantUrl },
    };
    const res2 = await savePreviewImage(crossProfileItem, grantUrl, null);
    expect(res2.status).toBe("error");
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(getArtifactSpy).not.toHaveBeenCalled();
    expect(saveArtifactExport).not.toHaveBeenCalled();

    // 3. Non-artifact loopback /w/ URL must never hit downloadExternalImageFile
    const wsUrl = "http://127.0.0.1:41234/w/deadbeef/secret.png";
    const res3 = await savePreviewImage(makeImageItem("ws-leak", "工作区回环", wsUrl), wsUrl, null);
    expect(res3.status).toBe("error");
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(saveArtifactExport).not.toHaveBeenCalled();
  });

  it("P1-4: intercepts Cmd/Ctrl +/-/0 in capture phase ahead of interface-scale while modal is open, and yields after close", async () => {
    window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
    const store = createStore();
    const initialScale = store.get(themeAtom).scale;
    const unbindScale = registerInterfaceScaleShortcut(store);

    try {
      render(
        <JotaiProvider store={store}>
          <UnifiedPreviewModal />
        </JotaiProvider>,
      );

      act(() => {
        openPreviewModal({ items: [makeImageItem("scale-1", "缩放抢占测试")], activeIndex: 0 }, store);
      });

      const dialog = await screen.findByTestId("unified-preview-modal");
      fireEvent.keyDown(window, { key: "=", metaKey: true, code: "Equal" });
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("125%");
      expect(store.get(themeAtom).scale).toBe(initialScale);

      fireEvent.keyDown(window, { key: "0", metaKey: true, code: "Digit0" });
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("100%");
      expect(store.get(themeAtom).scale).toBe(initialScale);

      // Close modal -> Cmd+= now reaches interface-scale normally
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());

      fireEvent.keyDown(window, { key: "=", metaKey: true, code: "Equal" });
      expect(store.get(themeAtom).scale).not.toBe(initialScale);
    } finally {
      unbindScale();
    }
  });

  it("P1-5: opening UnifiedPreviewModal from inside a Radix Dialog keeps Arrow/zoom working and Esc closes preview first, outer Dialog second", async () => {
    const store = createStore();
    const onOuterOpenChange = vi.fn();

    render(
      <JotaiProvider store={store}>
        <Dialog.Root open onOpenChange={onOuterOpenChange}>
          <Dialog.Portal>
            <Dialog.Content data-testid="outer-radix-dialog" aria-label="外层工具详情">
              <Dialog.Title>外层工具详情</Dialog.Title>
              <div data-part="message-row" data-message-id="nested-msg">
                <MessageImage image={{ url: `${PNG_DATA_URL}#a`, alt: "内嵌图 1" }} />
                <MessageImage image={{ url: `${PNG_DATA_URL}#b`, alt: "内嵌图 2" }} />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    expect(screen.getByTestId("outer-radix-dialog")).toBeTruthy();

    // Open preview modal from inside the Radix Dialog
    const triggers = screen.getAllByTestId("message-image-trigger");
    fireEvent.click(triggers[0]!);
    const previewModal = await screen.findByTestId("unified-preview-modal");

    // Underlying Radix Dialog must NOT block the foreground UnifiedPreviewModal
    expect(hasBlockingOverlay('[data-testid="unified-preview-modal"]')).toBe(false);
    // While UnifiedPreviewModal DOES block the underlying Radix Dialog
    expect(hasBlockingOverlay('[data-testid="outer-radix-dialog"]')).toBe(true);

    // Non-portal inline drawers inside the app root still yield to earlier sibling dialogs
    const inlineHost = document.createElement("div");
    inlineHost.innerHTML = '<div role="dialog" data-testid="foreign-sibling"></div><aside role="dialog" data-testid="inline-drawer"></aside>';
    document.body.appendChild(inlineHost);
    try {
      expect(hasBlockingOverlay('[data-testid="inline-drawer"]')).toBe(true);
    } finally {
      inlineHost.remove();
    }

    // ArrowRight & zoom work while open over Radix Dialog
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(previewModal).getByTestId("unified-preview-counter").textContent).toBe("2 / 2");
    fireEvent.keyDown(window, { key: "+" });
    expect(within(previewModal).getByTestId("unified-preview-zoom-label").textContent).toBe("125%");

    // First Escape closes ONLY UnifiedPreviewModal; outer Radix Dialog stays open
    fireEvent.keyDown(previewModal, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
    expect(onOuterOpenChange).not.toHaveBeenCalled();

    // Second Escape closes outer Radix Dialog
    fireEvent.keyDown(screen.getByTestId("outer-radix-dialog"), { key: "Escape" });
    expect(onOuterOpenChange).toHaveBeenCalledWith(false);
  });

  it("P1-7 & P2-1: gates 定位文件 by remote mode & path safety with error handling, and shows inline Save As status inside modal", async () => {
    const store = createStore();
    const revealInFileManager = vi.fn().mockRejectedValue(new Error("Finder denied"));
    const saveArtifactExport = vi
      .fn()
      .mockResolvedValueOnce("/Users/test/Desktop/a.png")
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("disk full"));

    // 1. Remote mode hides 定位文件 even if revealInFileManager exists
    window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true, connectionMode: "remote" };
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), revealInFileManager, saveArtifactExport };

    const { rerender } = render(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal(
        { items: [makeImageItem("rev-1", "定位图", PNG_DATA_URL, { onRevealPath: "/Users/test/a.png" })], activeIndex: 0 },
        store,
      );
    });
    expect(screen.queryByTestId("unified-preview-reveal-btn")).toBeNull();

    // 2. Local mode + unsafe path hides 定位文件
    window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true, connectionMode: "managed" };
    act(() => {
      openPreviewModal(
        { items: [makeImageItem("rev-unsafe", "不安全路径", PNG_DATA_URL, { onRevealPath: "~/../etc/passwd" })], activeIndex: 0 },
        store,
      );
    });
    expect(screen.queryByTestId("unified-preview-reveal-btn")).toBeNull();

    // 3. Local mode + safe path shows 定位文件 and catches rejection with inline error state
    act(() => {
      openPreviewModal(
        { items: [makeImageItem("rev-safe", "安全路径", PNG_DATA_URL, { onRevealPath: "/Users/test/a.png" })], activeIndex: 0 },
        store,
      );
    });
    rerender(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );
    const revealBtn = await screen.findByTestId("unified-preview-reveal-btn");
    fireEvent.click(revealBtn);
    await waitFor(() => expect(revealBtn.getAttribute("data-reveal-state")).toBe("error"));
    expect(revealBtn.textContent).toContain("定位失败");

    // 4. Inline Save As feedback: saved -> canceled (silent idle) -> error
    const saveBtn = screen.getByTestId("unified-preview-save-btn");
    fireEvent.click(saveBtn);
    await waitFor(() => expect(saveBtn.getAttribute("data-save-state")).toBe("saved"));
    expect(saveBtn.textContent).toContain("已保存");

    fireEvent.click(saveBtn);
    await waitFor(() => expect(saveArtifactExport).toHaveBeenCalledTimes(2));
    expect(saveBtn.getAttribute("data-save-state")).toBe("idle");

    fireEvent.click(saveBtn);
    await waitFor(() => expect(saveBtn.getAttribute("data-save-state")).toBe("error"));
    expect(saveBtn.textContent).toContain("保存失败");
  });

  it("P2-2: switching gallery items resets zoom synchronously without polluting the next item's snapshot", async () => {
    const store = createStore();
    const snapBZoomWrites: number[] = [];
    const unsub = store.sub(previewSnapshotsAtom, () => {
      const z = store.get(previewSnapshotsAtom)["snap-b"]?.image?.zoom;
      if (z !== undefined) snapBZoomWrites.push(z);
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
              makeImageItem("snap-a", "图 A", `${PNG_DATA_URL}#a`),
              makeImageItem("snap-b", "图 B", `${PNG_DATA_URL}#b`),
            ],
            activeIndex: 0,
          },
          store,
        );
      });

      const dialog = await screen.findByTestId("unified-preview-modal");
      fireEvent.doubleClick(within(dialog).getByTestId("unified-preview-image"));
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("200%");
      expect(getPreviewSnapshot("snap-a", store)?.image?.zoom).toBe(2);

      // Switch to item B: zoom must immediately be 100%, and item B's snapshot must NEVER receive zoom=2
      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(within(dialog).getByTestId("unified-preview-zoom-label").textContent).toBe("100%");
      expect(snapBZoomWrites).not.toContain(2);
      expect(getPreviewSnapshot("snap-b", store)?.image?.zoom ?? 1).toBe(1);
      expect(getPreviewSnapshot("snap-a", store)?.image?.zoom).toBe(2);
    } finally {
      unsub();
    }
  });

  it("P2-3: recaptures Tab focus back into UnifiedPreviewModal when activeElement falls back to document.body", async () => {
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <button type="button" data-testid="bg-outside-btn">背景按钮</button>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    act(() => {
      openPreviewModal({ items: [makeImageItem("tab-1", "焦点环测试")], activeIndex: 0 }, store);
    });

    const dialog = await screen.findByTestId("unified-preview-modal");
    // Simulate focus dropping to document.body after a focused button becomes disabled
    (document.activeElement as HTMLElement | null)?.blur?.();
    expect(dialog.contains(document.activeElement)).toBe(false);

    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(screen.getByTestId("bg-outside-btn"));
  });

  it("P2-4: ImageRenderer syncs src changes into the open modal and closes its modal on unmount", async () => {
    const store = createStore();
    const { rerender, unmount } = render(
      <JotaiProvider store={store}>
        <ImageRenderer title="产物图" src={`${PNG_DATA_URL}#v1`} />
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /全屏查看/ }));
    const dialog = await screen.findByTestId("unified-preview-modal");
    expect(within(dialog).getByTestId("unified-preview-image").getAttribute("src")).toBe(`${PNG_DATA_URL}#v1`);

    // Updating src prop syncs live modal image
    rerender(
      <JotaiProvider store={store}>
        <ImageRenderer title="产物图 v2" src={`${PNG_DATA_URL}#v2`} />
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );
    await waitFor(() => {
      expect(within(dialog).getByTestId("unified-preview-image").getAttribute("src")).toBe(`${PNG_DATA_URL}#v2`);
    });

    // Unmounting ImageRenderer closes its open modal cleanly
    rerender(
      <JotaiProvider store={store}>
        <UnifiedPreviewModal />
      </JotaiProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId("unified-preview-modal")).toBeNull());
    unmount();
  });
});
