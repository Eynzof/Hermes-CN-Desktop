import { expect, test } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN, FAKE_MODEL_BASE, MODEL_ID } from "../harness/config.mjs";

// 生图服务设置的闭环：从旧深链 `/models#image-gen` 跳转到独立路由 `/image-gen`，
// 选择「中转站 / OpenAI」通道并把一个自定义渠道设为生图服务，然后在对话里让 Agent
// 调 image_generate。真 Core 的 OpenAI 生图后端必须复用该渠道的地址和 key，把中转站
// 自己的模型名原样发到 /v1/images/generations（Core P-085）。
// 模型名必须不在 Core 的生图目录里：v0.23 把 gpt-image-2.5-flare 收进了目录，
// 目录模型会带上 quality 档位，就测不到“自定义模型名不带 quality”这一点了。
// 假模型同时扮演中转站：它记录收到的生图请求，供本用例断言。

const RELAY_KEY = "relay-e2e-key";
const FAKE_ORIGIN = FAKE_MODEL_BASE.replace(/\/v1$/, "");

async function putConfig(config: Record<string, unknown>) {
  const response = await fetch(`${DASHBOARD_ORIGIN}/api/config`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Hermes-Session-Token": DASHBOARD_TOKEN },
    body: JSON.stringify({ config }),
  });
  expect(response.ok).toBe(true);
}

test.beforeEach(async () => {
  await putConfig({
    providers: {
      "e2e-relay": { name: "E2E Relay", base_url: FAKE_MODEL_BASE, api_key: RELAY_KEY, api_mode: "chat_completions" },
    },
    image_gen: { provider: "" },
  });
  await fetch(`${FAKE_ORIGIN}/e2e/image-requests`, { method: "DELETE" });
});

test.afterEach(async () => {
  // `providers` is replaced wholesale by the backend; `image_gen` is deep-merged.
  await putConfig({ providers: {}, image_gen: { provider: "", openai: { provider: "", model: "" } } });
});

test("a relay chosen in 图片生成 serves the agent's image_generate", async ({ page }) => {
  // Legacy /models#image-gen deep-link redirects to the dedicated /image-gen route.
  await page.goto("/models#image-gen");
  await expect(page).toHaveURL(/\/image-gen$/);
  await expect(page.getByRole("heading", { level: 1, name: "图片生成" })).toBeVisible();
  await expect(page.getByRole("link", { name: "图片生成", exact: true })).toHaveAttribute("data-active", "true");

  // Default image_gen.provider === "" starts in "off"; open the custom/OpenAI channel card.
  const customChannel = page.getByRole("button", { name: /中转站 \/ OpenAI/ });
  await customChannel.click();
  await expect(customChannel).toHaveAttribute("data-active", "true");

  await page.getByLabel("生图服务").selectOption("custom:e2e-relay");
  const modelInput = page.getByRole("combobox", { name: "生图模型" });
  await modelInput.fill("e2e-relay-image-v1");
  await modelInput.press("Enter");
  await page.getByRole("button", { name: "保存生图服务" }).click();
  await expect(page.getByText("✓ 已保存，新对话中生效")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存生图服务" })).toBeDisabled();

  // The saved choice survives a reload (read back from the real config.yaml).
  await page.reload();
  await expect(page).toHaveURL(/\/image-gen$/);
  await expect(page.getByRole("heading", { level: 1, name: "图片生成" })).toBeVisible();
  await expect(page.getByRole("link", { name: "图片生成", exact: true })).toHaveAttribute("data-active", "true");
  await expect(page.getByRole("button", { name: /中转站 \/ OpenAI/ })).toHaveAttribute("data-active", "true");
  await expect(page.getByLabel("生图服务")).toHaveValue("custom:e2e-relay");
  await expect(page.getByRole("combobox", { name: "生图模型" })).toHaveValue("e2e-relay-image-v1");

  await page.goto("/");
  await expect(page.locator('button[data-role="model-picker"]')).toContainText(MODEL_ID);
  await page.getByRole("textbox", { name: "输入消息" }).fill("image-gen-e2e: 一只红色的猫");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page).toHaveURL(/\/tasks\/.+/, { timeout: 20_000 });

  const lastAssistant = page.getByRole("log").locator('[data-role="assistant"]').last();
  await expect(lastAssistant).toContainText("IMAGE-GEN-E2E-DONE", { timeout: 45_000 });
  await expect(lastAssistant).toContainText(/"success": ?true/);

  const requests = await (await fetch(`${FAKE_ORIGIN}/e2e/image-requests`)).json();
  expect(requests).toEqual([
    {
      model: "e2e-relay-image-v1",
      prompt: "一只红色的猫",
      has_quality: false,
      authorization: `Bearer ${RELAY_KEY}`,
    },
  ]);
});
