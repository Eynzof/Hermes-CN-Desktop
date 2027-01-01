// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedPreviewModal, resetPreviewSlotsForTests } from "@/features/preview";
import { previewRailSelectionMapAtom } from "@/stores/preview-rail";
import type { ChatMessage } from "../chat-types";
import { MessageTimeline } from "../message-timeline";
import { MessageBubble } from "./message-bubble";

describe("MessageBubble sent user attachments (H367)", () => {
  afterEach(() => {
    cleanup();
    resetPreviewSlotsForTests();
    delete window.hermesDesktop;
    vi.restoreAllMocks();
  });

  it("renders structured file, folder, and image cards above the blue text bubble with zero raw marker leakage", () => {
    const store = createStore();
    const message: ChatMessage = {
      id: "user-mixed-1",
      role: "user",
      text: "帮我对比这份报告和日志里的报错",
      createdAt: 1_800_000_000_000,
      images: [
        { url: "data:image/png;base64,iVBORw0KGgo=", name: "error-screen.png", alt: "error-screen.png" },
      ],
      attachments: [
        { kind: "file", name: "q4-report.pdf", path: "/Users/enzo/docs/q4-report.pdf", sizeText: "2.4 MB" },
        { kind: "directory", name: "logs", path: "/Users/enzo/work/logs" },
      ],
      preservedAttachmentMarkers: [
        "[User attached file: /Users/enzo/docs/q4-report.pdf]",
        "[User attached directory: /Users/enzo/work/logs]",
      ],
    };

    const { container } = render(
      <Provider store={store}>
        <MessageBubble message={message} messageIndex={0} sessionId="sess-1" profile="default" />
      </Provider>,
    );

    const bubble = container.querySelector('[data-part="message-bubble"][data-role="user"]');
    expect(bubble).toBeTruthy();
    expect(screen.getByTestId("user-message-attachments")).toBeTruthy();
    expect(bubble?.querySelector('[data-part="user-text-bubble"]')).toBeTruthy();
    expect(screen.getByText("帮我对比这份报告和日志里的报错")).toBeTruthy();
    expect(screen.getByRole("img", { name: "error-screen.png" })).toBeTruthy();

    const fileCard = bubble?.querySelector('[data-part="user-attachment-card"][data-kind="file"]');
    const dirCard = bubble?.querySelector('[data-part="user-attachment-card"][data-kind="directory"]');
    expect(fileCard?.textContent).toContain("q4-report.pdf");
    expect(fileCard?.textContent).toContain("PDF · 2.4 MB");
    expect(dirCard?.textContent).toContain("logs");
    expect(dirCard?.textContent).toContain("文件夹");

    expect(bubble?.textContent).not.toContain("[User attached");
    expect(bubble?.textContent).not.toContain("@file:");
    expect(bubble?.textContent).not.toContain("@folder:");
  });

  it("omits the empty blue text bubble when a user message contains only attachments", () => {
    const store = createStore();
    const message: ChatMessage = {
      id: "user-att-only",
      role: "user",
      createdAt: 1_800_000_000_000,
      attachments: [
        { kind: "file", name: "spec.md", path: "/Users/enzo/docs/spec.md" },
        { kind: "directory", name: "assets", path: "/Users/enzo/docs/assets" },
      ],
    };

    const { container } = render(
      <Provider store={store}>
        <MessageBubble message={message} messageIndex={0} sessionId="sess-1" profile="default" />
      </Provider>,
    );

    const bubble = container.querySelector('[data-part="message-bubble"][data-role="user"]');
    expect(bubble).toBeTruthy();
    expect(screen.getByTestId("user-message-attachments")).toBeTruthy();
    expect(bubble?.querySelector('[data-part="user-text-bubble"]')).toBeNull();
    expect(bubble?.textContent).toContain("spec.md");
    expect(bubble?.textContent).toContain("assets");
    expect(bubble?.textContent).not.toContain("[User attached");
  });

  it("opens right Preview Rail on workspace file card click and reveals local folder via native bridge", async () => {
    const store = createStore();
    const revealInFileManager = vi.fn(async () => undefined);
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      revealInFileManager,
    };

    const message: ChatMessage = {
      id: "user-click-1",
      role: "user",
      text: "请查看",
      createdAt: 1_800_000_000_000,
      attachments: [
        { kind: "file", name: "main.ts", path: "/Users/enzo/work/src/main.ts" },
        { kind: "directory", name: "logs", path: "/Users/enzo/work/logs" },
      ],
    };

    render(
      <Provider store={store}>
        <MessageBubble message={message} messageIndex={0} sessionId="sess-preview" profile="default" />
        <UnifiedPreviewModal />
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "文件附件：main.ts" }));
    await waitFor(() => {
      expect(store.get(previewRailSelectionMapAtom)["sess-preview"]?.filePath).toBe(
        "/Users/enzo/work/src/main.ts",
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "文件夹附件：logs" }));
    await waitFor(() => {
      expect(revealInFileManager).toHaveBeenCalledWith("/Users/enzo/work/logs");
    });
  });

  it("keeps attachment-only user messages visible inside MessageTimeline without an empty blue bubble", () => {
    const store = createStore();
    const messages: ChatMessage[] = [
      {
        id: "user-att-only-timeline",
        role: "user",
        createdAt: 1_800_000_000_000,
        attachments: [
          { kind: "file", name: "hotfix-spec.md", path: "/Users/enzo/docs/hotfix-spec.md" },
          { kind: "directory", name: "crash-dumps", path: "/Users/enzo/work/crash-dumps" },
        ],
      },
    ];

    const { container } = render(
      <Provider store={store}>
        <MessageTimeline messages={messages} sessionKey="sess-att-only" />
      </Provider>,
    );

    expect(container.querySelectorAll('[data-part="user-attachment-card"]')).toHaveLength(2);
    expect(container.querySelector('[data-part="user-text-bubble"]')).toBeNull();
    expect(container.textContent).toContain("hotfix-spec.md");
    expect(container.textContent).toContain("crash-dumps");
  });

  it("P1-5 & P2-3: fails closed on malicious schemes/UNC/traversal/SVG data URLs while labeling safe fallback images correctly", async () => {
    const store = createStore();
    const revealInFileManager = vi.fn(async () => undefined);
    const openWorkspacePath = vi.fn(async () => ({ ok: true, status: 200, statusText: "OK", headers: {}, body: "" }));
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      revealInFileManager,
      openWorkspacePath,
    };

    const unsafeMessage: ChatMessage = {
      id: "user-unsafe-1",
      role: "user",
      text: "测试安全边界",
      createdAt: 1_800_000_000_000,
      attachments: [
        { kind: "file", name: "xss.js", path: "javascript:alert(1)" },
        { kind: "file", name: "passwd", path: "file:///etc/passwd" },
        { kind: "directory", name: "share", path: "//attacker.com/share" },
        { kind: "file", name: "escape.txt", path: "/workspace/../../etc/passwd" },
        { kind: "image", name: "evil.svg", path: "data:image/svg+xml;base64,PHN2Zy8+" },
        { kind: "image", name: "remote.png", path: "https://evil.example/a.png" },
      ],
    };

    const { container } = render(
      <Provider store={store}>
        <MessageBubble message={unsafeMessage} messageIndex={0} sessionId="sess-sec" profile="default" />
        <UnifiedPreviewModal />
      </Provider>,
    );

    const cards = container.querySelectorAll('[data-part="user-attachment-card"]');
    expect(cards).toHaveLength(6);
    for (const card of cards) {
      expect(card.tagName).toBe("DIV");
    }
    expect(store.get(previewRailSelectionMapAtom)["sess-sec"]).toBeUndefined();
    expect(revealInFileManager).not.toHaveBeenCalled();
    expect(openWorkspacePath).not.toHaveBeenCalled();

    cleanup();
    resetPreviewSlotsForTests();

    const safeImageFallback: ChatMessage = {
      id: "user-img-fallback",
      role: "user",
      text: "安全图片卡片",
      createdAt: 1_800_000_000_000,
      attachments: [
        {
          kind: "image",
          name: "shot.png",
          path: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==",
        },
      ],
    };

    render(
      <Provider store={store}>
        <MessageBubble message={safeImageFallback} messageIndex={0} sessionId="sess-img" profile="default" />
        <UnifiedPreviewModal />
      </Provider>,
    );

    const imgBtn = screen.getByRole("button", { name: "图片附件：shot.png" });
    fireEvent.click(imgBtn);
    expect(await screen.findByTestId("unified-preview-modal")).toBeTruthy();
  });
});
