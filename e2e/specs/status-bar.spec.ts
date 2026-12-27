import { expect, test, type Page } from "@playwright/test";

// 全窗通顶三列桌面壳：旧版底部状态栏与 52px 顶栏已彻底移除；
// 左侧列顶部页眉右端展示统一版本号 Tag（常态中性灰，点击直达 /updates），
// 有更新（available / downloading / ready 等）时同一版本号 Tag 原地切换为蓝态并前置升级图标。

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
const versionTag = (page: Page) => page.getByTestId("shell-version-pill");
const versionIcon = (page: Page) => page.getByTestId("shell-version-icon");

test.describe("通顶全屏三列壳与顶部统一版本号更新 Tag", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test.beforeEach(async ({ page }) => {
    await installUpdateBridge(page);
    await page.goto("/");
    await expect(brandHeader(page)).toBeVisible();
  });

  test("彻底移除底部状态栏，左侧页眉仅展示统一界面版本号 Tag（不含冗余内核号）", async ({ page }) => {
    await expect(page.getByRole("contentinfo", { name: "运行状态" })).toHaveCount(0);

    const tag = versionTag(page);
    await expect(tag).toBeVisible();
    await expect(tag).toHaveText("v1.0.4");
    await expect(tag).toHaveAttribute("data-tone", "neutral");
    await expect(versionIcon(page)).toHaveCount(0);
    await expect(brandHeader(page)).not.toContainText("内核");
  });

  test("常态显示中性版本号，有更新、下载中与就绪态原地切换蓝态并点击直达 /updates", async ({ page }) => {
    await expect(versionTag(page)).toHaveAccessibleName("软件更新：v1.0.4");
    await expect(versionIcon(page)).toHaveCount(0);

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
    await expect(versionTag(page)).toHaveAttribute("data-tone", "available");
    await expect(versionTag(page)).toHaveText("v1.0.8");
    await expect(versionIcon(page)).toBeVisible();

    await setUpdate(page, { phase: "downloading", progress: 40 });
    await expect(versionTag(page)).toHaveAttribute("data-tone", "downloading");
    await expect(versionTag(page)).toHaveText("40%");

    await setUpdate(page, { phase: "ready", progress: null });
    await expect(versionTag(page)).toHaveAttribute("data-tone", "ready");
    await expect(versionTag(page)).toHaveText("v1.0.8");
    await expect(versionIcon(page)).toBeVisible();

    await setUpdate(page, { phase: "completed", progress: null });
    await expect(versionTag(page)).toHaveAttribute("data-tone", "neutral");
    await expect(versionTag(page)).toHaveText("v1.0.4");
    await expect(versionIcon(page)).toHaveCount(0);

    await versionTag(page).click();
    await expect(page).toHaveURL(/\/updates$/);
  });

  test("最窄窗口下浅色、深色主题顶部页眉与更新 Tag 均不溢出且零位移", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 680 });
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
    await expect(versionTag(page)).toHaveAttribute("data-tone", "available");
    for (const theme of ["light-modern", "dark-modern"]) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await expect(versionTag(page)).toBeInViewport({ ratio: 1 });
      const overflow = await brandHeader(page).evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});
