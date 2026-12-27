import { expect, test, type Page } from "@playwright/test";

// 回归验证：鼠标划过左侧会话列表触发 hover 预取（GET /api/sessions/:id/messages）后，
// 预取数据只用于加速点击打开详情页，绝不允许改写或跳变任何会话行的第二行摘要文案。

interface MockSessionFixture {
  id: string;
  title: string;
  preview: string;
  messageCount: number;
  expectedSummary: string;
  prefetchedReply: string;
}

const NOW_SEC = Math.floor(Date.now() / 1000);

const SESSIONS: readonly MockSessionFixture[] = [
  {
    id: "hover-stable-1",
    title: "爱为何物? 9d558e",
    preview: "爱为何物?",
    messageCount: 2,
    expectedSummary: "爱为何物?",
    prefetchedReply: "看你想听哪个版本：生理学版是苯基乙胺与多巴胺。",
  },
  {
    id: "hover-stable-2",
    title: "检索最近一次发布检查记录",
    preview: "检索最近一次发布检查记录",
    messageCount: 19,
    expectedSummary: "共 19 条消息",
    prefetchedReply: "已检索完成，最近一条记录看起来是误触输入。",
  },
  {
    id: "hover-stable-3",
    title: "发布前架构评审",
    preview: "已完成双竖栏与摘要核对",
    messageCount: 6,
    expectedSummary: "已完成双竖栏与摘要核对",
    prefetchedReply: "这是预取回来的最后一条助手回复，点击打开详情时再展示。",
  },
  {
    id: "hover-stable-4",
    title: "你好 你是什么模型?",
    preview: "你好 你是什么模型?",
    messageCount: 6,
    expectedSummary: "共 6 条消息",
    prefetchedReply: "我是 Hermes Agent 助手，运行在本地工作台。",
  },
];

async function installSidebarSessionRoutes(page: Page) {
  const prefetchedIds: string[] = [];

  await page.route("**/api/profiles", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      json: {
        profiles: [
          {
            name: "default",
            path: "/tmp/hermes-default",
            is_default: true,
            model: "gemini-4-neon",
            provider: "google",
            has_env: true,
            skill_count: 0,
          },
        ],
      },
    });
  });

  await page.route("**/api/sessions**", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());

    if (url.pathname === "/api/sessions") {
      await route.fulfill({
        contentType: "application/json",
        json: {
          sessions: SESSIONS.map((item, idx) => ({
            id: item.id,
            title: item.title,
            preview: item.preview,
            model: "gemini-4-neon",
            started_at: NOW_SEC - 3600 - idx * 600,
            ended_at: NOW_SEC - 3500 - idx * 600,
            last_active: NOW_SEC - 3500 - idx * 600,
            message_count: item.messageCount,
            input_tokens: 120,
            output_tokens: 240,
            estimated_cost_usd: null,
            profile: "default",
          })),
          total: SESSIONS.length,
          limit: 50,
          offset: 0,
        },
      });
      return;
    }

    const messagesMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (messagesMatch) {
      const id = decodeURIComponent(messagesMatch[1]);
      const fixture = SESSIONS.find((item) => item.id === id);
      if (fixture) {
        prefetchedIds.push(id);
        await route.fulfill({
          contentType: "application/json",
          json: {
            session_id: id,
            messages: [
              {
                id: 1,
                session_id: id,
                role: "user",
                content: fixture.preview,
                timestamp: NOW_SEC - 3550,
              },
              {
                id: 2,
                session_id: id,
                role: "assistant",
                content: fixture.prefetchedReply,
                timestamp: NOW_SEC - 3500,
              },
            ],
          },
        });
        return;
      }
    }

    const detailMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (detailMatch) {
      const id = decodeURIComponent(detailMatch[1]);
      const fixture = SESSIONS.find((item) => item.id === id);
      if (fixture) {
        await route.fulfill({
          contentType: "application/json",
          json: {
            id: fixture.id,
            title: fixture.title,
            preview: fixture.preview,
            model: "gemini-4-neon",
            started_at: NOW_SEC - 3600,
            ended_at: NOW_SEC - 3500,
            last_active: NOW_SEC - 3500,
            message_count: fixture.messageCount,
            input_tokens: 120,
            output_tokens: 240,
            estimated_cost_usd: null,
            profile: "default",
          },
        });
        return;
      }
    }

    await route.continue();
  });

  return { prefetchedIds };
}

