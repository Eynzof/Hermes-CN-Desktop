import { expect, test } from "@playwright/test";

test.describe("新版 3 步新手引导", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("Step 1 零黑话展示四大价值支柱，并支持原地抽屉连接外部内核", async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window as unknown as Record<string, unknown>, {
        hermesDesktop: {
          getConnectionConfig: async () => ({
            mode: "managed",
            localUrl: "http://127.0.0.1:9119",
            remoteUrl: "",
            remoteTokenSet: false,
            remoteAuthMode: "token",
            remoteSessionSet: false,
            envOverride: false,
            effectiveMode: "managed",
          }),
        },
      });
    });

    await page.goto("/guide?replay=1");

    await expect(page.getByRole("img", { name: "Hermes Agent 品牌 Logo" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "不止是聊天框，而是装在电脑里的全能 AI 搭档" })).toBeVisible();
    await expect(page.getByText("真能动手干活")).toBeVisible();
    await expect(page.getByText("越用越懂你")).toBeVisible();
    await expect(page.getByText("多角色协作")).toBeVisible();
    await expect(page.getByText("手机随时遥控电脑")).toBeVisible();
    await expect(page.getByText("核心亮点")).toBeVisible();
    await expect(page.getByText("工作区安全可控")).toHaveCount(0);
    await expect(page.getByTestId("onboarding-telemetry-notice")).toBeVisible();
    const telemetryToggle = page.getByTestId("onboarding-telemetry-toggle");
    await expect(telemetryToggle).toBeChecked();
    await telemetryToggle.click();
    await expect(telemetryToggle).not.toBeChecked();
    await telemetryToggle.click();
    await expect(telemetryToggle).toBeChecked();

    for (const jargon of ["停止内核", "重装内核", "卸载内核", "Daemon", "SQLite"]) {
      await expect(page.getByText(jargon, { exact: false })).toHaveCount(0);
    }

    await expect(page.getByRole("heading", { name: "连接外部内核" })).toHaveCount(0);
    await page.getByRole("button", { name: /连接外部内核/ }).click();
    await expect(page.getByRole("heading", { name: "连接外部内核" })).toBeVisible();
    await expect(page.getByRole("radio", { name: /本机其他 Hermes/ })).toBeVisible();
    await expect(page.getByRole("radio", { name: /远程服务器上的 Hermes/ })).toBeVisible();
  });

  test("完整走完 3 步引导并无白屏进入工作台，持久化 guideState=completed", async ({ page }) => {
    await page.addInitScript(() => {
      const calls: Array<{ name: string; payload?: unknown }> = [];
      Object.assign(window as unknown as Record<string, unknown>, {
        __guideCalls: calls,
        hermesDesktop: {
          setGuideState: async (payload: unknown) => {
            calls.push({ name: "setGuideState", payload });
            return {
              ok: true,
              guideState: payload,
              desiredState: "running",
              lifecycleState: "running",
              installed: true,
              running: true,
              backendReady: true,
            };
          },
        },
      });
    });

    await page.goto("/guide");
    await expect(page.getByTestId("onboarding-telemetry-notice")).toBeVisible();
    await expect(page.getByTestId("onboarding-telemetry-toggle")).toBeChecked();
    await page.getByRole("button", { name: /开始 2 分钟上手设置/ }).click();

    await expect(page.getByRole("heading", { name: "给 Hermes 接通一个 AI 大脑" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /国内主流直连/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /订阅账号登录/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /已有 Key \/ 中转/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /本机私有模型/ })).toBeVisible();

    await page.getByRole("button", { name: /保存并下一步/ }).click();
    await expect(page.getByRole("heading", { name: "5 个最顺手的动作，30 秒上手" })).toBeVisible();
    await expect(page.getByText("出门在外，用微信 / 飞书给电脑派活")).toBeVisible();
    await expect(page.getByText("完全隔离")).toHaveCount(0);
    await expect(page.getByText("已授权")).toHaveCount(0);

    await page.getByRole("button", { name: /进入工作台，开始第一件事/ }).click();
    // #944 默认创建幕僚长（chief-of-staff）并落到其常驻对话。
    await expect(page).toHaveURL(/\/tasks\/[^/?#]+\?profile=chief-of-staff$/, { timeout: 20_000 });
    await expect(page.getByRole("textbox", { name: "输入消息" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (
      window as unknown as { __guideCalls: Array<{ name: string; payload?: unknown }> }
    ).__guideCalls)).toEqual([
      { name: "setGuideState", payload: "completed" },
    ]);
  });

  test("跳过引导写 deferred 且不再弹窗阻断", async ({ page }) => {
    await page.addInitScript(() => {
      const calls: Array<{ name: string; payload?: unknown }> = [];
      Object.assign(window as unknown as Record<string, unknown>, {
        __guideCalls: calls,
        hermesDesktop: {
          setGuideState: async (payload: unknown) => {
            calls.push({ name: "setGuideState", payload });
            return {
              ok: true,
              guideState: payload,
              desiredState: "running",
              lifecycleState: "running",
              installed: true,
              running: true,
              backendReady: true,
            };
          },
        },
      });
    });

    await page.goto("/guide");
    await page.getByRole("button", { name: /跳过，先逛逛/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("dialog", { name: "开始使用 Hermes" })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (
      window as unknown as { __guideCalls: Array<{ name: string; payload?: unknown }> }
    ).__guideCalls)).toEqual([
      { name: "setGuideState", payload: "deferred" },
    ]);
  });
});
