import { test, expect, type Page } from "@playwright/test";

// The core chat closed loop, driven through the real UI:
//   new-chat page  ->  type  ->  send  ->  navigate to /tasks/:id
//   ->  streamed assistant reply  ->  continue the conversation in history.
// Backed by the real Core gateway + the deterministic fake model, so this
// asserts behavior, not LLM wording.

const composer = (page: Page) => page.getByRole("textbox", { name: "输入消息" });
const sendButton = (page: Page) => page.getByRole("button", { name: "发送消息" });

test("new chat → streamed reply → navigate to history → continue", async ({ page }) => {
  await page.goto("/");

  // 1. New-conversation page: the marker selects a deliberately long fake
  //    response that spans many Core token-coalescing windows.
  await expect(composer(page)).toBeVisible();
  await composer(page).fill("stream-order-marker");
  await sendButton(page).click();

  // 2. App creates a session and routes to the conversation-history page.
  await expect(page).toHaveURL(/\/tasks\/.+/, { timeout: 20_000 });

  // 3. The assistant's long streamed reply lands in the message log.
  const lastAssistant = () => page.getByRole("log").locator('[data-role="assistant"]').last();
  await expect(lastAssistant()).toContainText("STREAM-ORDER-BEGIN", { timeout: 25_000 });
  await expect(lastAssistant()).toContainText("STREAM-ORDER-END");

  // Let the canonical history refetch merge with the completed live row. The
  // regression rendered both rows because the corrupt live stream differed
  // from the persisted final text.
  const assistantRows = page
    .getByRole("log")
    .locator('[data-role="assistant"]:has(button[title="朗读回复"])');
  await page.waitForTimeout(750);
  await expect(assistantRows).toHaveCount(1);
  const firstReplyText = await assistantRows.first().innerText();
  expect(firstReplyText.match(/STREAM-ORDER-BEGIN/g)).toHaveLength(1);
  expect(firstReplyText.match(/STREAM-ORDER-END/g)).toHaveLength(1);

  // 4. Continue the conversation in the same session: a fresh reply that echoes
  //    turn 2 proves the history page keeps the loop alive.
  await composer(page).fill("bravo-marker");
  await sendButton(page).click();
  await expect(lastAssistant()).toContainText("bravo-marker", { timeout: 25_000 });
  await expect(assistantRows).toHaveCount(2);
});

test("long streamed reply anchors opening via CapAtTop without smooth scroll and jumps to bottom on demand", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  // Model the slower smooth-scroll progress seen in Tauri/WebKit. Routine
  // streaming follow must avoid this path entirely and anchor synchronously.
  await page.addInitScript(() => {
    const originalScrollTo = Element.prototype.scrollTo;
    Object.assign(window, { __smoothScrollCalls: 0 });
    Element.prototype.scrollTo = function scrollTo(
      optionsOrX?: ScrollToOptions | number,
      y?: number,
    ) {
      if (typeof optionsOrX === "object" && optionsOrX?.behavior === "smooth") {
        const runtime = window as Window & { __smoothScrollCalls?: number };
        runtime.__smoothScrollCalls = (runtime.__smoothScrollCalls ?? 0) + 1;
        const targetTop = optionsOrX.top ?? this.scrollTop;
        originalScrollTo.call(this, {
          top: this.scrollTop + (targetTop - this.scrollTop) * 0.25,
          left: optionsOrX.left,
          behavior: "auto",
        });
        window.setTimeout(() => {
          originalScrollTo.call(this, {
            top: targetTop,
            left: optionsOrX.left,
            behavior: "auto",
          });
        }, 250);
        return;
      }
      if (typeof optionsOrX === "number") {
        originalScrollTo.call(this, optionsOrX, y ?? 0);
        return;
      }
      originalScrollTo.call(this, optionsOrX ?? {});
    };
  });
  await page.goto("/");

  await composer(page).fill("scroll-follow-e2e");
  await sendButton(page).click();
  await expect(page).toHaveURL(/\/tasks\/.+/, { timeout: 20_000 });

  const timeline = page.getByRole("log");
  await expect(timeline).toBeVisible();
  await page.evaluate(() => {
    Object.assign(window, { __smoothScrollCalls: 0 });
  });

  const lastAssistant = page.getByRole("log").locator('[data-role="assistant"]').last();
  await expect(lastAssistant).toContainText("scroll-follow-token-299", { timeout: 25_000 });

  const result = await timeline.evaluate((element) => {
    const runtime = window as Window & { __smoothScrollCalls?: number };
    const assistant = Array.from(element.querySelectorAll('[data-role="assistant"]')).at(-1);
    const viewportRect = element.getBoundingClientRect();
    const assistantRect = assistant?.getBoundingClientRect();
    return {
      clientHeight: element.clientHeight,
      finalDistance: Math.max(
        0,
        element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
      assistantTopOffset: assistantRect ? assistantRect.top - viewportRect.top : null,
      smoothScrollCalls: runtime.__smoothScrollCalls ?? 0,
    };
  });

  // H250 CapAtTop: a multi-screen streamed reply holds its opening lines inside
  // the viewport instead of pulling them off-screen, using zero smooth-scroll calls.
  expect(result.smoothScrollCalls).toBe(0);
  expect(result.finalDistance).toBeGreaterThan(200);
  expect(result.assistantTopOffset).not.toBeNull();
  expect(result.assistantTopOffset!).toBeGreaterThanOrEqual(-8);
  expect(result.assistantTopOffset!).toBeLessThan(result.clientHeight * 0.65);

  // Clicking the jump-to-bottom button brings the user cleanly to the bottom.
  const jumpButton = page.getByRole("button", { name: "回到底部" });
  await expect(jumpButton).toBeVisible({ timeout: 5_000 });
  await jumpButton.click();
  await expect.poll(() => timeline.evaluate((element) => (
    Math.max(
      0,
      element.scrollHeight - element.scrollTop - element.clientHeight,
    )
  )), { timeout: 5_000 }).toBeLessThanOrEqual(8);
});
