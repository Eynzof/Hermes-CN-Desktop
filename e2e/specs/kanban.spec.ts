import { test, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN } from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// 原生看板（/kanban）：建卡、派给智能体、状态流转、完成提醒、切换看板。对应 QA 用例
// KAN-01…KAN-05。真实 Core + 假模型；看板数据走内核看板插件 /api/plugins/kanban，
// 提醒来自真实的 /api/plugins/kanban/events 事件流。
//
// 不让调度器真去跑卡片：执行进程要连内核消息网关领活，e2e 没有起网关。所以派了负责人的
// 卡片放在“分诊”（调度器不碰），走状态流转的卡片不分配负责人（就绪但无人认领）。真实执行
// 在真机用例里测。

const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
const API = `${DASHBOARD_ORIGIN}/api/plugins/kanban`;
/** 派活用的档案：从 default 复制，模型配置指向假模型。 */
const AGENT = "e2e-kanban-agent";
const CARD_ASSIGNED = "E2E 看板：整理需求";
const CARD_FLOW = "E2E 看板：走完状态";
const SECOND_BOARD = "E2E 第二看板";
const CARD_SECOND = "E2E 看板：第二看板上的卡";

interface Task {
  id: string;
  title: string;
  status: string;
  assignee?: string | null;
  result?: string | null;
}

interface BoardMeta {
  slug: string;
  name?: string;
  archived?: boolean;
}

async function boardTasks(request: APIRequestContext, board?: string): Promise<Task[]> {
  const query = board ? `?board=${encodeURIComponent(board)}` : "";
  const res = await request.get(`${API}/board${query}`, { headers });
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = (await res.json()) as { columns: Array<{ tasks: Task[] }> };
  return body.columns.flatMap((column) => column.tasks);
}

async function taskByTitle(request: APIRequestContext, title: string, board?: string): Promise<Task | undefined> {
  return (await boardTasks(request, board)).find((task) => task.title === title);
}

async function boards(request: APIRequestContext): Promise<{ current: string; boards: BoardMeta[] }> {
  const res = await request.get(`${API}/boards`, { headers });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json()) as { current: string; boards: BoardMeta[] };
}

async function cleanUp(request: APIRequestContext) {
  await request.put(`${API}/orchestration`, { headers, data: { default_assignee: "" } }).catch(() => undefined);
  const list = await boards(request).catch(() => null);
  for (const meta of list?.boards ?? []) {
    if (meta.name === SECOND_BOARD) {
      await request.delete(`${API}/boards/${meta.slug}?delete=true`, { headers }).catch(() => undefined);
    }
  }
  for (const task of await boardTasks(request, "default").catch(() => [] as Task[])) {
    if (task.title.startsWith("E2E 看板：")) {
      await request.delete(`${API}/tasks/${task.id}?board=default`, { headers }).catch(() => undefined);
    }
  }
  await request.delete(`${DASHBOARD_ORIGIN}/api/profiles/${AGENT}`, { headers, timeout: 30_000 }).catch(() => undefined);
}

const main = (page: Page) => page.getByRole("main");
/** 展开的列是 `<section aria-label="就绪（1）">`。 */
const column = (page: Page, label: string) => page.getByRole("region", { name: new RegExp(`^${label}（\\d+）$`) });
const card = (scope: Page | Locator, title: string) => scope.getByRole("button", { name: title, exact: true });
const drawer = (page: Page) => page.getByTestId("kanban-task-drawer");
/** 提醒在应用根节点里；抽屉（模态对话框）开着时它被 aria-hidden，所以要 includeHidden。 */
const toasts = (page: Page) => page.getByRole("region", { name: "看板提醒", includeHidden: true });

/** 列空着时折成竖条（“展开 X”按钮）；要看列里的卡就先展开。 */
async function expandColumn(page: Page, label: string) {
  const rail = page.getByRole("button", { name: `展开 ${label}`, exact: true });
  if (await rail.isVisible().catch(() => false)) await rail.click();
  await expect(column(page, label)).toBeVisible();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  await cleanUp(request);
  const created = await request.post(`${DASHBOARD_ORIGIN}/api/profiles`, {
    headers,
    data: { name: AGENT, clone_from: "default" },
    timeout: 60_000,
  });
  expect(created.ok(), await created.text()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
  await cleanUp(request);
});

