// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail, SessionMessage, SessionSummary } from "@hermes/protocol";
import { MobileOriginBadge } from "@/components/session-origin-badge";
import {
  hermesUIMessageToChatMessage,
  legacySessionMessageToHermesUIMessage,
  storedMessageToChatMessage,
} from "./message-adapter";
import { MessageBubble } from "./timeline/message-bubble";
import { ChatFrostedHeader } from "./chat-frosted-header";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  patchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { useDetailOriginAndRead } from "@/routes/use-detail-origin-and-read";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function DetailOriginHarness(props: Parameters<typeof useDetailOriginAndRead>[0]) {
  const badge = useDetailOriginAndRead(props);
  return <div data-testid="origin-harness">{badge}</div>;
}

describe("H220 phase 2 mobile origin on messages, detail header, and unread clear", () => {
  it("propagates message-level client_kind through adapter and degrades cleanly when old Core omits it", () => {
    const mobileRow: SessionMessage = {
      id: 11,
      session_id: "s-mobile",
      role: "user",
      content: "在地铁上发一条消息",
      timestamp: 1_700_000_000,
      client_kind: "mobile",
    };
    const legacyRow: SessionMessage = {
      id: 12,
      session_id: "s-legacy",
      role: "user",
      content: "旧内核没有 client_kind",
      timestamp: 1_700_000_010,
    };

    const uiMobile = legacySessionMessageToHermesUIMessage(mobileRow);
    expect(uiMobile?.metadata?.clientKind).toBe("mobile");
    const chatMobile = uiMobile ? hermesUIMessageToChatMessage(uiMobile) : null;
    expect(chatMobile?.clientKind).toBe("mobile");

    const chatLegacy = storedMessageToChatMessage(legacyRow);
    expect(chatLegacy?.clientKind).toBeUndefined();
  });

  it("renders a 「手机端」 corner tag on user messages from mobile only (not desktop/assistant/old Core)", () => {
    const { rerender } = render(
      <MemoryRouter>
        <MessageBubble
          messageIndex={0}
          message={{
            id: "u-mobile",
            role: "user",
            text: "手机发来的指令",
            status: "complete",
            createdAt: Date.now(),
            clientKind: "mobile",
          }}
        />
      </MemoryRouter>,
    );

    const badge = screen.getByTestId("user-message-mobile-badge");
    expect(badge.textContent).toContain("手机端");

    rerender(
      <MemoryRouter>
        <MessageBubble
          messageIndex={1}
          message={{
            id: "u-desktop",
            role: "user",
            text: "桌面发来的指令",
            status: "complete",
            createdAt: Date.now(),
            clientKind: "desktop",
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("user-message-mobile-badge")).toBeNull();

    rerender(
      <MemoryRouter>
        <MessageBubble
          messageIndex={2}
          message={{
            id: "a-reply",
            role: "assistant",
            text: "助手回复",
            status: "complete",
            createdAt: Date.now(),
            clientKind: "mobile",
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("user-message-mobile-badge")).toBeNull();
  });

  it("renders sourceIdentity in ChatFrostedHeader next to the session title", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/s-mobile"]}>
        <ChatFrostedHeader
          title="手机端发起的巡检"
          sourceIdentity={<MobileOriginBadge testId="detail-mobile-origin-badge" />}
          previewOpen={false}
          previewToggleTitle="预览面板"
          subagentActive={0}
          onTogglePreview={vi.fn()}
          sessionYolo={{
            sessionYolo: false,
            globalYolo: false,
            busy: false,
            unsupported: false,
            onToggle: vi.fn(),
            onOpenGlobalSettings: vi.fn(),
          }}
          conversationWidthMode="large"
          onConversationWidthChange={vi.fn()}
          checkpointsOpen={false}
          onToggleCheckpoints={vi.fn()}
        />
      </MemoryRouter>,
    );

    const badge = screen.getByTestId("detail-mobile-origin-badge");
    expect(badge.textContent).toContain("手机端");
  });

  it("detects mobile origin from initiated_client_kind, last_client_kind, or pending[].client and clears unread on detail open", async () => {
    transport.fetchJSON.mockResolvedValue({
      session_id: "s-mob-1",
      exists: true,
      runtime_revision: 3,
      runtime_generation: 1,
    });
    transport.patchJSON.mockResolvedValue({ ok: true });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const summary: SessionSummary = {
      id: "s-mob-1",
      title: "手机未读会话",
      source: "web",
      model: "claude-opus-4-6",
      started_at: 100,
      ended_at: null,
      last_active: 200,
      message_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      profile: "work",
      initiated_client_kind: "mobile",
      unread: true,
    };
    qc.setQueryData(["sessions", "work", 50, 0, "active"], {
      sessions: [summary],
      total: 1,
      limit: 50,
      offset: 0,
    });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <DetailOriginHarness
          sessionId="s-mob-1"
          profile="work"
          sessionSummary={summary}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("detail-mobile-origin-badge").textContent).toContain("手机端");
    await waitFor(() => expect(transport.patchJSON).toHaveBeenCalledTimes(1));
    expect(transport.patchJSON).toHaveBeenCalledWith(
      "/api/sessions/s-mob-1?profile=work",
      expect.objectContaining({ unread: false, profile: "work" }),
    );

    // Pending mobile client triggers badge even before session summary refreshes
    const plainDetail: SessionDetail = {
      id: "s-pending-mob",
      title: "实时手机接入",
      source: "web",
      model: "claude-opus-4-6",
      started_at: 100,
      ended_at: null,
      message_count: 1,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
    };
    rerender(
      <QueryClientProvider client={qc}>
        <DetailOriginHarness
          sessionId="s-pending-mob"
          profile="default"
          sessionData={plainDetail}
          pendingAdmissions={[{ admission_id: "adm-1", client: { name: "hermes-ios", kind: "mobile" } }]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("detail-mobile-origin-badge").textContent).toContain("手机端");

    // Old Core (no client_kind / no pending mobile / no unread) renders no badge and triggers no extra PATCH
    rerender(
      <QueryClientProvider client={qc}>
        <DetailOriginHarness
          sessionId="s-old-core"
          profile="default"
          sessionData={{
            id: "s-old-core",
            title: "旧内核会话",
            source: "cli",
            model: "claude-opus-4-6",
            started_at: 100,
            ended_at: null,
            message_count: 1,
            input_tokens: 0,
            output_tokens: 0,
            estimated_cost_usd: null,
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("detail-mobile-origin-badge")).toBeNull();
    expect(transport.patchJSON).toHaveBeenCalledTimes(1);
  });
});
