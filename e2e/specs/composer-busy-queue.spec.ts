import { expect, test } from "@playwright/test";

test("a busy follow-up is queued with the configured shortcut and sent once after reload", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const followUp = "忙碌结束后继续";
  await composer.fill("v090-child-wait: 队列验收");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await composer.fill(followUp);
  // #699：回复进行中 Enter 立即送达（steer），Alt/Option+Enter 才是排队。
  await composer.press("Alt+Enter");
  const queue = page.getByRole("button", { name: "已排队 1 条" });
  await expect(queue).toBeVisible();
  await expect(composer).toHaveValue("");
  await page.reload();
  await expect(queue).toBeVisible();
  const log = page.getByRole("log");
  await expect(log).toContainText(`PONG: 收到「${followUp}」`, { timeout: 40_000 });
  await expect(log.getByText(followUp, { exact: true })).toHaveCount(1);
  await expect(queue).toHaveCount(0);
});