test("KAN-01/02 建卡并派给智能体", async ({ page, request }, testInfo) => {
  await page.goto("/kanban");
  await expect(page.getByRole("heading", { level: 1, name: "看板" })).toBeVisible();
  // 不再是跳转页：没有“打开官方看板”的入口，直接是看板本身。
  await expect(page.getByRole("button", { name: /^看板：/ })).toBeVisible();
  await expect(main(page).getByText("此看板暂无任务")).toBeVisible();

  // 顶栏“新建任务”建到待整理；负责人用默认档案。
  await main(page).getByRole("button", { name: "新建任务", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "在 待整理 新建任务" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "标题" }).fill(CARD_ASSIGNED);
  await dialog.getByRole("textbox", { name: "描述（可选）" }).fill("e2e：只建卡，不让调度器跑。");
  await expect(dialog.getByLabel("负责人")).toContainText(AGENT);
  await dialog.getByRole("button", { name: "创建任务" }).click();
  await expect(dialog).toBeHidden();

  const triage = column(page, "待整理");
  await expect(card(triage, CARD_ASSIGNED)).toBeVisible();
  await expect.poll(async () => (await taskByTitle(request, CARD_ASSIGNED))?.status).toBe("triage");
  expect((await taskByTitle(request, CARD_ASSIGNED))?.assignee).toBe("default");

  // 抽屉里把负责人换成另一个智能体（档案）。
  await card(triage, CARD_ASSIGNED).click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).getByText(CARD_ASSIGNED).first()).toBeVisible();
  await drawer(page).getByRole("button", { name: "负责人：default" }).click();
  await page.getByRole("menuitem", { name: AGENT }).click();
  await expect(drawer(page).getByRole("button", { name: `负责人：${AGENT}` })).toBeVisible();
  await expect.poll(async () => (await taskByTitle(request, CARD_ASSIGNED))?.assignee).toBe(AGENT);

  // 给智能体带上附件（浏览器里走 multipart 上传到看板插件）。
  await drawer(page)
    .getByTestId("kanban-attachment-input")
    .setInputFiles({ name: "e2e-brief.txt", mimeType: "text/plain", buffer: Buffer.from("kanban attachment e2e") });
  await expect(drawer(page).getByRole("region", { name: "附件・1" })).toContainText("e2e-brief.txt");
  await page.screenshot({ path: testInfo.outputPath("kanban-drawer.png") });
  const taskId = (await taskByTitle(request, CARD_ASSIGNED))!.id;
  const listed = await request.get(`${API}/tasks/${taskId}/attachments`, { headers });
  expect(await listed.text()).toContain("e2e-brief.txt");

  // 派给的是内核名册里真实存在的档案。
  const roster = (await gatewayRpc("profiles.list", {})) as { profiles: Array<{ name: string }> };
  expect(roster.profiles.map((row) => row.name)).toContain(AGENT);

  await drawer(page).getByRole("button", { name: "关闭" }).click();
  await expect(drawer(page)).toBeHidden();
});

