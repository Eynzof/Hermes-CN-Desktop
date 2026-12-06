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
  // 刷新后回合仍在进行：要接着显示「停止回复」，结束时才会自动发出排队消息。
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  const log = page.getByRole("log");
  // 排队消息作为新一轮发送时会带上工作区前缀（[Hermes UI Workspace] …），
  // fake model 原样回显，所以只核对回显里有这条消息。
  await expect(log).toContainText(new RegExp(`PONG: 收到「[\\s\\S]*${followUp}」`), { timeout: 40_000 });
  await expect(log.getByText(followUp, { exact: true })).toHaveCount(1);
  await expect(queue).toHaveCount(0);
});
