// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedPreviewModal, resetPreviewSlotsForTests } from "@/features/preview";
import type { ComposerAttachment, ComposerDraftController } from "./composer-types";
import { GooseComposer } from "./goose-composer";
import { MessageImage } from "./message-image";
import {
  AttachmentTray,
  LONG_PASTE_CHAR_THRESHOLD,
  LONG_PASTE_LINE_THRESHOLD,
  assemblePromptWithPastedTexts,
  attachmentDetail,
  createFileAttachment,
  createPathAttachment,
  shouldFoldPastedText,
} from "./goose-composer-attachments";

afterEach(() => {
  cleanup();
  resetPreviewSlotsForTests();
  delete window.hermesDesktop;
});

describe("long-text paste folding helpers", () => {
  it("detects long pastes exceeding char or line threshold", () => {
    expect(shouldFoldPastedText("short text")).toBe(false);
    expect(shouldFoldPastedText("a".repeat(LONG_PASTE_CHAR_THRESHOLD))).toBe(false);
    expect(shouldFoldPastedText("a".repeat(LONG_PASTE_CHAR_THRESHOLD + 1))).toBe(true);
    expect(shouldFoldPastedText(Array.from({ length: LONG_PASTE_LINE_THRESHOLD }, (_, i) => `L${i}`).join("\n"))).toBe(false);
    expect(shouldFoldPastedText(Array.from({ length: LONG_PASTE_LINE_THRESHOLD + 1 }, (_, i) => `L${i}`).join("\n"))).toBe(true);
  });

  it("assembles prompt text and pasted-text cards cleanly", () => {
    expect(
      assemblePromptWithPastedTexts("请分析报错", [
        { id: "p1", text: "Error: boom", preview: "Error: boom", lineCount: 1, charCount: 11 },
      ]),
    ).toBe("请分析报错\n\nError: boom");
  });
});

