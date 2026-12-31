// @vitest-environment jsdom
import { createStore, Provider } from "jotai";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import {
  hermesUIMessagesToChatMessages,
  legacySessionMessagesToHermesUIMessages,
} from "@/components/chat/message-adapter";
import { WikiRecallPill } from "@/components/chat/wiki-recall-pill";
import {
  __resetWorkbenchExtensionsForTests,
  registerWorkbenchExtension,
} from "@/lib/workbench-extensions";
import { resetGatewaySessionsAtom } from "@/stores/chat";
import {
  MAX_PAGES_PER_MESSAGE,
  MAX_RECALL_MESSAGE_KEYS,
  extractWikiRecallsFromMessage,
  parseWikiToolComplete,
  recordWikiToolCompleteAtom,
  wikiRecallByMessageAtom,
  wikiRecallEventsAtom,
  wikiRecallMessageKey,
} from "./wiki-recall";

const profileMock = vi.hoisted(() => ({ active: "default" }));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => profileMock.active,
}));

afterEach(() => {
  cleanup();
  profileMock.active = "default";
  __resetWorkbenchExtensionsForTests();
});

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe("wiki-recall WS parser, profile isolation, bounded eviction & WikiRecallPill", () => {
  it("parses canonical stringified JSON and legacy object tool.complete payloads for wiki_search / wiki_read / wiki_write", () => {
    const searchRes = parseWikiToolComplete({
      name: "wiki_search",
      result: JSON.stringify({
        hits: [
          { pageUid: "pg_1", pageTitle: "视觉准则", blockUid: "blk_1" },
          { pageUid: "pg_2", pageTitle: "发布清单", blockUid: "blk_2" },
          { pageUid: "pg_1", pageTitle: "视觉准则", blockUid: "blk_3" },
        ],
      }),
    });
    expect(searchRes?.toolName).toBe("wiki_search");
    expect(searchRes?.pages.map((p) => p.pageUid)).toEqual(["pg_1", "pg_2"]);
    expect(searchRes?.blockUids).toEqual(["blk_1", "blk_2", "blk_3"]);

    const readRes = parseWikiToolComplete({
      name: "wiki_read",
      result: {
        pageUid: "pg_rule",
        title: "北极星规则",
        blocks: [{ uid: "b1", pageUid: "pg_rule" }],
      },
    });
    expect(readRes?.pages).toEqual([
      { pageUid: "pg_rule", pageTitle: "北极星规则", toolName: "wiki_read" },
    ]);

    const writeRes = parseWikiToolComplete({
      name: "wiki_write",
      result: JSON.stringify({ pageUid: "pg_written", blockUid: "blk_w1" }),
    });
    expect(writeRes?.pages.map((p) => p.pageUid)).toEqual(["pg_written"]);
    expect(writeRes?.blockUids).toEqual(["blk_w1"]);

    expect(parseWikiToolComplete({ name: "web_search", result: '{"pageUid":"pg_1"}' })).toBeNull();
  });

  it("P0-4: isolates recall store by (profile, sessionId, messageId), deduplicates wire frames, bounds map <=100, and clears on reset", () => {
    const store = createStore();
    const payload = {
      name: "wiki_search",
      result: JSON.stringify({
        hits: [{ pageUid: "pg_secret", pageTitle: "私密档案A标题", blockUid: "b1" }],
      }),
    };

    // Wire-frame deduplication: identical wireId does not append duplicate event
    store.set(recordWikiToolCompleteAtom, {
      profile: "profile-a",
      sessionId: "s-shared",
      messageId: "m-shared",
      payload,
      wireId: 42,
    });
    store.set(recordWikiToolCompleteAtom, {
      profile: "profile-a",
      sessionId: "s-shared",
      messageId: "m-shared",
      payload,
      wireId: 42,
    });
    expect(store.get(wikiRecallEventsAtom)).toHaveLength(1);

    const sharedMsg: ChatMessage = {
      id: "m-shared",
      role: "assistant",
      text: "回复内容",
      createdAt: 1,
    };

    // P0-3: Explicit profile="profile-b" prop overrides activeProfile="profile-a" and prevents leakage!
    profileMock.active = "profile-a";
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-shared"]}>
          <WikiRecallPill sessionId="s-shared" profile="profile-b" message={sharedMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.queryByTestId("chat-wiki-recall-pill")).toBeNull();

    // Profile B with identical (sessionId, messageId) MUST NOT see Profile A's titles
    cleanup();
    profileMock.active = "profile-b";
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-shared"]}>
          <WikiRecallPill sessionId="s-shared" message={sharedMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.queryByTestId("chat-wiki-recall-pill")).toBeNull();

    // P2-2: Per-message pages list is bounded to MAX_PAGES_PER_MESSAGE (50)
    const manyHits = Array.from({ length: MAX_PAGES_PER_MESSAGE + 30 }, (_, i) => ({
      pageUid: `pg_bulk_${i}`,
      pageTitle: `Bulk ${i}`,
      blockUid: `b_${i}`,
    }));
    store.set(recordWikiToolCompleteAtom, {
      profile: "profile-a",
      sessionId: "s-bulk",
      messageId: "m-bulk",
      payload: { name: "wiki_search", result: JSON.stringify({ hits: manyHits }) },
      wireId: 999,
    });
    expect(
      store.get(wikiRecallByMessageAtom)[wikiRecallMessageKey("profile-a", "s-bulk", "m-bulk")]?.length,
    ).toBe(MAX_PAGES_PER_MESSAGE);

    // R3 P2: Merged store (35) + historical tool output (35 distinct) in WikiRecallPill is capped at 50
    const store35 = Array.from({ length: 35 }, (_, i) => ({
      pageUid: `pg_store_${i}`,
      pageTitle: `Store ${i}`,
      blockUid: `bs_${i}`,
    }));
    const tools35 = Array.from({ length: 35 }, (_, i) => ({
      pageUid: `pg_tool_${i}`,
      pageTitle: `Tool ${i}`,
      blockUid: `bt_${i}`,
    }));
    store.set(recordWikiToolCompleteAtom, {
      profile: "profile-a",
      sessionId: "s-merge",
      messageId: "m-merge",
      payload: { name: "wiki_search", result: JSON.stringify({ hits: store35 }) },
      wireId: 1001,
    });
    const mergedMsg: ChatMessage = {
      id: "m-merge",
      role: "assistant",
      text: "合并去重测试",
      createdAt: 2,
      tools: [
        {
          tool_id: "t-merge",
          name: "wiki_search",
          status: "done",
          startedAt: 1,
          preview: JSON.stringify({ hits: tools35 }),
        },
      ],
    };
    cleanup();
    profileMock.active = "profile-a";
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-merge"]}>
          <WikiRecallPill sessionId="s-merge" profile="profile-a" message={mergedMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByTestId("chat-wiki-recall-pill").textContent).toContain(
      `用到了 ${MAX_PAGES_PER_MESSAGE} 条记忆`,
    );

    // Tools-only historical message with 65 hits is also capped at 50
    const tools65 = Array.from({ length: 65 }, (_, i) => ({
      pageUid: `pg_hist_${i}`,
      pageTitle: `Hist ${i}`,
      blockUid: `bh_${i}`,
    }));
    const histMsg: ChatMessage = {
      id: "m-hist-65",
      role: "assistant",
      text: "历史消息上限测试",
      createdAt: 3,
      tools: [
        {
          tool_id: "t-hist",
          name: "wiki_search",
          status: "done",
          startedAt: 1,
          preview: JSON.stringify({ hits: tools65 }),
        },
      ],
    };
    expect(extractWikiRecallsFromMessage(histMsg)).toHaveLength(MAX_PAGES_PER_MESSAGE);
    cleanup();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-merge"]}>
          <WikiRecallPill sessionId="s-merge" profile="profile-a" message={histMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByTestId("chat-wiki-recall-pill").textContent).toContain(
      `用到了 ${MAX_PAGES_PER_MESSAGE} 条记忆`,
    );

    // Profile A sees its own pill and carries &profile=profile-a on navigation
    cleanup();
    profileMock.active = "profile-a";
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-shared"]}>
          <WikiRecallPill sessionId="s-shared" message={sharedMsg} />
          <Routes>
            <Route path="*" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    const pill = screen.getByTestId("chat-wiki-recall-pill");
    expect(pill.getAttribute("title")).toContain("私密档案A标题");
    fireEvent.click(pill);
    expect(screen.getByTestId("loc").textContent).toBe("/knowledge?focus=pg_secret&profile=profile-a");

    // Bounded message map eviction <= 100
    for (let i = 0; i < MAX_RECALL_MESSAGE_KEYS + 30; i += 1) {
      store.set(recordWikiToolCompleteAtom, {
        profile: "profile-a",
        sessionId: "s-many",
        messageId: `m-${i}`,
        payload: {
          name: "wiki_read",
          result: { pageUid: `pg_${i}`, title: `Page ${i}` },
        },
        wireId: 100 + i,
      });
    }
    expect(Object.keys(store.get(wikiRecallByMessageAtom)).length).toBeLessThanOrEqual(
      MAX_RECALL_MESSAGE_KEYS,
    );

    // Gateway session reset wipes both recall events and per-message map
    store.set(resetGatewaySessionsAtom);
    expect(store.get(wikiRecallEventsAtom)).toHaveLength(0);
    expect(Object.keys(store.get(wikiRecallByMessageAtom))).toHaveLength(0);
  });

  it("honors U2 railSlots.knowledge routing and renders nothing when no wiki tools were called", () => {
    const store = createStore();
    store.set(recordWikiToolCompleteAtom, {
      profile: "default",
      sessionId: "s-1",
      messageId: "m-1",
      payload: {
        name: "wiki_search",
        result: JSON.stringify({
          hits: [
            { pageUid: "pg_alpha", pageTitle: "长期目标", blockUid: "b1" },
            { pageUid: "pg_beta", pageTitle: "工程规范", blockUid: "b2" },
          ],
        }),
      },
    });

    const assistantMsg: ChatMessage = {
      id: "m-1",
      role: "assistant",
      text: "好的，已参考你的长期规则。",
      createdAt: 1,
    };

    registerWorkbenchExtension({
      id: "ext-knowledge",
      railSlots: { knowledge: { label: "团队知识", path: "/knowledge" } },
    });
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-1"]}>
          <WikiRecallPill sessionId="s-1" message={assistantMsg} />
          <Routes>
            <Route path="*" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    const pill = screen.getByTestId("chat-wiki-recall-pill");
    expect(pill.textContent).toContain("用到了 2 条记忆");
    // P0-3: Navigation ALWAYS carries explicit profile=default (never omits "default")
    fireEvent.click(pill);
    expect(screen.getByTestId("loc").textContent).toBe("/wiki?focus=pg_alpha&profile=default");

    cleanup();
    const plainMsg: ChatMessage = { id: "m-plain", role: "assistant", text: "普通回复", createdAt: 2 };
    expect(extractWikiRecallsFromMessage(plainMsg)).toEqual([]);
    render(
      <Provider store={store}>
        <MemoryRouter>
          <WikiRecallPill sessionId="s-1" message={plainMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.queryByTestId("chat-wiki-recall-pill")).toBeNull();
  });

  it("OBS-P1-01: preserves WikiRecallPill after reloading legacy SQLite history where output lives in tool.summary", () => {
    const store = createStore();
    const uiMessages = legacySessionMessagesToHermesUIMessages([
      {
        id: 1,
        session_id: "s-reloaded",
        role: "user",
        content: "我上次定好的视觉原则是什么？",
        timestamp: 1798678800,
      },
      {
        id: 2,
        session_id: "s-reloaded",
        role: "assistant",
        content: "",
        timestamp: 1798678801,
        tool_calls: [
          {
            id: "call_hist_1",
            type: "function",
            function: { name: "wiki_search", arguments: '{"query":"视觉原则"}' },
          },
        ],
      },
      {
        id: 3,
        session_id: "s-reloaded",
        role: "tool",
        tool_call_id: "call_hist_1",
        tool_name: "wiki_search",
        content: JSON.stringify({
          hits: [
            { pageUid: "pg_hist_reload", pageTitle: "视觉准则", blockUid: "b_hist_1" },
            { pageUid: "pg_hist_2", pageTitle: "排版规范", blockUid: "b_hist_2" },
          ],
        }),
        timestamp: 1798678802,
      },
      {
        id: 4,
        session_id: "s-reloaded",
        role: "assistant",
        content: "你定下的原则是静默态单色高对比。",
        timestamp: 1798678803,
      },
    ]);

    const chatMessages = hermesUIMessagesToChatMessages(uiMessages);
    const assistantMsg = chatMessages.find((m) => m.role === "assistant");
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg?.tools?.[0]?.preview).toBeUndefined();
    expect(assistantMsg?.tools?.[0]?.summary).toContain("pg_hist_reload");

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-reloaded"]}>
          <WikiRecallPill sessionId="s-reloaded" profile="default" message={assistantMsg!} />
          <Routes>
            <Route path="*" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );

    const pill = screen.getByTestId("chat-wiki-recall-pill");
    expect(pill.textContent).toContain("用到了 2 条记忆");
    fireEvent.click(pill);
    expect(screen.getByTestId("loc").textContent).toBe("/knowledge?focus=pg_hist_reload&profile=default");
  });

  it("shows 记录了 N 条记忆 for write-only turns (including same-page read-back) in both live WS and reloaded history", () => {
    const store = createStore();
    store.set(recordWikiToolCompleteAtom, {
      profile: "default",
      sessionId: "s-write",
      messageId: "m-write",
      payload: {
        name: "wiki_write",
        result: JSON.stringify({ pageUid: "pg_lin", pageTitle: "林舟", blockUid: "b_w1" }),
      },
      wireId: 1,
    });
    // Subsequent read-back verification of the same written page must NOT overwrite wiki_write
    store.set(recordWikiToolCompleteAtom, {
      profile: "default",
      sessionId: "s-write",
      messageId: "m-write",
      payload: {
        name: "wiki_read",
        result: JSON.stringify({ pageUid: "pg_lin", blocks: [{ uid: "b_w1", pageUid: "pg_lin" }] }),
      },
      wireId: 2,
    });
    store.set(recordWikiToolCompleteAtom, {
      profile: "default",
      sessionId: "s-write",
      messageId: "m-write",
      payload: {
        name: "wiki_write",
        result: JSON.stringify({
          createdPages: [{ uid: "pg_proj", title: "桌面端重构" }],
        }),
      },
      wireId: 3,
    });

    const writeHistoryMsg: ChatMessage = {
      id: "m-write",
      role: "assistant",
      text: "已为你记录。",
      createdAt: 10,
      tools: [
        {
          tool_id: "tw-err",
          name: "wiki_write",
          status: "error",
          error: "HTTP 400",
          startedAt: 1,
        },
        {
          tool_id: "tw-1",
          name: "wiki_write",
          status: "done",
          startedAt: 2,
          summary: JSON.stringify({ pageUid: "pg_lin", pageTitle: "林舟", blockUid: "b_w1" }),
        },
        {
          tool_id: "tr-1",
          name: "wiki_read",
          status: "done",
          startedAt: 3,
          summary: JSON.stringify({ pageUid: "pg_lin", blocks: [{ uid: "b_w1", pageUid: "pg_lin" }] }),
        },
        {
          tool_id: "tw-2",
          name: "wiki_write",
          status: "done",
          startedAt: 4,
          summary: JSON.stringify({ createdPages: [{ uid: "pg_proj", title: "桌面端重构" }] }),
        },
      ],
    };

    // Live WS + message tools merged
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={["/tasks/s-write"]}>
          <WikiRecallPill sessionId="s-write" profile="default" message={writeHistoryMsg} />
          <Routes>
            <Route path="*" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    const livePill = screen.getByTestId("chat-wiki-recall-pill");
    expect(livePill.textContent).toBe("记录了 2 条记忆");
    expect(livePill.getAttribute("title")).toBe("查看记忆星图：林舟、桌面端重构");

    // Reloaded history (empty store) must match 100%
    cleanup();
    const emptyStore = createStore();
    render(
      <Provider store={emptyStore}>
        <MemoryRouter initialEntries={["/tasks/s-write"]}>
          <WikiRecallPill sessionId="s-write" profile="default" message={writeHistoryMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByTestId("chat-wiki-recall-pill").textContent).toBe("记录了 2 条记忆");

    // Untitled write-only turn uses recorded tooltip fallback
    cleanup();
    const untitledWriteMsg: ChatMessage = {
      id: "m-write-untitled",
      role: "assistant",
      text: "已记录。",
      createdAt: 11,
      tools: [
        {
          tool_id: "tw-u",
          name: "wiki_write",
          status: "done",
          startedAt: 1,
          summary: JSON.stringify({ pageUid: "pg_untitled" }),
        },
      ],
    };
    render(
      <Provider store={emptyStore}>
        <MemoryRouter initialEntries={["/tasks/s-write"]}>
          <WikiRecallPill sessionId="s-write" profile="default" message={untitledWriteMsg} />
        </MemoryRouter>
      </Provider>,
    );
    const untitledPill = screen.getByTestId("chat-wiki-recall-pill");
    expect(untitledPill.textContent).toBe("记录了 1 条记忆");
    expect(untitledPill.getAttribute("title")).toBe("前往记忆星图查看本轮记录的记忆");
  });

  it("shows 用到了 N 条记忆 when wiki_search hits or wiki_read reads a page not written in the same turn", () => {
    const emptyStore = createStore();
    const writeAndReadOtherMsg: ChatMessage = {
      id: "m-mixed-read",
      role: "assistant",
      text: "结合既有记忆记录完毕。",
      createdAt: 20,
      tools: [
        {
          tool_id: "tw-1",
          name: "wiki_write",
          status: "done",
          startedAt: 1,
          summary: JSON.stringify({ pageUid: "pg_new", pageTitle: "新页" }),
        },
        {
          tool_id: "tr-existing",
          name: "wiki_read",
          status: "done",
          startedAt: 2,
          summary: JSON.stringify({ pageUid: "pg_existing", pageTitle: "既有页" }),
        },
      ],
    };
    render(
      <Provider store={emptyStore}>
        <MemoryRouter initialEntries={["/tasks/s-mix"]}>
          <WikiRecallPill sessionId="s-mix" profile="default" message={writeAndReadOtherMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByTestId("chat-wiki-recall-pill").textContent).toBe("用到了 2 条记忆");

    cleanup();
    const searchAndWriteSameMsg: ChatMessage = {
      id: "m-search-write",
      role: "assistant",
      text: "查过并更新了。",
      createdAt: 21,
      tools: [
        {
          tool_id: "ts-1",
          name: "wiki_search",
          status: "done",
          startedAt: 1,
          summary: JSON.stringify({ hits: [{ pageUid: "pg_same", pageTitle: "同页" }] }),
        },
        {
          tool_id: "tw-1",
          name: "wiki_write",
          status: "done",
          startedAt: 2,
          summary: JSON.stringify({ pageUid: "pg_same", pageTitle: "同页" }),
        },
      ],
    };
    render(
      <Provider store={emptyStore}>
        <MemoryRouter initialEntries={["/tasks/s-mix"]}>
          <WikiRecallPill sessionId="s-mix" profile="default" message={searchAndWriteSameMsg} />
        </MemoryRouter>
      </Provider>,
    );
    expect(screen.getByTestId("chat-wiki-recall-pill").textContent).toBe("用到了 1 条记忆");
  });
});
