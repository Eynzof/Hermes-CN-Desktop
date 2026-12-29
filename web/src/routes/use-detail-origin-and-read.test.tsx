// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail } from "@hermes/protocol";
import {
  __resetReadAnchorsForTests,
  buildReadAnchorKey,
  getUnreadVisit,
} from "@/lib/read-anchor";
import { __resetUiStoreForTests } from "@/lib/ui-store";

const markSessionReadMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/session-unread", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-unread")>();
  return {
    ...actual,
    markSessionRead: markSessionReadMock,
  };
});

import { useDetailOriginAndRead } from "./use-detail-origin-and-read";

function Harness({ sessionData }: { sessionData: SessionDetail }) {
  const badge = useDetailOriginAndRead({
    sessionId: sessionData.id,
    profile: "work",
    sessionData,
  });
  return <div>{badge}</div>;
}

afterEach(() => {
  cleanup();
  markSessionReadMock.mockClear();
  __resetReadAnchorsForTests();
  __resetUiStoreForTests();
});

describe("useDetailOriginAndRead unread visit snapshot", () => {
  it("records in-visit unread marker with last_read_at before clearing server unread state", async () => {
    const qc = new QueryClient();
    const sessionData = {
      id: "sess-unread-1",
      profile: "work",
      title: "Unread Session",
      source: "local",
      model: "demo",
      started_at: 100,
      ended_at: null,
      last_active: 500,
      last_read_at: 250,
      unread: true,
      message_count: 6,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
    } as SessionDetail;

    render(
      <QueryClientProvider client={qc}>
        <Harness sessionData={sessionData} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(markSessionReadMock).toHaveBeenCalledTimes(1);
    });

    const visit = getUnreadVisit(buildReadAnchorKey("work", "sess-unread-1"));
    expect(visit).not.toBeNull();
    expect(visit?.lastReadAt).toBe(250);
    expect(visit?.activityStamp).toBe(500);
  });
});