test.describe("侧栏会话列表 hover 预取不引起第二行摘要跳变", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("鼠标依次划过多个会话行并触发 prefetchSessionMessages 返回数据后，所有第二行摘要 0 次跳变", async ({ page }) => {
    const { prefetchedIds } = await installSidebarSessionRoutes(page);

    await page.goto("/");
    const pane = page.getByTestId("workbench-chats-pane");
    await expect(pane).toBeVisible();

    for (const item of SESSIONS) {
      const row = pane.locator(`[data-session-id="${item.id}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator('[data-row-summary="true"]')).toHaveText(item.expectedSummary);
    }

    // Observe every text mutation on all second-line summary spans to catch even transient jumps.
    await page.evaluate((sessionIds) => {
      const mutations: Array<{ id: string; text: string }> = [];
      const observers: MutationObserver[] = [];
      for (const id of sessionIds) {
        const el = document.querySelector(`[data-session-id="${id}"] [data-row-summary="true"]`);
        if (!el) continue;
        const obs = new MutationObserver(() => {
          mutations.push({ id, text: el.textContent ?? "" });
        });
        obs.observe(el, { characterData: true, childList: true, subtree: true });
        observers.push(obs);
      }
      Object.assign(window, {
        __sidebarSummaryMutations: mutations,
        __sidebarSummaryObservers: observers,
      });
    }, SESSIONS.map((item) => item.id));

    const readAllSummaries = async () => {
      const result: Record<string, string> = {};
      for (const item of SESSIONS) {
        result[item.id] = (
          await pane.locator(`[data-session-id="${item.id}"] [data-row-summary="true"]`).innerText()
        ).trim();
      }
      return result;
    };

    const beforeSummaries = await readAllSummaries();

    // Sweep mouse across every session row and wait for each hover prefetch request to resolve.
    for (const item of SESSIONS) {
      const row = pane.locator(`[data-session-id="${item.id}"]`);
      const responsePromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/sessions/${item.id}/messages`) &&
          res.request().method() === "GET" &&
          res.status() === 200,
      );
      await row.hover();
      await responsePromise;
    }

    // Allow any asynchronous React Query cache subscribers / re-renders to settle.
    await page.waitForTimeout(300);

    // Every hovered session must have triggered prefetchSessionMessages.
    for (const item of SESSIONS) {
      expect(prefetchedIds).toContain(item.id);
    }

    // Every second-line summary must stay 100% identical with 0 mutations.
    const afterHoverSummaries = await readAllSummaries();
    expect(afterHoverSummaries).toEqual(beforeSummaries);

    const mutationsAfterHover = await page.evaluate(
      () => (window as unknown as { __sidebarSummaryMutations?: unknown[] }).__sidebarSummaryMutations ?? [],
    );
    expect(mutationsAfterHover).toEqual([]);

    // Clicking a prefetched row triggers a sidebar re-render (active route change) and
    // opens the prefetched messages — all sidebar row 2 summaries must still stay stable.
    const target = SESSIONS[2]!;
    await pane.locator(`[data-session-id="${target.id}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/tasks/${target.id}$`));
    await expect(page.getByRole("log")).toContainText(target.prefetchedReply);

    await page.waitForTimeout(200);
    const afterClickSummaries = await readAllSummaries();
    expect(afterClickSummaries).toEqual(beforeSummaries);

    const mutationsAfterClick = await page.evaluate(
      () => (window as unknown as { __sidebarSummaryMutations?: unknown[] }).__sidebarSummaryMutations ?? [],
    );
    expect(mutationsAfterClick).toEqual([]);
  });
});