describe("GooseComposer long-text paste card", () => {
  it("auto-folds pasted text exceeding 35 lines into a card, supports expand at cursor, and submits cleanly", async () => {
    const onSend = vi.fn(async (_payload: unknown) => {});
    render(
      <MemoryRouter>
        <GooseComposer initial="请看日志：" submitShortcut="enter" onSend={onSend} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    const longLog = Array.from({ length: 40 }, (_, i) => `stack line ${i + 1}`).join("\n");

    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? longLog : ""),
      },
    });

    // Folded into a compact card without bloating textarea
    expect(textarea.value).toBe("请看日志：");
    const card = screen.getByTestId("pasted-text-card");
    expect(card.textContent).toContain("stack line 1");
    expect(card.textContent).toContain("40 行");

    // Expand back into composer at cursor
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    fireEvent.click(screen.getByRole("button", { name: "展开为正文" }));
    expect(screen.queryByTestId("pasted-text-card")).toBeNull();
    expect(textarea.value).toBe(`请看日志：${longLog}`);

    // Paste again (char threshold) and submit without expanding -> assembled into payload.text
    fireEvent.change(textarea, { target: { value: "总结一下" } });
    const hugeText = `标题行\n${"x".repeat(LONG_PASTE_CHAR_THRESHOLD + 50)}`;
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? hugeText : ""),
      },
    });
    expect(screen.getByTestId("pasted-text-card")).toBeTruthy();

    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({ text: `总结一下\n\n${hugeText}` });
    await waitFor(() => expect(screen.queryByTestId("pasted-text-card")).toBeNull());
  });

  it("allows pasting long text and dropping paths while loading when queuing is enabled", () => {
    render(
      <MemoryRouter>
        <GooseComposer loading busySubmitMode="queue" />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    const longLog = Array.from({ length: 40 }, (_, i) => `row ${i}`).join("\n");
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? longLog : ""),
      },
    });
    expect(screen.getByTestId("pasted-text-card")).toBeTruthy();
    expect((screen.getByRole("button", { name: "添加附件" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("P1-5: includes folded pastedTexts in draftControllerRef.readDraft() and clears them in clearDraftIfVersion()", () => {
    const controllerRef = createRef<ComposerDraftController | null>();
    render(
      <MemoryRouter>
        <GooseComposer initial="前置说明" draftControllerRef={controllerRef} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    const longLog = Array.from({ length: 40 }, (_, i) => `log-${i}`).join("\n");
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? longLog : ""),
      },
    });

    const draft = controllerRef.current!.readDraft();
    expect(draft.text).toBe(`前置说明\n\n${longLog}`);
    expect(screen.getByTestId("pasted-text-card")).toBeTruthy();

    act(() => {
      controllerRef.current!.clearDraftIfVersion(draft.version);
    });
    expect(controllerRef.current!.readDraft().text).toBe("");
    expect(screen.queryByTestId("pasted-text-card")).toBeNull();
  });

  it("P1-6: allows submitting /btw even while another non-queue submission is in flight", async () => {
    let resolveFirst!: () => void;
    const onSend = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(undefined);

    render(
      <MemoryRouter>
        <GooseComposer submitShortcut="enter" onSend={onSend} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "主消息" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    // First send is still pending; user types /btw <q> and sends immediately
    fireEvent.change(textarea, { target: { value: "/btw 侧边问题" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend.mock.calls[1]?.[0]).toMatchObject({ text: "/btw 侧边问题" });

    resolveFirst();
  });

  it("ignores in-page drag-and-drop without real external files so accidental drags never trigger a false drop error", () => {
    let dropHandler: ((payload: { phase: "enter" | "over" | "drop" | "leave"; paths: string[] }) => void) | null = null;
    window.hermesDesktop = {
      windowType: "tauri",
      onFileDrop: (handler) => {
        dropHandler = handler;
        return () => {
          dropHandler = null;
        };
      },
    } as typeof window.hermesDesktop;

    try {
      const { container } = render(
        <MemoryRouter>
          <GooseComposer />
        </MemoryRouter>,
      );

      // Simulate an in-page dragstart (e.g. dragging an image/link/text inside the chat)
      fireEvent(window, new Event("dragstart"));
      act(() => {
        dropHandler?.({ phase: "enter", paths: [] });
        dropHandler?.({ phase: "drop", paths: [] });
      });
      fireEvent(window, new Event("dragend"));

      expect(screen.queryByText(/没能读取拖入的文件/)).toBeNull();

      // Also verify DOM drop carrying only an internal web URL (no Files) does not activate or fail
      const box = container.querySelector('[data-part="composer-box"]') as HTMLElement;
      fireEvent.drop(box, {
        dataTransfer: {
          types: ["text/uri-list", "text/html"],
          files: [],
          getData: (type: string) => (type === "text/uri-list" ? "https://example.test/image.png" : ""),
        },
      });
      expect(screen.queryByText(/没能读取拖入的文件/)).toBeNull();
    } finally {
      delete window.hermesDesktop;
    }
  });

  it("P1-3: never locks external file drop after a prevented MessageImage dragstart (no dragend fired) and self-heals stale internal drags", () => {
    let dropHandler: ((payload: { phase: "enter" | "over" | "drop" | "leave"; paths: string[] }) => void) | null = null;
    window.hermesDesktop = {
      windowType: "tauri",
      onFileDrop: (handler) => {
        dropHandler = handler;
        return () => {
          dropHandler = null;
        };
      },
    } as typeof window.hermesDesktop;

    try {
      const { container } = render(
        <MemoryRouter>
          <MessageImage
            image={{
              url: "data:image/png;base64,iVBORw0KGgo=",
              alt: "聊天防拖拽图",
            }}
          />
          <GooseComposer />
        </MemoryRouter>,
      );

      const img = screen.getByRole("img", { name: "聊天防拖拽图" });
      const box = container.querySelector('[data-part="composer-box"]') as HTMLElement;

      // 1. Trigger a cancelable dragstart on MessageImage: its onDragStart calls preventDefault(),
      //    so per HTML DnD spec NO dragend will ever fire.
      const preventedDrag = new Event("dragstart", { bubbles: true, cancelable: true });
      img.dispatchEvent(preventedDrag);
      expect(preventedDrag.defaultPrevented).toBe(true);

      // 2. Immediately drag an external file from OS (even if enter initially arrives with empty paths or paths).
      act(() => {
        dropHandler?.({ phase: "enter", paths: [] });
      });
      expect(box.getAttribute("data-drag-active")).toBe("true");

      act(() => {
        dropHandler?.({ phase: "drop", paths: ["/tmp/spec-v1.pdf"] });
      });
      expect(box.getAttribute("data-drag-active")).toBe("false");
      expect(screen.getByText("spec-v1.pdf")).toBeTruthy();

      // 3. Even if an un-prevented in-page dragstart never emits dragend, pointerdown / blur /
      //    window drop / Tauri enter with paths.length > 0 must each self-heal external drops.
      fireEvent(window, new Event("dragstart", { bubbles: true, cancelable: true }));
      act(() => {
        dropHandler?.({ phase: "enter", paths: ["/tmp/recovered.pdf"] });
      });
      expect(box.getAttribute("data-drag-active")).toBe("true");
      act(() => {
        dropHandler?.({ phase: "drop", paths: ["/tmp/recovered.pdf"] });
      });
      expect(screen.getByText("recovered.pdf")).toBeTruthy();

      // Self-heal on blur
      fireEvent(window, new Event("dragstart", { bubbles: true, cancelable: true }));
      fireEvent(window, new Event("blur"));
      act(() => {
        dropHandler?.({ phase: "enter", paths: [] });
      });
      expect(box.getAttribute("data-drag-active")).toBe("true");
      act(() => {
        dropHandler?.({ phase: "leave", paths: [] });
      });

      // Self-heal on pointerdown
      fireEvent(window, new Event("dragstart", { bubbles: true, cancelable: true }));
      fireEvent(window, new Event("pointerdown", { bubbles: true }));
      act(() => {
        dropHandler?.({ phase: "enter", paths: [] });
      });
      expect(box.getAttribute("data-drag-active")).toBe("true");
      act(() => {
        dropHandler?.({ phase: "leave", paths: [] });
      });

      // Self-heal on window bubble drop
      fireEvent(window, new Event("dragstart", { bubbles: true, cancelable: true }));
      fireEvent(window, new Event("drop", { bubbles: true }));
      act(() => {
        dropHandler?.({ phase: "enter", paths: [] });
      });
      expect(box.getAttribute("data-drag-active")).toBe("true");
      act(() => {
        dropHandler?.({ phase: "leave", paths: [] });
      });
    } finally {
      delete window.hermesDesktop;
    }
  });

  it("P2-3: does not highlight drop overlay when dragging an external https web link (no Files), while still accepting Files", () => {
    const { container } = render(
      <MemoryRouter>
        <GooseComposer />
      </MemoryRouter>,
    );
    const box = container.querySelector('[data-part="composer-box"]') as HTMLElement;

    fireEvent.dragEnter(box, {
      dataTransfer: {
        types: ["text/uri-list", "text/plain"],
        files: [],
        getData: (type: string) => (type === "text/uri-list" ? "https://example.test/article" : ""),
      },
    });
    expect(box.getAttribute("data-drag-active")).toBe("false");

    // Protected-mode dragenter (getData returns "") for a web link must also stay inactive
    fireEvent.dragEnter(box, {
      dataTransfer: {
        types: ["text/uri-list", "text/plain"],
        files: [],
        getData: () => "",
      },
    });
    expect(box.getAttribute("data-drag-active")).toBe("false");

    // Real external OS file drag carries "Files" and activates drop overlay
    fireEvent.dragEnter(box, {
      dataTransfer: {
        types: ["Files"],
        files: [],
        getData: () => "",
      },
    });
    expect(box.getAttribute("data-drag-active")).toBe("true");
  });
});

describe("AttachmentTray retry, lightbox, and indeterminate upload spinner", () => {
  it("renders inline ↻ 重试 button for failed attachments", () => {
    const onRetry = vi.fn();
    const failed: ComposerAttachment = {
      id: "att-err",
      source: "path",
      path: "/work/design_spec_v12.pdf",
      name: "design_spec_v12.pdf",
      kind: "file",
      status: "error",
      error: "上传失败",
    };

    render(<AttachmentTray attachments={[failed]} onRemove={vi.fn()} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "重试 design_spec_v12.pdf" }));
    expect(onRetry).toHaveBeenCalledWith("att-err");
  });

  it("renders indeterminate spinner '上传中…' instead of stuck '上传中 0%'", () => {
    const uploading: ComposerAttachment = {
      id: "att-up",
      source: "browser",
      name: "report.pdf",
      kind: "file",
      status: "uploading",
      progress: 0,
    };
    expect(attachmentDetail(uploading)).toBe("上传中…");
    expect(attachmentDetail({ ...uploading, progress: 42 })).toBe("上传中 42%");
    expect(attachmentDetail({ ...uploading, progress: 100 })).toBe("确认中…");

    const { container } = render(<AttachmentTray attachments={[uploading]} onRemove={vi.fn()} />);
    expect(screen.getByText("上传中…")).toBeTruthy();
    expect(screen.queryByText("上传中 0%")).toBeNull();
    expect(container.querySelector('[data-indeterminate="true"]')).toBeTruthy();
  });

  it("opens and closes unified preview modal on click and Escape without hand-written attachment-lightbox", () => {
    const imageAtt: ComposerAttachment = {
      id: "att-img",
      source: "browser",
      name: "diagram.png",
      kind: "image",
      status: "ready",
      previewUrl: "blob:diagram",
    };

    render(
      <>
        <AttachmentTray attachments={[imageAtt]} onRemove={vi.fn()} />
        <UnifiedPreviewModal />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "预览图片 diagram.png" }));
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull();
    expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();
  });

  it("previews desktop source=path image attachments via PR #1136 readAttachmentDataUrl capability grant", async () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==";
    const readAttachmentDataUrl = vi.fn(async () => dataUrl);
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };

    const pathAtt: ComposerAttachment = {
      id: "att-path-1",
      source: "path",
      path: "/Users/test/Desktop/design-shot.png",
      name: "design-shot.png",
      kind: "image",
      status: "ready",
    };

    render(
      <>
        <AttachmentTray attachments={[pathAtt]} onRemove={vi.fn()} />
        <UnifiedPreviewModal />
      </>,
    );

    const previewBtn = await screen.findByRole("button", { name: "预览图片 design-shot.png" });
    await waitFor(() => expect(readAttachmentDataUrl).toHaveBeenCalledWith("/Users/test/Desktop/design-shot.png"));

    fireEvent.click(previewBtn);
    const modal = await screen.findByTestId("unified-preview-modal");
    const img = await within(modal).findByRole("img", { name: "design-shot.png" });
    expect(img.getAttribute("src")).toBe(dataUrl);
  });

  it("P1-4: closes unified preview modal immediately when its image attachment is removed and never ghost-reopens", () => {
    const imageAtt: ComposerAttachment = {
      id: "att-img-1",
      source: "browser",
      name: "diagram.png",
      kind: "image",
      status: "ready",
      previewUrl: "blob:diagram-1",
    };

    const { rerender } = render(
      <>
        <AttachmentTray attachments={[imageAtt]} onRemove={vi.fn()} />
        <UnifiedPreviewModal />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "预览图片 diagram.png" }));
    expect(screen.getByTestId("unified-preview-modal")).toBeTruthy();

    // Remove attachment while modal is open -> closes immediately
    rerender(
      <>
        <AttachmentTray attachments={[]} onRemove={vi.fn()} />
        <UnifiedPreviewModal />
      </>,
    );
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();

    // Re-adding an attachment with the same id must NOT ghost-reopen modal
    rerender(
      <>
        <AttachmentTray attachments={[{ ...imageAtt, previewUrl: "blob:diagram-2" }]} onRemove={vi.fn()} />
        <UnifiedPreviewModal />
      </>,
    );
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();
  });

  it("H321: recognizes .heic/.heif attachments, renders transcoded JPEG preview, and degrades cleanly on browser img error", async () => {
    const pathHeic = createPathAttachment("/Users/test/Photos/IMG_001.HEIC", 0);
    expect(pathHeic.kind).toBe("image");

    const fileHeif = createFileAttachment(new File(["raw"], "IMG_002.heif", { type: "" }), 1);
    expect(fileHeif.kind).toBe("image");

    const transcodedJpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    const readAttachmentDataUrl = vi.fn(async () => transcodedJpeg);
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };

    render(
      <>
        <AttachmentTray attachments={[pathHeic]} onRemove={vi.fn()} />
        <UnifiedPreviewModal />
      </>,
    );

    const previewBtn = await screen.findByRole("button", { name: "预览图片 IMG_001.HEIC" });
    await waitFor(() => expect(readAttachmentDataUrl).toHaveBeenCalledWith("/Users/test/Photos/IMG_001.HEIC"));

    const thumbImg = await within(previewBtn).findByRole("img", { name: "IMG_001.HEIC" });
    expect(thumbImg.getAttribute("src")).toBe(transcodedJpeg);

    fireEvent.click(previewBtn);
    const modal = await screen.findByTestId("unified-preview-modal");
    const modalImg = await within(modal).findByRole("img", { name: "IMG_001.HEIC" });
    expect(modalImg.getAttribute("src")).toBe(transcodedJpeg);

    // Simulate a broken browser-mode HEIC blob thumbnail -> degrades to fallback icon without broken <img>.
    cleanup();
    resetPreviewSlotsForTests();
    const browserHeic: ComposerAttachment = {
      id: "att-browser-heic",
      source: "browser",
      name: "broken-browser.heic",
      kind: "image",
      status: "ready",
      previewUrl: "blob:heic-unsupported",
    };
    const { rerender } = render(<AttachmentTray attachments={[browserHeic]} onRemove={vi.fn()} />);
    const brokenImg = screen.getByRole("img", { name: "broken-browser.heic" });
    fireEvent.error(brokenImg);
    expect(screen.queryByRole("img", { name: "broken-browser.heic" })).toBeNull();

    // Removing the attachment prunes failedThumbKeys so a subsequent attachment with the same id/url retries cleanly.
    rerender(<AttachmentTray attachments={[]} onRemove={vi.fn()} />);
    rerender(<AttachmentTray attachments={[browserHeic]} onRemove={vi.fn()} />);
    expect(screen.getByRole("img", { name: "broken-browser.heic" })).toBeTruthy();
  });

  it("H354: classifies dropped directories via native bridge, renders folder chip, and warns on browser folder drop", async () => {
    const dirAtt = createPathAttachment("D:\\rdsh\\logs.png", 0, { isDirectory: true });
    expect(dirAtt.kind).toBe("directory");
    expect(dirAtt.name).toBe("logs.png");
    expect(attachmentDetail(dirAtt)).toBe("文件夹");

    let dropHandler: ((payload: { phase: "enter" | "over" | "drop" | "leave"; paths: string[] }) => void) | null = null;
    const classifyDroppedPaths = vi.fn(async (paths: string[]) =>
      paths.map((p) => ({ path: p, isDirectory: p.endsWith("logs") })),
    );
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      classifyDroppedPaths,
      onFileDrop: (handler) => {
        dropHandler = handler;
        return () => {
          dropHandler = null;
        };
      },
    };
    const onSend = vi.fn(async (_payload?: unknown) => {});
    render(
      <MemoryRouter>
        <GooseComposer submitShortcut="enter" onSend={onSend} />
      </MemoryRouter>,
    );

    expect(dropHandler).toBeTruthy();
    act(() => {
      dropHandler?.({ phase: "drop", paths: ["D:\\rdsh\\logs", "D:\\rdsh\\err.txt"] });
    });

    await waitFor(() => expect(classifyDroppedPaths).toHaveBeenCalledWith(["D:\\rdsh\\logs", "D:\\rdsh\\err.txt"]));
    await waitFor(() => expect(screen.getByText("文件夹")).toBeTruthy());
    const dirChip = screen.getByText("logs").closest("[data-kind]") as HTMLElement;
    expect(dirChip.getAttribute("data-kind")).toBe("directory");
    expect(dirChip.querySelector("svg")).toBeTruthy();
    const fileChip = screen.getByText("err.txt").closest("[data-kind]") as HTMLElement;
    expect(fileChip.getAttribute("data-kind")).toBe("file");

    // Submit and verify the directory attachment arrives with kind === "directory"
    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({
      attachments: [
        expect.objectContaining({ path: "D:\\rdsh\\logs", kind: "directory", name: "logs" }),
        expect.objectContaining({ path: "D:\\rdsh\\err.txt", kind: "file", name: "err.txt" }),
      ],
    });

    // Browser HTML5 folder drop shows clear Chinese guidance instead of rejecting a 0-byte pseudo-file.
    cleanup();
    delete window.hermesDesktop;
    render(
      <MemoryRouter>
        <GooseComposer />
      </MemoryRouter>,
    );
    const box = document.querySelector('[data-part="composer-box"]') as HTMLElement;
    const validFile = new File(["ok"], "note.txt", { type: "text/plain" });
    fireEvent.drop(box, {
      dataTransfer: {
        types: ["Files"],
        getData: () => "",
        files: [new File([], "logs"), validFile],
        items: [
          {
            kind: "file",
            webkitGetAsEntry: () => ({ isDirectory: true }),
            getAsFile: () => new File([], "logs"),
          },
          {
            kind: "file",
            webkitGetAsEntry: () => ({ isDirectory: false }),
            getAsFile: () => validFile,
          },
        ],
      },
    });
    expect(screen.getByText("网页端暂不支持直接拖入文件夹，请改选其中的具体文件。")).toBeTruthy();
    expect(screen.getByText("note.txt")).toBeTruthy();
  });

  it("H354 P1-3: awaits in-flight classifyDroppedPaths on immediate Enter, includes the folder, prevents duplicate send, and never leaks chip into next draft", async () => {
    let dropHandler: ((payload: { phase: "enter" | "over" | "drop" | "leave"; paths: string[] }) => void) | null = null;
    let resolveClassify!: (value: Array<{ path: string; isDirectory: boolean }>) => void;
    const classifyDroppedPaths = vi.fn(
      () => new Promise<Array<{ path: string; isDirectory: boolean }>>((resolve) => {
        resolveClassify = resolve;
      }),
    );
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      classifyDroppedPaths,
      onFileDrop: (handler) => {
        dropHandler = handler;
        return () => {
          dropHandler = null;
        };
      },
    };
    const onSend = vi.fn(async (_payload?: unknown) => {});
    const { rerender } = render(
      <MemoryRouter>
        <GooseComposer initial="帮我看日志" draftScopeKey="sess-1" submitShortcut="enter" onSend={onSend} />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;

    // Drop folder while classifyDroppedPaths is still pending, then immediately press Enter twice.
    act(() => {
      dropHandler?.({ phase: "drop", paths: ["D:\\rdsh\\logs"] });
    });
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    // Must NOT have sent with attachments: [] before classification settles.
    expect(onSend).not.toHaveBeenCalled();

    // Now resolve classification -> send fires once with the directory attachment and clears cleanly.
    await act(async () => {
      resolveClassify([{ path: "D:\\rdsh\\logs", isDirectory: true }]);
      await Promise.resolve();
    });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({
      text: "帮我看日志",
      attachments: [
        expect.objectContaining({ path: "D:\\rdsh\\logs", kind: "directory", name: "logs" }),
      ],
    });
    await waitFor(() => {
      expect(textarea.value).toBe("");
      expect(screen.queryByText("logs")).toBeNull();
      expect(screen.queryByText("文件夹")).toBeNull();
    });

    // Also verify switching draftScopeKey while a drop classification is in flight discards the late callback.
    let resolveLate!: (value: Array<{ path: string; isDirectory: boolean }>) => void;
    classifyDroppedPaths.mockImplementationOnce(
      () => new Promise<Array<{ path: string; isDirectory: boolean }>>((resolve) => {
        resolveLate = resolve;
      }),
    );
    act(() => {
      dropHandler?.({ phase: "drop", paths: ["D:\\rdsh\\stale-dir"] });
    });
    rerender(
      <MemoryRouter>
        <GooseComposer initial="" draftScopeKey="sess-2" submitShortcut="enter" onSend={onSend} />
      </MemoryRouter>,
    );
    await act(async () => {
      resolveLate([{ path: "D:\\rdsh\\stale-dir", isDirectory: true }]);
      await Promise.resolve();
    });
    expect(screen.queryByText("stale-dir")).toBeNull();
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("H367: previews folded long-paste and browser text file cards in UnifiedPreviewModal", async () => {
    const longPaste = {
      id: "paste-h367",
      text: "第一行日志\n第二行详细堆栈信息",
      preview: "第一行日志",
      lineCount: 42,
      charCount: 3120,
    };
    const jsonFile = new File(['{"status":"ok","latencyMs":128}'], "trace.json", {
      type: "application/json",
    });
    Object.defineProperty(jsonFile, "text", {
      value: async () => '{"status":"ok","latencyMs":128}',
    });
    const textAttachment = createFileAttachment(jsonFile, 0);
    const onExpand = vi.fn();
    const onRemovePaste = vi.fn();

    render(
      <>
        <AttachmentTray
          attachments={[textAttachment]}
          onRemove={vi.fn()}
          pastedTexts={[longPaste]}
          onExpandPastedText={onExpand}
          onRemovePastedText={onRemovePaste}
        />
        <UnifiedPreviewModal />
      </>,
    );

    // Clicking folded long-paste card opens inline-text preview in UnifiedPreviewModal.
    fireEvent.click(screen.getByRole("button", { name: /预览粘贴文本/ }));
    const pasteModal = await screen.findByTestId("unified-preview-modal");
    expect(within(pasteModal).getByTestId("unified-preview-inline-text").textContent).toBe(
      "第一行日志\n第二行详细堆栈信息",
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();

    // Clicking browser JSON file card opens inline-text preview in UnifiedPreviewModal.
    fireEvent.click(screen.getByRole("button", { name: "预览文件 trace.json" }));
    const fileModal = await screen.findByTestId("unified-preview-modal");
    expect(within(fileModal).getByTestId("unified-preview-inline-text").textContent).toBe(
      '{"status":"ok","latencyMs":128}',
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();

    // Expand and remove controls still work independently.
    fireEvent.click(screen.getByRole("button", { name: "展开为正文" }));
    expect(onExpand).toHaveBeenCalledWith("paste-h367");
    fireEvent.click(screen.getByRole("button", { name: "移除粘贴文本" }));
    expect(onRemovePaste).toHaveBeenCalledWith("paste-h367");
  });

  it("P2-1 & P2-2: blocks binary .xlsx inline text preview, allows .csv, and closes inline preview when the active card is removed while other cards remain", async () => {
    const xlsxTextSpy = vi.fn(async () => "PK\u0003\u0004binary");
    const xlsxFile = new File(["PK"], "budget.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    Object.defineProperty(xlsxFile, "text", { value: xlsxTextSpy });

    const csvFile = new File(["a,b\n1,2"], "metrics.csv", { type: "text/csv" });
    Object.defineProperty(csvFile, "text", { value: async () => "a,b\n1,2" });

    const paste1 = { id: "p-1", text: "第一份长文本", preview: "第一份长文本", lineCount: 40, charCount: 2600 };
    const paste2 = { id: "p-2", text: "第二份长文本", preview: "第二份长文本", lineCount: 41, charCount: 2700 };

    const xlsxAtt = createFileAttachment(xlsxFile, 0);
    const csvAtt = createFileAttachment(csvFile, 1);

    const { rerender } = render(
      <>
        <AttachmentTray
          attachments={[xlsxAtt, csvAtt]}
          onRemove={vi.fn()}
          pastedTexts={[paste1, paste2]}
          onRemovePastedText={vi.fn()}
        />
        <UnifiedPreviewModal />
      </>,
    );

    // Binary .xlsx must NOT offer inline-text preview button.
    expect(screen.queryByRole("button", { name: "预览文件 budget.xlsx" })).toBeNull();
    expect(xlsxTextSpy).not.toHaveBeenCalled();

    // Plain .csv DOES open inline-text preview.
    fireEvent.click(screen.getByRole("button", { name: "预览文件 metrics.csv" }));
    const csvModal = await screen.findByTestId("unified-preview-modal");
    expect(within(csvModal).getByTestId("unified-preview-inline-text").textContent).toBe("a,b\n1,2");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("unified-preview-modal")).toBeNull();

    // Open paste1 preview, then remove ONLY paste1 while paste2 & attachments remain -> modal closes immediately!
    fireEvent.click(screen.getByRole("button", { name: "预览粘贴文本：第一份长文本" }));
    expect(await screen.findByTestId("unified-preview-modal")).toBeTruthy();

    rerender(
      <>
        <AttachmentTray
          attachments={[xlsxAtt, csvAtt]}
          onRemove={vi.fn()}
          pastedTexts={[paste2]}
          onRemovePastedText={vi.fn()}
        />
        <UnifiedPreviewModal />
      </>,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("unified-preview-modal")).toBeNull();
    });
  });
});
