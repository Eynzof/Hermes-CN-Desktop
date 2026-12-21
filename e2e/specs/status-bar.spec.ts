import { expect, test, type Page } from "@playwright/test";

// 状态栏：三项统计已去掉；内核、界面版本和软件更新合成右侧一组；
// 只有检测到更新（以及检查中、下载中等进行中的状态）才带升级图标。
// 软件更新状态来自桌面外壳，这里注入一个只有软件更新接口的 hermesDesktop。

const IDLE_STATE = {
  phase: "idle", currentVersion: "1.0.4", channel: "stable", customSource: false,
  development: false, checkedAt: Date.now(), targets: [], progress: null, downloadedBytes: 0,
  totalBytes: null, currentComponent: null, error: null, warnings: [], activities: [],
  activityError: null, downloadSource: null, reloadRequired: false, completedAt: null,
};

async function installUpdateBridge(page: Page) {
  await page.addInitScript((initial) => {
    let state = initial;
    let listener: ((next: typeof initial) => void) | null = null;
    Object.assign(window as unknown as Record<string, unknown>, {
      __setUpdate: (next: Partial<typeof initial>) => { state = { ...state, ...next }; listener?.(state); },
      hermesDesktop: {
        softwareUpdateSnapshot: async () => state,
        onSoftwareUpdateState: (handler: (next: typeof initial) => void) => {
          listener = handler;
          return () => { listener = null; };
        },
      },
    });
  }, IDLE_STATE);
}

async function setUpdate(page: Page, next: Record<string, unknown>) {
  await page.evaluate((value) => (
    window as unknown as { __setUpdate: (v: Record<string, unknown>) => void }
  ).__setUpdate(value), next);
}

const footer = (page: Page) => page.getByRole("contentinfo", { name: "运行状态" });
const updateLink = (page: Page) => footer(page).getByRole("link", { name: /^软件更新：/ });

test.describe("状态栏", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await installUpdateBridge(page);
    await page.goto("/");
    await expect(footer(page)).toBeVisible();
  });

  test("去掉三项统计，版本挪到右侧和更新入口合成一组", async ({ page }) => {
    const bar = footer(page);
    await expect(bar).toContainText("默认模型");
    for (const removed of ["进行中", "近 20 个对话出错", "24 小时新对话"]) {
      await expect(bar).not.toContainText(removed);
    }
    const link = updateLink(page);
    await expect(link).toHaveAccessibleName("软件更新：v1.0.4");
    await expect(link).toContainText("内核");
    await expect(link).toContainText("界面");
    await expect(bar.getByText("内核", { exact: true })).toHaveCount(1);

    // 整组贴在状态栏右侧。
    const barBox = (await bar.boundingBox())!;
    const linkBox = (await link.boundingBox())!;
    expect(linkBox.x).toBeGreaterThan(barBox.x + barBox.width / 2);
    expect(barBox.x + barBox.width - (linkBox.x + linkBox.width)).toBeLessThan(24);
  });

  test("没有可用更新时不显示升级图标，有更新时才显示", async ({ page }) => {
    const link = updateLink(page);
    await expect(link).toHaveAccessibleName("软件更新：v1.0.4");
    await expect(link.locator("svg")).toHaveCount(0);

    await setUpdate(page, { phase: "available" });
    await expect(link).toHaveAccessibleName("软件更新：有可用更新");
    await expect(link.locator("svg")).toHaveCount(1);
    await expect(link).toContainText("有可用更新");

    await setUpdate(page, { phase: "downloading", progress: 40 });
    await expect(link).toHaveAccessibleName("软件更新：更新下载中 40%");
    await expect(link.locator("svg")).toHaveCount(1);

    await setUpdate(page, { phase: "completed", progress: null });
    await expect(link).toHaveAccessibleName("软件更新：v1.0.4");
    await expect(link.locator("svg")).toHaveCount(0);

    await link.click();
    await expect(page).toHaveURL(/\/updates$/);
  });

  test("最窄窗口下浅色、深色主题都不溢出", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 680 });
    await setUpdate(page, { phase: "available" });
    const link = updateLink(page);
    await expect(link).toHaveAccessibleName("软件更新：有可用更新");
    for (const theme of ["light-modern", "dark-modern"]) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await expect(link).toBeInViewport({ ratio: 1 });
      await expect(link.getByText("有可用更新")).toBeVisible();
      const overflow = await footer(page).evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
