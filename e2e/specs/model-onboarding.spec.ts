import { expect, test, type Page } from "@playwright/test";

async function mockUnconfiguredModel(page: Page) {
  await page.route("**/api/model/info", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        model: "",
        provider: "",
        effective_context_length: 0,
      },
    });
  });
}

test.describe("工作台首进上手清单与无模型内联引导（退役旧阻断弹窗）", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("未配模型时不弹阻断弹窗，发送消息给出单行内联引导条，并可永久收起与从顶栏 ? 恢复清单", async ({ page }) => {
    await mockUnconfiguredModel(page);
    await page.goto("/");

    // 旧版全屏阻断弹窗已彻底退役
    await expect(page.getByRole("dialog", { name: "开始使用 Hermes" })).toHaveCount(0);

    // 工作台 3 步快速上手清单可见
    const checklist = page.getByTestId("first-run-checklist");
    await expect(checklist).toBeVisible();
    await expect(checklist.getByText("3 步快速上手")).toBeVisible();

    // 未配模型直接发消息时，输入框上方给出克制的单行内联引导条
    const textbox = page.getByRole("textbox", { name: "输入消息" });
    await textbox.fill("你好 Hermes");
    await textbox.press("Enter");
    const banner = page.getByTestId("composer-no-model-hint");
    await expect(banner).toBeVisible();
    await expect(banner.getByText("还没有接通大模型，2 分钟即可配好")).toBeVisible();

    // 收起清单并刷新后依然保持收起
    await checklist.getByRole("button", { name: /我知道了，收起/ }).click();
    await expect(checklist).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("first-run-checklist")).toHaveCount(0);

    // 从顶栏 ? 帮助菜单恢复首页上手清单
    await page.getByTestId("topbar-help-trigger").click();
    await expect(page.getByTestId("topbar-help-menu")).toBeVisible();
    await page.getByRole("menuitem", { name: /恢复首页上手清单/ }).click();
    await expect(page.getByTestId("first-run-checklist")).toBeVisible();

    // 从顶栏 ? 帮助菜单重温 3 步新手指南
    await page.getByTestId("topbar-help-trigger").click();
    await page.getByRole("menuitem", { name: /重温 3 步新手指南/ }).click();
    await expect(page).toHaveURL(/\/guide\?replay=1$/);
    await expect(page.getByRole("heading", { name: "不止是聊天框，而是装在电脑里的全能 AI 搭档" })).toBeVisible();
  });
});
