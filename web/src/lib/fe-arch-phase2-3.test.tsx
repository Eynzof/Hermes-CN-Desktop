// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEmptyChatRuntime,
  EMPTY_CHAT_RUNTIME,
  eventSeq,
  MAX_CACHED_SESSION_RUNTIMES,
  nextClarificationIndex,
  pruneIdleSessionRuntimes,
  reduceGatewayEvent,
} from "@/stores/chat";
import {
  createEmptyChatRuntime as subCreateEmpty,
  EMPTY_CHAT_RUNTIME as subEmpty,
} from "@/stores/chat-runtime/types";
import {
  MAX_CACHED_SESSION_RUNTIMES as subMax,
  pruneIdleSessionRuntimes as subPrune,
} from "@/stores/chat-runtime/lru";
import { reduceGatewayEvent as subReduce } from "@/stores/chat-runtime/reducer";
import {
  expandPersistedSteers,
  mergeHermesUIMessages,
  splitSteerInjections,
} from "@/components/chat/message-adapter";
import {
  expandPersistedSteers as subExpandSteers,
  mergeHermesUIMessages as subMergeMessages,
} from "@/components/chat/adapter/merge-messages";
import { splitSteerInjections as subSplitSteers } from "@/components/chat/adapter/part-helpers";
import {
  arrayBufferToBase64,
  isTauriDevMode,
  normalizeTauriInvokeError,
  resolveBootstrapOverlayTone,
  showBootstrapOverlay,
} from "@/lib/tauri-bridge";
import {
  arrayBufferToBase64 as subToBase64,
  isTauriDevMode as subIsDev,
  normalizeTauriInvokeError as subNormalizeErr,
} from "@/lib/tauri-bridge-parts/ipc-helpers";
import {
  resolveBootstrapOverlayTone as subResolveTone,
  showBootstrapOverlay as subShowOverlay,
} from "@/lib/tauri-bridge-parts/bootstrap-overlay";
import { MessageTimeline } from "@/components/chat/message-timeline";
import type { ChatMessage } from "@/components/chat/chat-types";

afterEach(() => {
  cleanup();
});

describe("Phase 2.3 — Strangler facade identity & stable data-part contracts", () => {
  it("preserves exact re-export identity across stores/chat, message-adapter, and tauri-bridge facades", () => {
    expect(createEmptyChatRuntime).toBe(subCreateEmpty);
    expect(EMPTY_CHAT_RUNTIME).toBe(subEmpty);
    expect(MAX_CACHED_SESSION_RUNTIMES).toBe(subMax);
    expect(pruneIdleSessionRuntimes).toBe(subPrune);
    expect(reduceGatewayEvent).toBe(subReduce);
    expect(typeof eventSeq).toBe("function");
    expect(typeof nextClarificationIndex).toBe("function");

    expect(expandPersistedSteers).toBe(subExpandSteers);
    expect(mergeHermesUIMessages).toBe(subMergeMessages);
    expect(splitSteerInjections).toBe(subSplitSteers);

    expect(arrayBufferToBase64).toBe(subToBase64);
    expect(isTauriDevMode).toBe(subIsDev);
    expect(normalizeTauriInvokeError).toBe(subNormalizeErr);
    expect(resolveBootstrapOverlayTone).toBe(subResolveTone);
    expect(showBootstrapOverlay).toBe(subShowOverlay);
  });

  it("exposes additive data-part semantic DOM contracts on MessageTimeline alongside CSS module classes", () => {
    const messages: ChatMessage[] = [
      {
        id: "u1",
        role: "user",
        text: "你好 Hermes",
        createdAt: 1_700_000_000_000,
        status: "complete",
      },
      {
        id: "a1",
        role: "assistant",
        text: "你好，有什么我可以帮你？",
        createdAt: 1_700_000_001_000,
        status: "complete",
      },
    ];

    const { container } = render(
      <MemoryRouter>
        <MessageTimeline messages={messages} />
      </MemoryRouter>,
    );

    expect(container.querySelector('[data-part="timeline-frame"]')).not.toBeNull();
    expect(container.querySelector('[data-part="timeline-scroll"]')).not.toBeNull();
    const rows = container.querySelectorAll('[data-part="message-row"]');
    expect(rows.length).toBe(2);
    // Existing CSS module class substring selector contracts remain intact.
    expect(container.querySelectorAll('[class*="messageRow"]').length).toBe(2);
    expect(container.querySelectorAll('[data-part="message-bubble"]').length).toBe(2);
  });
});