test("KAN-03/04 状态流转与完成提醒", async ({ page, request }, testInfo) => {
  // 命令面板“看板：新建任务”走的就是这个地址；这里建到就绪，不分配负责人。
  await page.goto("/kanban?new=ready");
  const dialog = page.getByRole("dialog", { name: "在 就绪 新建任务" });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/kanban$/);
  await dialog.getByRole("textbox", { name: "标题" }).fill(CARD_FLOW);
  await dialog.getByLabel("负责人").selectOption({ label: "未分配（搁置 — 不会运行）" });
  await dialog.getByRole("button", { name: "创建任务" }).click();
  await expect(dialog).toBeHidden();

  await expandColumn(page, "就绪");
  await expect(card(column(page, "就绪"), CARD_FLOW)).toBeVisible();
  await expect.poll(async () => (await taskByTitle(request, CARD_FLOW))?.status).toBe("ready");

  // 拖到“受阻”：内核记一条 blocked 事件，事件流推回来，弹“需要你的输入”提醒。
  // 拖动用指针事件，不用 HTML5 拖放：Windows 上 Tauri 的拖放处理会吞掉页面内的 HTML5 拖动。
  await expect(card(column(page, "就绪"), CARD_FLOW)).not.toHaveAttribute("draggable", /.*/);
  const blockedTarget = page.getByRole("button", { name: "展开 受阻", exact: true });
  await card(column(page, "就绪"), CARD_FLOW).dragTo(
    (await blockedTarget.isVisible().catch(() => false)) ? blockedTarget : column(page, "受阻"),
  );
  await expect.poll(async () => (await taskByTitle(request, CARD_FLOW))?.status).toBe("blocked");
  await expect(toasts(page).getByText("任务受阻 — 需要你的输入")).toBeVisible();

  // 抽屉里改状态到“完成”：内核记 completed 事件，弹“任务已完成”，带“打开看板”。
  await expandColumn(page, "受阻");
  await card(column(page, "受阻"), CARD_FLOW).click();
  await expect(drawer(page)).toBeVisible();
  await drawer(page).getByRole("button", { name: "状态：受阻" }).click();
  await page.getByRole("menuitem", { name: "完成" }).click();
  // 内核要求手动完成要有结果：先问一句完成说明，取消就不改。
  const note = page.getByRole("dialog", { name: "标记完成" });
  await expect(note).toBeVisible();
  await expect(note.getByRole("button", { name: "标记完成" })).toBeDisabled();
  await note.getByRole("button", { name: "取消" }).click();
  await expect(note).toBeHidden();
  expect((await taskByTitle(request, CARD_FLOW))?.status).toBe("blocked");
  await drawer(page).getByRole("button", { name: "状态：受阻" }).click();
  await page.getByRole("menuitem", { name: "完成" }).click();
  await note.getByRole("textbox", { name: "完成说明" }).fill("e2e：人工确认完成。");
  await note.getByRole("button", { name: "标记完成" }).click();
  await expect(note).toBeHidden();
  await expect.poll(async () => (await taskByTitle(request, CARD_FLOW))?.status).toBe("done");
  await expect(drawer(page).getByRole("button", { name: "状态：完成" })).toBeVisible();
  const done = toasts(page).getByRole("status", { includeHidden: true }).filter({ hasText: "任务已完成" });
  await expect(done).toBeVisible();
  await expect(done.getByRole("button", { name: "打开看板", includeHidden: true })).toBeVisible();

  // 抽屉开着时关掉提醒：只关提醒，抽屉不跟着关。
  await done.getByRole("button", { name: "关闭提醒", includeHidden: true }).click();
  await expect(done).toBeHidden();
  await expect(drawer(page)).toBeVisible();

  // 已有结果的卡重新打开再标完成：不再问说明，原结果保留（内核 SET result = ?）。
  await drawer(page).getByRole("button", { name: "状态：完成" }).click();
  await page.getByRole("menuitem", { name: "就绪" }).click();
  await expect.poll(async () => (await taskByTitle(request, CARD_FLOW))?.status).toBe("ready");
  await expect(drawer(page).getByRole("button", { name: "状态：就绪" })).toBeVisible();
  await drawer(page).getByRole("button", { name: "状态：就绪" }).click();
  await page.getByRole("menuitem", { name: "完成" }).click();
  await expect.poll(async () => (await taskByTitle(request, CARD_FLOW))?.status).toBe("done");
  await expect(note).toBeHidden();
  expect((await taskByTitle(request, CARD_FLOW))?.result).toBe("e2e：人工确认完成。");

  // 活动记录里能看到这几次状态变化。
  await drawer(page).getByRole("tab", { name: /活动/ }).click();
  await expect(drawer(page).getByRole("list", { name: "活动" })).toContainText("完成");

  await drawer(page).getByRole("button", { name: "关闭" }).click();
  await expandColumn(page, "完成");
  await expect(card(column(page, "完成"), CARD_FLOW)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("kanban-board.png") });
});

