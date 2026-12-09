import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { HERMES_HOME } from "../harness/config.mjs";

// Core 向 Desktop 要答案的三条路：审批、sudo 密码、技能缺的密钥。
// 旧内核（cn.27）走 *.request 事件 + *.respond RPC；新内核（官方 v0.23 起）走
// 服务端 JSON-RPC 请求，Desktop 先声明 client.capabilities {server_requests: true}，
// 再用 response 帧作答。同一份用例对两种内核都要通过。

async function send(page: Page, text: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "输入消息" }).fill(text);
  await page.getByRole("button", { name: "发送消息" }).click();
}

const replies = (page: Page) => page.getByRole("log").locator('[data-role="assistant"]');

// cn.27 的危险命令检查比新内核慢（tirith 已在 harness 里关掉），留些余量。
const APPROVAL_TIMEOUT = 60_000;

test("审批卡片：允许后命令继续执行", async ({ page }) => {
  test.setTimeout(120_000);
  await send(page, "approval-e2e");
  const card = page.getByText("需要你确认").locator("..");
  await expect(card).toContainText("hermes-e2e-approval-probe", { timeout: APPROVAL_TIMEOUT });
  await card.getByRole("button", { name: "允许执行" }).click();
  await expect(replies(page).last()).toContainText("approval-e2e result:");
  await expect(page.getByText("需要你确认")).toHaveCount(0);
});

test("sudo 密码卡片：提交后命令继续执行", async ({ page }) => {
  test.setTimeout(120_000);
  await send(page, "sudo-e2e");
  const sudoCard = page.getByRole("form", { name: "需要 sudo 密码" });
  const reply = replies(page).last();
  const approval = page.getByText("需要你确认");
  // `sudo` 命令可能先过一次危险命令审批。
  await expect(approval.or(sudoCard).or(reply.filter({ hasText: "sudo-e2e result:" })).first()).toBeVisible({ timeout: APPROVAL_TIMEOUT });
  if (await approval.isVisible()) {
    await approval.locator("..").getByRole("button", { name: "允许执行" }).click();
  }
  await expect(sudoCard.or(reply.filter({ hasText: "sudo-e2e result:" })).first()).toBeVisible({ timeout: APPROVAL_TIMEOUT });
  if (!(await sudoCard.isVisible())) {
    // 免密 sudo 的机器（CI 的 runner）不会要密码，这条路径无从触发。
    test.info().annotations.push({ type: "skip-reason", description: "sudo -n true 免密成功，没有弹出密码卡片" });
    return;
  }
  await sudoCard.getByLabel("sudo 密码").fill("e2e-not-a-real-password");
  await sudoCard.getByRole("button", { name: "提交" }).click();
  await expect(reply).toContainText("sudo-e2e result:");
  await expect(sudoCard).toHaveCount(0);
});

test("密钥卡片：提交后写入档案 .env，技能继续加载", async ({ page }) => {
  await send(page, "secret-e2e");
  const card = page.getByRole("form", { name: "需要填写 E2E_SMOKE_TOKEN" });
  await expect(card).toContainText("E2E 冒烟用的令牌");
  await card.getByLabel("密钥").fill("e2e-secret-value-7731");
  await card.getByRole("button", { name: "提交" }).click();
  await expect(replies(page).last()).toContainText("secret-e2e result:");
  await expect(card).toHaveCount(0);
  const env = readFileSync(resolve(HERMES_HOME, ".env"), "utf8");
  expect(env).toMatch(/^E2E_SMOKE_TOKEN=.*e2e-secret-value-7731/m);
});

test("提问卡片在 WebSocket 断线重连后还能答完", async ({ page }) => {
  // 记下页面建的每条 WebSocket，好在卡片待答时主动断开。
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    const sockets: WebSocket[] = [];
    (window as unknown as { __e2eSockets: WebSocket[] }).__e2eSockets = sockets;
    window.WebSocket = class extends Native {
      constructor(...args: ConstructorParameters<typeof WebSocket>) {
        super(...args);
        sockets.push(this);
      }
    } as typeof WebSocket;
  });
  await send(page, "clarify-batch-e2e");
  const card = page.getByRole("form", { name: "补充信息" });
  await expect(card).toContainText("选择平台");

  const gatewaySockets = () => page.evaluate(() =>
    (window as unknown as { __e2eSockets: WebSocket[] }).__e2eSockets
      .filter((socket) => socket.url.includes("/api/ws"))
      .map((socket) => socket.readyState));
  const before = (await gatewaySockets()).length;
  await page.evaluate(() => {
    const sockets = (window as unknown as { __e2eSockets: WebSocket[] }).__e2eSockets;
    sockets.filter((socket) => socket.url.includes("/api/ws") && socket.readyState === WebSocket.OPEN)
      .forEach((socket) => socket.close());
  });
  // 自动重连：出现一条新的、已打开的网关连接。
  await expect.poll(async () => {
    const states = await gatewaySockets();
    return states.length > before && states.at(-1) === WebSocket.OPEN;
  }, { timeout: 30_000 }).toBe(true);

  await expect(card).toContainText("选择平台");
  await card.getByRole("checkbox", { name: /Mac/ }).check();
  await card.getByRole("button", { name: "提交回答" }).click();
  await expect(card).toContainText("填写验收标记");
  await card.getByRole("textbox").fill("重连后 R7");
  await card.getByRole("button", { name: "提交回答" }).click();
  const reply = replies(page).last();
  await expect(reply).toContainText("Clarify result:");
  await expect(reply).toContainText("重连后 R7");
  await expect(card).toHaveCount(0);
});
