import { expect, test, type Page } from "@playwright/test";

// 全窗通顶三列桌面壳：旧版底部状态栏与 52px 顶栏已彻底移除；
// 左侧列顶部页眉仅展示界面版本号胶囊（点击直达 /updates），
// 仅在检测到更新（检查中 / 有可用更新 / 下载中 / 待重启升级等）时在其右侧动态浮现升级微件。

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

const brandHeader = (page: Page) => page.getByTestId("shell-brand-header");
const versionPill = (page: Page) => page.getByTestId("shell-version-pill");
const updateWidget = (page: Page) => page.getByTestId("shell-update-widget");

test.describe("通顶全屏三列壳与顶部版本号升级微件", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await installUpdateBridge(page);
    await page.goto("/");
    await expect(brandHeader(page)).toBeVisible();
  });

  test("彻底移除底部状态栏，左侧页眉仅展示界面版本号胶囊（不含冗余内核号）", async ({ page }) => {
    await expect(page.getByRole("contentinfo", { name: "运行状态" })).toHaveCount(0);

    const pill = versionPill(page);
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText("v1.0.4");
    await expect(brandHeader(page)).not.toContainText("内核");
    await expect(updateWidget(page)).toHaveCount(0);
  });

  test("没有可用更新时不显示升级微件，有更新或下载中时动态浮现并点击直达 /updates", async ({ page }) => {
    await expect(versionPill(page)).toHaveAccessibleName("软件更新：v1.0.4");
    await expect(updateWidget(page)).toHaveCount(0);

    await setUpdate(page, {
      phase: "available",
      targets: [
        {
          kind: "app",
          version: "1.0.8",
          currentVersion: "1.0.4",
          notes: null,
          publishedAt: null,
          size: null,
        },
      ],
    });
    await expect(updateWidget(page)).toBeVisible();
    await expect(updateWidget(page)).toContainText("↑ v1.0.8");

    await setUpdate(page, { phase: "downloading", progress: 40 });
    await expect(updateWidget(page)).toContainText("↓ 40%");

    await setUpdate(page, { phase: "ready", progress: null });
    await expect(updateWidget(page)).toContainText("重启升级");

    await setUpdate(page, { phase: "completed", progress: null });
    await expect(updateWidget(page)).toHaveCount(0);

    await versionPill(page).click();
    await expect(page).toHaveURL(/\/updates$/);
  });

  test("最窄窗口下浅色、深色主题顶部页眉与升级微件均不溢出", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 680 });
    await setUpdate(page, { phase: "available" });
    await expect(updateWidget(page)).toBeVisible();
    for (const theme of ["light-modern", "dark-modern"]) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await expect(versionPill(page)).toBeInViewport({ ratio: 1 });
      await expect(updateWidget(page)).toBeInViewport({ ratio: 1 });
      const overflow = await brandHeader(page).evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
