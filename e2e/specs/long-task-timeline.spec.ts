import { expect, test, type Page } from "@playwright/test";

/**
 * 真实内核 + 真实页面跑一段长任务：多次工具调用、两个后台进程先后完成（内核自己开回合）、
 * 中途补充、回合进行中刷新页面。全程不断读页面，任何时刻都不能重复、乱序或把一轮拆成两条；
 * 结束后刷新页面，看到的必须和刷新前一样。
 */
async function snapshot(page: Page) {
  return page.getByRole("log").evaluate((log) => {
    const rows = [...log.querySelectorAll<HTMLElement>("[data-role=user], [data-role=assistant], [data-role=system]")]
      .filter((row) => !row.parentElement?.closest("[data-role]"));
    return {
      labels: [...(log.textContent ?? "").matchAll(/轮(\d+)步(\d+)说明/g)].map((match) => [Number(match[1]), Number(match[2])] as const),
      replies: rows.filter((row) => row.dataset.role === "assistant")
        .map((row) => [...new Set([...(row.textContent ?? "").matchAll(/轮(\d+)步/g)].map((match) => Number(match[1])))]),
      roles: rows.map((row) => row.dataset.role),
    };
  });
}

function problemsOf({ labels, replies }: Awaited<ReturnType<typeof snapshot>>): string[] {
  const found: string[] = [];
  const keys = labels.map(([turn, step]) => turn * 100 + step);
  if (new Set(keys).size !== keys.length) found.push(`重复 ${keys.join(" ")}`);
  if (keys.some((key, index) => index > 0 && key < keys[index - 1]!)) found.push(`乱序 ${keys.join(" ")}`);
  const turns = replies.flat();
  if (new Set(turns).size !== turns.length) found.push(`一轮分成几条 ${JSON.stringify(replies)}`);
  if (replies.some((list) => list.length > 1)) found.push(`一条混了几轮 ${JSON.stringify(replies)}`);
  return found;
}

test("长任务全程不重复、不乱序，刷新前后一样", async ({ page }) => {
  test.setTimeout(150_000);
  const problems: string[] = [];
  let watching = true;
  let samples = 0;
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const log = page.getByRole("log");
  await composer.fill("long-task-e2e 第一件事");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(log).toContainText("步1说明·事1");

  const watcher = (async () => {
    while (watching) {
      try {
        const found = problemsOf(await snapshot(page));
        samples += 1;
        for (const problem of found) if (!problems.includes(problem)) problems.push(problem);
      } catch { /* 正在刷新页面 */ }
      await page.waitForTimeout(60).catch(() => {});
    }
  })();

  try {
    await expect(log).toContainText("步2说明·事1");
    await composer.fill("中途补充一句");
    await composer.press("Enter");
    await expect(log).toContainText("步4说明·事1", { timeout: 30_000 });
    await page.reload();
    await expect(log).toContainText("步6说明·事1，这一轮结束。", { timeout: 40_000 });
    // 两个后台进程结束，内核各开一轮。
    await expect(log).toContainText(/步2说明·后台，这一轮结束。[\s\S]*步2说明·后台，这一轮结束。/, { timeout: 40_000 });

    await composer.fill("long-task-e2e 第二件事");
    await composer.press("Enter");
    await expect(log).toContainText("步3说明·事2", { timeout: 30_000 });
    await page.reload();
    await expect(log).toContainText("步6说明·事2，这一轮结束。", { timeout: 40_000 });
    await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
    await page.waitForTimeout(1500);
  } finally {
    watching = false;
    await watcher;
  }

  const before = await snapshot(page);
  await page.reload();
  await expect(log).toContainText("步6说明·事2，这一轮结束。", { timeout: 30_000 });
  await page.waitForTimeout(1500);
  const after = await snapshot(page);
  // 校验轮询采样确实在运行；不硬锁高下限，避免性能优化跑太快时误报。
  expect(samples).toBeGreaterThanOrEqual(10);
  expect(problems).toEqual([]);
  expect(after).toEqual(before);
  expect(before.replies.flat().length).toBeGreaterThanOrEqual(4);
  await expect(log.getByText("中途补充一句", { exact: true })).toHaveCount(1);
});
