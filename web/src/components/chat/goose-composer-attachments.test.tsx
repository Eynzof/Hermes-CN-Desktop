// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment, ComposerDraftController } from "./composer-types";
import { GooseComposer } from "./goose-composer";
import {
  AttachmentTray,
  LONG_PASTE_CHAR_THRESHOLD,
  LONG_PASTE_LINE_THRESHOLD,
  assemblePromptWithPastedTexts,
  attachmentDetail,
  shouldFoldPastedText,
} from "./goose-composer-attachments";

afterEach(cleanup);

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

  it("opens and closes image lightbox preview on click and Escape", () => {
    const imageAtt: ComposerAttachment = {
      id: "att-img",
      source: "browser",
      name: "diagram.png",
      kind: "image",
      status: "ready",
      previewUrl: "blob:diagram",
    };

    render(<AttachmentTray attachments={[imageAtt]} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "预览图片 diagram.png" }));
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull();
  });

  it("P1-4: closes lightbox immediately when its image attachment is removed and never ghost-reopens", () => {
    const imageAtt: ComposerAttachment = {
      id: "att-img-1",
      source: "browser",
      name: "diagram.png",
      kind: "image",
      status: "ready",
      previewUrl: "blob:diagram-1",
    };

    const { rerender } = render(<AttachmentTray attachments={[imageAtt]} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "预览图片 diagram.png" }));
    expect(screen.getByTestId("attachment-lightbox")).toBeTruthy();

    // Remove attachment while lightbox is open -> closes immediately
    rerender(<AttachmentTray attachments={[]} onRemove={vi.fn()} />);
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull();

    // Re-adding an attachment with the same id must NOT ghost-reopen lightbox
    rerender(<AttachmentTray attachments={[{ ...imageAtt, previewUrl: "blob:diagram-2" }]} onRemove={vi.fn()} />);
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull();
  });
});
