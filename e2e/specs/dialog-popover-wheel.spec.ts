import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";

// H368 regression: opening ModelCombobox inside the modal "添加自定义服务商"
// Dialog renders a body-portaled Popover outside Dialog.Content. Radix's
// react-remove-scroll listener on `document` used to preventDefault() every
// wheel/touchmove event inside that portal, locking the 200+ item list.

const MODEL_IDS = Array.from(
  { length: 250 },
  (_, index) => `vendor/model-${String(index).padStart(3, "0")}`,
);
const SHOTS_DIR = process.env.DIALOG_POPOVER_SHOTS;

async function startMockModelsServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url?.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: MODEL_IDS.map((id) => ({ id, object: "model" })),
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

async function getBackgroundScrollPositions(page: Page) {
  return page.evaluate(() => {
    const scrollers = Array.from(document.querySelectorAll<HTMLElement>("*"))
      .filter((el) => {
        if (el.closest("[role='dialog']") || el.closest("[role='listbox']")) return false;
        const style = getComputedStyle(el);
        return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
      })
      .map((el, idx) => ({ idx, scrollTop: el.scrollTop }));
    return { windowY: window.scrollY, scrollers };
  });
}

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });

test("ModelCombobox scrolls inside 添加自定义服务商 modal Dialog with pinned footer", async ({ page }) => {
  const mock = await startMockModelsServer();
  try {
    await page.goto("/models");

    const addCustomBtn = page.getByRole("button", { name: /自定义/ }).first();
    await expect(addCustomBtn).toBeVisible();
    await addCustomBtn.click();

    const dialog = page.getByRole("dialog", { name: "添加自定义服务商" });
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.body.hasAttribute("data-scroll-locked"))).toBe(true);

    const baseUrlInput = dialog.getByRole("textbox", { name: "Base URL" });
    await baseUrlInput.fill(mock.url);
    const refreshBtn = dialog.getByRole("button", { name: /刷新模型列表|重试/ });
    await refreshBtn.click();
    await expect(dialog.getByRole("button", { name: "已加载 250 个" })).toBeVisible();

    const bgBefore = await getBackgroundScrollPositions(page);

    const combobox = dialog.getByRole("combobox", { name: "默认模型" });
    await combobox.click();
    await expect(combobox).toHaveAttribute("aria-expanded", "true");

    const listId = await combobox.getAttribute("aria-controls");
    expect(listId).toBeTruthy();
    const list = page.locator(`[id="${listId}"]`);
    const footer = page.getByText("还有 50 个，继续输入可缩小范围");
    await expect(list).toBeVisible();
    await expect(footer).toBeVisible();

    // Verify footer is outside the scroll container and panel clips overflow.
    const layoutMetrics = await page.evaluate((id) => {
      const listEl = document.getElementById(id)!;
      const panelEl = listEl.parentElement!;
      const listStyle = getComputedStyle(listEl);
      const panelStyle = getComputedStyle(panelEl);
      return {
        listOverflowY: listStyle.overflowY,
        listOverscrollY: listStyle.overscrollBehaviorY,
        listScrollHeight: listEl.scrollHeight,
        listClientHeight: listEl.clientHeight,
        panelOverflowY: panelStyle.overflowY,
        panelDisplay: panelStyle.display,
        panelRect: panelEl.getBoundingClientRect().toJSON(),
      };
    }, listId!);
    expect(layoutMetrics.panelDisplay).toBe("flex");
    expect(layoutMetrics.panelOverflowY).toBe("hidden");
    expect(layoutMetrics.listOverflowY).toBe("auto");
    expect(layoutMetrics.listOverscrollY).toBe("contain");
    expect(layoutMetrics.listScrollHeight).toBeGreaterThan(layoutMetrics.listClientHeight);

    const footerBefore = await footer.boundingBox();
    const listBox = await list.boundingBox();
    expect(footerBefore).not.toBeNull();
    expect(listBox).not.toBeNull();

    // Hover inside the dropdown list and dispatch a real Chromium mouse wheel event.
    await page.mouse.move(listBox!.x + listBox!.width / 2, listBox!.y + listBox!.height / 2);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    const scrolledTop = await list.evaluate((el) => el.scrollTop);
    console.log(`H368_REAL_SCROLL_TOP=${scrolledTop}`);

    // Footer stays pinned at the bottom of the panel after scrolling.
    const footerAfter = await footer.boundingBox();
    expect(footerAfter).not.toBeNull();
    expect(Math.abs(footerAfter!.y - footerBefore!.y)).toBeLessThanOrEqual(1);
    expect(footerAfter!.y + footerAfter!.height).toBeLessThanOrEqual(layoutMetrics.panelRect.bottom + 1);

    if (SHOTS_DIR) {
      for (const theme of ["light-modern", "dark-modern"]) {
        await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
        await page.waitForTimeout(300);
        // Keep the mouse over the list so the floating scrollbar thumb is easy to verify.
        await page.mouse.move(listBox!.x + listBox!.width - 6, listBox!.y + listBox!.height / 2);
        await page.waitForTimeout(150);
        await page.screenshot({ path: `${SHOTS_DIR}/h368-dialog-popover-${theme}.png`, fullPage: false });
      }
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light-modern"));
    }

    // Even aggressive wheeling past the bottom must not scroll the background page.
    await page.mouse.move(listBox!.x + listBox!.width / 2, listBox!.y + listBox!.height / 2);
    await page.mouse.wheel(0, 20000);
    await page.waitForTimeout(150);
    const bgAfter = await getBackgroundScrollPositions(page);
    expect(bgAfter).toEqual(bgBefore);

    // Typing filter inside Command.Input still works cleanly.
    await combobox.fill("model-24");
    await expect(page.getByRole("option", { name: "vendor/model-240" })).toBeVisible();
    await expect(footer).toHaveCount(0);
  } finally {
    await mock.close();
  }
});
