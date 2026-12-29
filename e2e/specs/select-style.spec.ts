import { expect, test, type Locator, type Page } from "@playwright/test";

// 下拉框和输入框长得一样：统一克制小圆角、去掉系统原生外观，和同一表单里的输入框
// 等高、边框和字号一致。覆盖共享 Select（模型 → 辅助模型）和原来手写 <select>
// 的表单（定时任务）。SELECT_STYLE_SHOTS=<目录> 时顺带截浅色、深色两张图，
// 供 PR 做改前改后对比。

const SHOTS = process.env.SELECT_STYLE_SHOTS;

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, "控件应可见").not.toBeNull();
  return box!;
}

function look(locator: Locator) {
  return locator.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      appearance: cs.appearance || cs.getPropertyValue("-webkit-appearance"),
      radius: cs.borderTopLeftRadius,
      borderWidth: cs.borderTopWidth,
      borderStyle: cs.borderTopStyle,
      fontSize: cs.fontSize,
      fontFamily: cs.fontFamily,
    };
  });
}

async function expectSameAsInput(select: Locator, input: Locator, { sameFont = true } = {}) {
  const [selectBox, inputBox] = await Promise.all([rect(select), rect(input)]);
  expect(Math.abs(selectBox.height - inputBox.height), "下拉框和输入框应等高").toBeLessThanOrEqual(0.5);
  const [selectLook, inputLook] = await Promise.all([look(select), look(input)]);
  expect(selectLook.appearance).toBe("none");
  expect(selectLook.radius).toBe(inputLook.radius);
  expect(selectLook.borderWidth).toBe(inputLook.borderWidth);
  expect(selectLook.borderStyle).toBe(inputLook.borderStyle);
  expect(selectLook.fontSize).toBe(inputLook.fontSize);
  if (sameFont) expect(selectLook.fontFamily).toBe(inputLook.fontFamily);
}

async function shoot(page: Page, name: string, top: Locator, bottom: Locator) {
  if (!SHOTS) return;
  const [a, b] = await Promise.all([rect(top), rect(bottom)]);
  const x = Math.max(0, Math.min(a.x, b.x) - 24);
  const y = Math.max(0, Math.min(a.y, b.y) - 56);
  const width = Math.max(a.x + a.width, b.x + b.width) - x + 24;
  const height = Math.max(a.y + a.height, b.y + b.height) - y + 24;
  // 默认主题 light-modern 和它的深色版 dark-modern。
  for (const theme of ["light-modern", "dark-modern"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
    await page.mouse.move(0, 0);
    // .control 的背景色有 120ms 过渡，切主题后等它走完再截。
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png`, clip: { x, y, width, height } });
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light-modern"));
}

test.use({ viewport: { width: 1280, height: 900 } });

test("模型 → 辅助模型：服务商下拉框和超时输入框一样高、一样的方框", async ({ page }) => {
  await page.goto("/models");
  await page.getByRole("link", { name: "辅助模型", exact: true }).click();

  const provider = page.getByRole("combobox", { name: /服务商$/ }).first();
  const timeout = page.getByRole("textbox", { name: /超时$/ }).first();
  await expect(provider).toBeVisible();
  await expect(timeout).toBeVisible();

  await shoot(page, "auxiliary", provider, timeout);
  // 超时输入框是等宽字体（数字对齐），字体不比，其余都要一致。
  await expectSameAsInput(provider, timeout, { sameFont: false });

  // 选项、值和保存行为不变：键盘就能改选中项，读屏按名字找得到。
  await provider.focus();
  await expect(provider).toBeFocused();
  await expect(provider).toHaveValue("auto");
});

test("定时任务 → 新建：同一张表单里的下拉框和输入框一样高", async ({ page }) => {
  await page.goto("/cron");
  await page.getByRole("button", { name: /新建(?:定时)?任务/ }).first().click();

  const detail = page.getByRole("dialog", { name: "新建定时任务" });
  const profile = detail.getByRole("combobox", { name: "档案" });
  const deliver = detail.getByRole("combobox", { name: "发送目标" });
  const name = detail.getByRole("textbox", { name: "名称（可选）" });
  const schedule = detail.getByRole("textbox", { name: "运行计划" });
  await expect(profile).toBeVisible();
  await expect(name).toBeVisible();

  await shoot(page, "cron", profile, schedule);
  await expectSameAsInput(profile, name);
  await expectSameAsInput(deliver, schedule);

  // 同一行的两个下拉框顶边对齐。
  const [profileBox, deliverBox] = await Promise.all([rect(profile), rect(deliver)]);
  expect(Math.abs(profileBox.y - deliverBox.y)).toBeLessThanOrEqual(0.5);
});