test("KAN-05 新建并切换看板", async ({ page, request }) => {
  await page.goto("/kanban");
  const switcher = page.getByRole("button", { name: /^看板：/ });
  await expect(switcher).toBeVisible();
  const defaultLabel = ((await switcher.getAttribute("aria-label")) ?? "").replace(/^看板：/, "");
  await expect(card(main(page), CARD_ASSIGNED)).toBeVisible();

  await switcher.click();
  await page.getByRole("menuitem", { name: "新建看板…" }).click();
  const dialog = page.getByRole("dialog", { name: "新建看板" });
  await dialog.getByRole("textbox", { name: "名称" }).fill(SECOND_BOARD);
  await dialog.getByRole("button", { name: "创建看板" }).click();
  await expect(dialog).toBeHidden();

  // 建好就切过去：新看板是空的，原来的卡不在。
  await expect(page.getByRole("button", { name: `看板：${SECOND_BOARD}` })).toBeVisible();
  await expect(main(page).getByText("此看板暂无任务")).toBeVisible();
  await expect(card(main(page), CARD_ASSIGNED)).toHaveCount(0);

  const second = (await boards(request)).boards.find((meta) => meta.name === SECOND_BOARD);
  expect(second, "新看板应出现在内核的看板列表里").toBeTruthy();

  // 新卡建在当前（第二个）看板上。
  await main(page).getByRole("button", { name: "新建任务", exact: true }).first().click();
  const newTask = page.getByRole("dialog", { name: "在 待整理 新建任务" });
  await newTask.getByRole("textbox", { name: "标题" }).fill(CARD_SECOND);
  await newTask.getByLabel("负责人").selectOption({ label: "未分配（搁置 — 不会运行）" });
  await newTask.getByRole("button", { name: "创建任务" }).click();
  await expect(card(main(page), CARD_SECOND)).toBeVisible();
  await expect.poll(async () => (await taskByTitle(request, CARD_SECOND, second!.slug))?.status).toBe("triage");
  expect(await taskByTitle(request, CARD_SECOND, "default")).toBeUndefined();

  // 固定这个看板，下面拖动排序用。
  await page.getByRole("button", { name: `看板：${SECOND_BOARD}` }).click();
  await page.getByRole("menuitem", { name: "固定看板" }).click();

  // 切回原看板：原来的卡回来，第二个看板的卡不在。
  await page.getByRole("button", { name: `看板：${SECOND_BOARD}` }).click();
  await page.getByRole("menuitem", { name: defaultLabel }).click();
  await expect(page.getByRole("button", { name: `看板：${defaultLabel}` })).toBeVisible();
  await expect(card(main(page), CARD_ASSIGNED)).toBeVisible();
  await expect(card(main(page), CARD_SECOND)).toHaveCount(0);

  // 固定的看板标签拖动排序（同样是指针拖动）。
  await page.getByRole("button", { name: `看板：${defaultLabel}` }).click();
  await page.getByRole("menuitem", { name: "固定看板" }).click();
  const tabs = page.getByRole("group", { name: "已固定看板" }).getByRole("button");
  await expect(tabs).toHaveText([SECOND_BOARD, defaultLabel]);
  await tabs.nth(1).dragTo(tabs.nth(0));
  await expect(tabs).toHaveText([defaultLabel, SECOND_BOARD]);
  // 拖完不算点击：还停在原看板。
  await expect(page.getByRole("button", { name: `看板：${defaultLabel}` })).toBeVisible();

  // 选中的看板记在本地：刷新后还在原看板。
  await page.reload();
  await expect(page.getByRole("button", { name: `看板：${defaultLabel}` })).toBeVisible();

  // 删除（归档）第二个看板：删的是页面开着的看板，事件流先关掉再删（Windows 上内核连着它的
  // 数据库时文件夹改不了名）；归档后回到原看板，内核列表里没有它，标签也取消固定。
  await tabs.filter({ hasText: SECOND_BOARD }).click();
  await expect(page.getByRole("button", { name: `看板：${SECOND_BOARD}` })).toBeVisible();
  await page.getByRole("button", { name: `看板：${SECOND_BOARD}` }).click();
  await page.getByRole("menuitem", { name: "删除" }).click();
  const confirmDelete = page.getByRole("dialog").filter({ hasText: `确定删除“${SECOND_BOARD}”？` });
  // 文件夹被占用：cn.5 回 409 加英文说明，页面用中文说看板还在，也确实还停在这个看板上。
  const deleteUrl = /\/api\/plugins\/kanban\/boards\/[^/?]+$/;
  await page.route(deleteUrl, (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 409, json: { detail: "board was not removed and nothing was lost" } })
      : route.fallback(),
  );
  await confirmDelete.getByRole("button", { name: "删除" }).click();
  await expect(toasts(page).getByText(/看板没有删除.*看板和其中的任务都还在/)).toBeVisible();
  await expect(toasts(page).getByText(/nothing was lost/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: `看板：${SECOND_BOARD}` })).toBeVisible();
  await page.unroute(deleteUrl);

  // 占用解除后再删。
  await page.getByRole("button", { name: `看板：${SECOND_BOARD}` }).click();
  await page.getByRole("menuitem", { name: "删除" }).click();
  await confirmDelete.getByRole("button", { name: "删除" }).click();
  await expect(toasts(page).getByText(/看板已归档/)).toBeVisible();
  await expect(page.getByRole("button", { name: `看板：${defaultLabel}` })).toBeVisible();
  await expect.poll(async () => (await boards(request)).boards.some((meta) => meta.name === SECOND_BOARD)).toBe(false);
  await expect(tabs).toHaveText([defaultLabel]);
});

test("KAN-09 改默认负责人提示重启网关", async ({ page, request }) => {
  // 内核网关里的调度器只在启动时读 kanban.default_assignee：改完要提示重启网关才生效。
  // 不点重启：e2e 不起网关。
  await page.goto("/kanban");
  await page.getByRole("button", { name: "编排设置" }).click();
  const settings = page.getByRole("region", { name: "编排设置" });
  await expect(settings).toBeVisible();
  await expect(settings.getByText("默认负责人已保存，重启网关后生效")).toHaveCount(0);
  await settings.getByRole("combobox", { name: "默认负责人" }).selectOption(AGENT);
  await expect(settings.getByText("默认负责人已保存，重启网关后生效")).toBeVisible();
  await expect(settings.getByRole("button", { name: "重启网关" })).toBeEnabled();
  const saved = await request.get(`${API}/orchestration`, { headers });
  expect((await saved.json()).default_assignee).toBe(AGENT);
});

