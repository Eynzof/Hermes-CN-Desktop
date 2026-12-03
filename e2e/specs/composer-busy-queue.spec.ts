import { expect, test } from "@playwright/test";

test("a busy follow-up is queued with the configured shortcut and sent once after reload", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const followUp = "忙碌结束后继续";
  await composer.fill("v090-child-wait: 队列验收");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page.getByRole("button", { name: "中止响应" })).toBeVisible();
  await composer.fill(followUp);
  await composer.press("Control+Enter");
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
