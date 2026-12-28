// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { parseGatewayEvent } from "@hermes/protocol";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment, ComposerSubmitControls, ComposerSubmitPayload } from "@/components/chat/composer-types";
import { applyGatewayEventAtom, setSessionErrorAtom, startPromptAtom } from "@/stores/chat";
import { activeSessionIdAtom } from "@/stores/ui";
import { DetailRoute } from "./detail";

const submitRecoverableMock = vi.fn();
let capturedComposerSend: ((payload: ComposerSubmitPayload, controls: ComposerSubmitControls) => Promise<void> | void) | undefined;
let capturedTimelineRetryError: (() => void) | undefined;

vi.mock("@/hooks/use-submit-recoverable-prompt", () => ({
  useSubmitRecoverablePrompt: () => submitRecoverableMock,
}));

vi.mock("@/components/chat/goose-composer", () => ({
  GooseComposer: (props: { onSend?: (payload: ComposerSubmitPayload, controls: ComposerSubmitControls) => Promise<void> | void }) => {
    capturedComposerSend = props.onSend;
    return <div data-testid="composer-stub" />;
  },
}));

vi.mock("@/components/chat/message-timeline", () => ({
  MessageTimeline: (props: { onRetryError?: () => void }) => {
    capturedTimelineRetryError = props.onRetryError;
    return props.onRetryError ? (
      <button type="button" onClick={props.onRetryError}>重试出错消息</button>
    ) : null;
  },
}));

const gatewayStub = {
  getSessionUsage: async () => ({}),
  closeSession: vi.fn(),
  resumeSession: vi.fn(),
  interruptSession: vi.fn(),
  retryNowSession: vi.fn(),
  redirectSession: vi.fn(),
  compressSession: vi.fn(),
  getModelOptions: vi.fn(),
  setSessionModel: vi.fn(),
  setSessionReasoningEffort: vi.fn(),
  completePath: vi.fn(),
  execSlashCommand: vi.fn(),
  undoSessionTurns: vi.fn(),
  regenerateSessionMessage: vi.fn(),
};

vi.mock("@/components/chat/preview-rail/preview-rail", () => ({ PreviewRail: () => null }));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => gatewayStub,
}));

describe("DetailRoute error card retry preserves attachments (P1-1)", () => {
  beforeEach(() => {
    submitRecoverableMock.mockReset().mockResolvedValue(undefined);
    capturedComposerSend = undefined;
    capturedTimelineRetryError = undefined;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("preserves original attachments and text when retrying a failed message sent with attachments", async () => {
    const id = "20261228_100000_retry1";
    const store = createStore();
    store.set(activeSessionIdAtom, id);

    render(
      <Provider store={store}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })}>
          <MemoryRouter initialEntries={[`/tasks/${id}`]}>
            <Routes><Route path="/tasks/:taskId" element={<DetailRoute />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    const attachment: ComposerAttachment = {
      id: "att-1",
      source: "path",
      path: "/tmp/design-spec.png",
      name: "design-spec.png",
      kind: "image",
      mimeType: "image/png",
      status: "ready",
    };

    // Simulate user sending a prompt with an image attachment, then backend failing the turn.
    await act(async () => {
      await capturedComposerSend?.(
        { text: "分析这张截图", attachments: [attachment] },
        { updateAttachment: () => {} },
      );
      store.set(startPromptAtom, {
        sessionId: id,
        text: "分析这张截图\n\n附件：design-spec.png",
        now: 1_800_000_000_000,
        images: [{ url: "/tmp/design-spec.png", name: "design-spec.png", mimeType: "image/png" }],
      });
      store.set(setSessionErrorAtom, {
        sessionId: id,
        message: "upstream 502",
        since: 1_800_000_000_000,
      });
    });

    expect(submitRecoverableMock).toHaveBeenCalledTimes(1);
    submitRecoverableMock.mockClear();

    const retryBtn = await screen.findByRole("button", { name: "重试出错消息" });
    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(submitRecoverableMock).toHaveBeenCalledTimes(1);
    });
    const retriedPayload = submitRecoverableMock.mock.calls[0]?.[1] as ComposerSubmitPayload;
    expect(retriedPayload.text).toBe("分析这张截图");
    expect(retriedPayload.attachments).toHaveLength(1);
    expect(retriedPayload.attachments[0]).toMatchObject({
      path: "/tmp/design-spec.png",
      name: "design-spec.png",
      kind: "image",
      status: "ready",
    });
  });

  it("reconstructs image attachments from the last user message when retrying after reload", async () => {
    const id = "20261228_100001_retry2";
    const store = createStore();
    store.set(activeSessionIdAtom, id);
    store.set(startPromptAtom, {
      sessionId: id,
      text: "请看这张图\n\n附件：diagram.png",
      now: 1_800_000_000_000,
      images: [{ url: "/srv/attachments/diagram.png", name: "diagram.png", mimeType: "image/png" }],
    });
    store.set(applyGatewayEventAtom, parseGatewayEvent({
      type: "error",
      session_id: id,
      payload: { message: "provider timeout" },
    }));

    render(
      <Provider store={store}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })}>
          <MemoryRouter initialEntries={[`/tasks/${id}`]}>
            <Routes><Route path="/tasks/:taskId" element={<DetailRoute />} /></Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    const retryBtn = await screen.findByRole("button", { name: "重试出错消息" });
    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(submitRecoverableMock).toHaveBeenCalledTimes(1);
    });
    const retriedPayload = submitRecoverableMock.mock.calls[0]?.[1] as ComposerSubmitPayload;
    expect(retriedPayload.attachments).toHaveLength(1);
    expect(retriedPayload.attachments[0]).toMatchObject({
      source: "path",
      path: "/srv/attachments/diagram.png",
      name: "diagram.png",
      kind: "image",
      mimeType: "image/png",
      status: "ready",
    });
    expect(retriedPayload.text).toBe("请看这张图");
  });
});
