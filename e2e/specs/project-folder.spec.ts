import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN, MODEL_ID } from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// 项目文件夹可改（对应真机 QA 用例 PRJ-01…PRJ-08、PRJ-11）：
// 给没文件夹的项目补一个、追加 / 设主 / 移除、改名；对还在的文件夹点“更换文件夹”；
// 对话改工作目录、回复中改目录被拒、停止后马上改目录；把对话移到另一个项目；文件夹被挪走后在项目页 /
// 对话里重新选择；迁移时有对话正在回复。真实 Core + 假模型，浏览器里没有原生选择框，
// 选文件夹走输入路径的对话框 / 目录浏览弹窗。

const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
// 测试文件夹放在系统临时目录里，不在任何 git 仓库下：文件夹被挪走后，内核把对话的 cwd
// “修”成最近的上级目录（在仓库里会修成仓库根目录，linked worktree 下甚至是主仓库），
// 本机和 CI 行为一致。realpath 去掉 macOS 的 /var → /private/var 差异。
let ROOT = "";
// 每条用例（含 --repeat-each / 重试）用自己的一套文件夹和标记，互不干扰。
let runRoot = "";
let tag = "";
const dir = (name: string) => resolve(runRoot, name);
const mark = (name: string) => `${name}-${tag}`;
const CWD_BUSY = "Hermes 正在回复，请先停止这次回复，再更改工作目录。";

interface StoredSession {
  id: string;
  title?: string | null;
  preview?: string | null;
  cwd?: string | null;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  ROOT = realpathSync(mkdtempSync(join(tmpdir(), "hermes-pf-e2e-")));
});

test.beforeEach(({}, testInfo) => {
  tag = `${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}`;
  runRoot = resolve(ROOT, tag);
  for (const name of ["alpha", "beta", "chat-a", "chat-b", "target", "moving", "gone", "swap-old", "swap-new", "busy-old", "busy-new"]) {
    mkdirSync(dir(name), { recursive: true });
  }
});

test.afterAll(() => {
  if (ROOT) rmSync(ROOT, { recursive: true, force: true });
});

const composer = (page: Page) => page.getByRole("textbox", { name: "输入消息" });
const assistantReplies = (page: Page) => page.getByRole("log").locator('[data-role="assistant"]');
const workspaceButton = (page: Page) => page.getByRole("button", { name: /^更改工作目录，当前：/ });
const folderRow = (page: Page, path: string) =>
  page.locator(`[data-testid="project-folder-row"][data-folder="${path}"]`);

async function sessions(request: APIRequestContext): Promise<StoredSession[]> {
  const response = await request.get(`${DASHBOARD_ORIGIN}/api/sessions?limit=100&offset=0`, { headers });
  expect(response.ok(), await response.text()).toBeTruthy();
  return ((await response.json()) as { sessions: StoredSession[] }).sessions;
}

/** 内核里这条对话（按标题里独有的词找）记的工作目录。 */
async function storedCwdOf(request: APIRequestContext, marker: string): Promise<string> {
  const row = (await sessions(request)).find(
    (session) => session.title?.includes(marker) || session.preview?.includes(marker),
  );
  expect(row, `找不到对话 ${marker}`).toBeTruthy();
  return row!.cwd ?? "";
}

async function sendFromHome(page: Page, folder: string, text: string) {
  await page.goto(`/?workspace=${encodeURIComponent(folder)}`);
  // 首页输入框可能先于模型配置就绪，此时发送会被无模型检查拦下。
  await expect(page.locator('button[data-role="model-picker"]')).toContainText(MODEL_ID);
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page).toHaveURL(/\/tasks\//);
}

/** 在 `folder` 里开一个新对话，发一句话，等假模型回完。 */
async function startChat(page: Page, folder: string, text: string) {
  await sendFromHome(page, folder, text);
  await expect(assistantReplies(page).last()).toContainText(`PONG: 收到「`, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
}

/** 应用内的输入框对话框（选文件夹、起名字）。 */
async function answerPrompt(page: Page, title: string, value: string, confirm: string) {
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: title }) });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox").fill(value);
  await dialog.getByRole("button", { name: confirm }).click();
  await expect(dialog).toHaveCount(0);
}

/**
 * 点 `open` 打开目录浏览弹窗并选 `folder`。回复刚结束时输入框偶尔会重建、弹窗跟着关掉（机器忙时更常见），
 * 这时重新打开再选一次。
 */
async function openAndPick(page: Page, folder: string, open: () => Promise<void>) {
  const picker = page.getByRole("dialog").filter({ has: page.getByPlaceholder(/粘贴主目录下的路径/) });
  await expect(async () => {
    if ((await picker.count()) === 0) await open();
    const manual = picker.getByPlaceholder(/粘贴主目录下的路径/);
    await manual.fill(folder, { timeout: 5_000 });
    await manual.press("Enter", { timeout: 5_000 });
    await expect(picker.getByText(folder).first()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await picker.getByRole("button", { name: "选择这个文件夹" }).click();
  await expect(picker).toHaveCount(0);
}

/** 打开项目页。`spa`：不整页刷新（正在回复的对话保持连接）。 */
async function openProject(page: Page, name: string, options: { spa?: boolean } = {}) {
  if (options.spa) {
    await page.evaluate(() => {
      window.history.pushState({}, "", "/projects");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  } else {
    await page.goto("/projects");
  }
  await page.getByTestId("project-row").filter({ hasText: name }).first().click();
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
}

interface LiveSession { id: string; status?: string; preview?: string; title?: string }

/** 网关里正在回复（或等审批）的、预览里带 `marker` 的对话。 */
async function replyingSession(marker: string): Promise<LiveSession | undefined> {
  const live = (await gatewayRpc("session.active_list", {})) as { sessions: LiveSession[] };
  return live.sessions.find((item) => (item.status === "working" || item.status === "waiting")
    && `${item.preview ?? ""} ${item.title ?? ""}`.includes(marker));
}

test("PRJ-01/02：没有文件夹的项目可以补一个，再追加、设主、移除文件夹，改名", async ({ page }) => {
  await page.goto("/projects");
  await page.getByRole("button", { name: "新建项目" }).click();
  await answerPrompt(page, "新建项目", "E2E 空项目", "创建");

  await expect(page.getByRole("heading", { level: 2, name: "E2E 空项目" })).toBeVisible();
  await expect(page.getByText("这个项目还没有文件夹。")).toBeVisible();
  await expect(page.getByRole("button", { name: "新对话" })).toBeDisabled();

  // 补第一个文件夹：自动成为主文件夹，“新对话”可以用了。
  await page.getByRole("region", { name: "项目文件夹" }).getByRole("button", { name: "添加文件夹" }).first().click();
  await answerPrompt(page, "添加文件夹", dir("alpha"), "添加");
  await expect(folderRow(page, dir("alpha"))).toContainText("主");
  await expect(page.getByRole("button", { name: "新对话" })).toBeEnabled();

  // 追加第二个，设为主文件夹。
  await page.getByRole("region", { name: "项目文件夹" }).getByRole("button", { name: "添加文件夹" }).first().click();
  await answerPrompt(page, "添加文件夹", dir("beta"), "添加");
  await folderRow(page, dir("beta")).getByRole("button", { name: "设为主文件夹" }).click();
  await expect(folderRow(page, dir("beta")).getByText("主", { exact: true })).toBeVisible();
  await expect(folderRow(page, dir("alpha")).getByText("主", { exact: true })).toHaveCount(0);

  // 手输一个不存在的路径：直接说清楚，不加进去。
  await page.getByRole("region", { name: "项目文件夹" }).getByRole("button", { name: "添加文件夹" }).first().click();
  await answerPrompt(page, "添加文件夹", dir("no-such-folder"), "添加");
  await expect(page.getByRole("alert").filter({ hasText: "文件夹不存在" })).toBeVisible();
  await expect(folderRow(page, dir("no-such-folder"))).toHaveCount(0);

  // 移除 alpha。
  await folderRow(page, dir("alpha")).getByRole("button", { name: "移除" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "移除" }).click();
  await expect(folderRow(page, dir("alpha"))).toHaveCount(0);

  // 改名。
  await page.getByRole("button", { name: "项目操作" }).click();
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await answerPrompt(page, "重命名项目", "E2E 改名后", "保存");
  await expect(page.getByRole("heading", { level: 2, name: "E2E 改名后" })).toBeVisible();

  // 刷新后还在（存在 Desktop 的 ui-store 里）。
  await page.reload();
  await expect(page.getByRole("heading", { level: 2, name: "E2E 改名后" })).toBeVisible();
  await expect(folderRow(page, dir("beta"))).toBeVisible();
});

test("PRJ-03：对还在的文件夹点“更换文件夹”，项目和旧对话一起换过去", async ({ page, request }) => {
  await startChat(page, dir("swap-old"), `${mark("e2e-swap")} 换之前的对话`);
  await openProject(page, "swap-old");
  const oldRow = folderRow(page, dir("swap-old"));
  await expect(oldRow).toHaveAttribute("data-status", "ok");
  await expect(oldRow.getByRole("alert")).toHaveCount(0);

  await oldRow.getByRole("button", { name: "更换文件夹" }).click();
  await answerPrompt(page, "更换文件夹", dir("swap-new"), "换成这个文件夹");

  await expect(page.getByRole("status").filter({ hasText: `已换成 ${dir("swap-new")}` })).toContainText("1 个对话已跟着迁移");
  await expect(oldRow).toHaveCount(0);
  await expect(folderRow(page, dir("swap-new"))).toContainText("主");
  await expect(folderRow(page, dir("swap-new"))).toHaveAttribute("data-status", "ok");
  await expect.poll(() => storedCwdOf(request, mark("e2e-swap"))).toBe(dir("swap-new"));

  // 旧对话：工作目录是新路径，还能接着聊。
  await page.getByRole("main").getByRole("row").filter({ hasText: mark("e2e-swap") }).click();
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("swap-new")}`);
  await composer(page).fill("换完以后继续");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(assistantReplies(page).last()).toContainText("换完以后继续", { timeout: 30_000 });
  expect(await storedCwdOf(request, mark("e2e-swap"))).toBe(dir("swap-new"));
});

test("PRJ-04/05：已有对话改工作目录；回复进行中改目录被拒", async ({ page, request }) => {
  await startChat(page, dir("chat-a"), `${mark("e2e-cwd-change")} 第一句`);
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("chat-a")}`);

  // 空闲时改到 chat-b：内核里的 cwd 跟着变，刷新后输入框显示新目录。
  await openAndPick(page, dir("chat-b"), () => workspaceButton(page).click());
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("chat-b")}`);
  await expect.poll(() => storedCwdOf(request, mark("e2e-cwd-change"))).toBe(dir("chat-b"));
  await page.reload();
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("chat-b")}`);

  // 回复进行中：点按钮不弹选择框，直接提示先停止。
  await composer(page).fill(`slow-reply-e2e 回复中改目录 ${tag}`);
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await workspaceButton(page).click();
  await expect(page.getByTestId("session-workspace-error")).toHaveText(CWD_BUSY);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // 内核同样拒绝（session.cwd.set 回 4009）。
  const live = (await gatewayRpc("session.active_list", {})) as {
    sessions: Array<{ id: string; preview?: string; title?: string }>;
  };
  const running = live.sessions.find((item) => `${item.preview ?? ""} ${item.title ?? ""}`.includes(mark("e2e-cwd-change"))
    || `${item.preview ?? ""}`.includes(`回复中改目录 ${tag}`));
  expect(running, JSON.stringify(live.sessions)).toBeTruthy();
  await expect(gatewayRpc("session.cwd.set", { session_id: running!.id, cwd: dir("chat-a") }))
    .rejects.toThrow(/session busy/);
  expect(await storedCwdOf(request, mark("e2e-cwd-change"))).toBe(dir("chat-b"));

  await page.getByRole("button", { name: "停止回复" }).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
});

test("PRJ-05：点“停止回复”后马上改工作目录：等这一轮收尾再改，不提示“请先停止”", async ({ page, request }) => {
  await startChat(page, dir("chat-a"), `${mark("e2e-stop-cwd")} 第一句`);
  await composer(page).fill(`slow-reply-e2e 停止后马上改目录 ${tag}`);
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await workspaceButton(page).click();
  await expect(page.getByTestId("session-workspace-error")).toHaveText(CWD_BUSY);

  // 真机的节奏：点“停止回复”，按钮一消失就点文件夹按钮，系统选择框立即返回（内核这时多半还没收尾）。
  // 浏览器里没有原生选择框，点之前临时装一个立即返回的替身，点完就拿掉。
  const target = dir("chat-b");
  await page.evaluate(async (folder) => {
    const stopButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="停止回复"]');
    stopButton()?.click();
    const started = performance.now();
    while (stopButton() && performance.now() - started < 5_000) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const host = window as unknown as { hermesDesktop?: Record<string, unknown> };
    const previous = host.hermesDesktop;
    host.hermesDesktop = { ...previous, pickDirectory: async () => ({ canceled: false, paths: [folder] }) };
    document.querySelector<HTMLButtonElement>('button[aria-label^="更改工作目录，当前："]')?.click();
    host.hermesDesktop = previous;
  }, target);

  // 停止前留下的“请先停止”红字不再留着；这一轮收尾后目录改过去。
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${target}`, { timeout: 15_000 });
  await expect(page.getByTestId("session-workspace-error")).toHaveCount(0);
  await expect.poll(() => storedCwdOf(request, mark("e2e-stop-cwd"))).toBe(target);
});

test("PRJ-06：侧栏新建虚拟文件夹，右键菜单将对话移入/移出且不改动内核工作目录", async ({ page, request }) => {
  await startChat(page, dir("chat-a"), `${mark("e2e-move-project")} 要归类的对话`);

  // 点击「已固定」右侧 `+` 新建虚拟文件夹（零物理目录绑定）。
  await page.getByTestId("workbench-new-folder-btn").click();
  const folderModal = page.getByTestId("workbench-folder-modal");
  await expect(folderModal).toBeVisible();
  await folderModal.getByTestId("folder-modal-name-input").fill("E2E 虚拟文件夹");
  await folderModal.getByTestId("folder-modal-submit").click();
  await expect(folderModal).toHaveCount(0);

  // 会话行不再显示常驻「对话操作」三点按钮；右键弹出完整上下文菜单。
  const row = page.locator("aside").locator('[data-session-id]').filter({ hasText: mark("e2e-move-project") }).first();
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "对话操作" })).toHaveCount(0);

  await row.click({ button: "right" });
  const ctxMenu = page.getByTestId("workbench-session-context-menu");
  await expect(ctxMenu).toBeVisible();
  await ctxMenu.getByRole("menuitem", { name: /移动到文件夹/ }).click();
  await ctxMenu.getByRole("menuitem", { name: "E2E 虚拟文件夹" }).click();
  await expect(ctxMenu).toHaveCount(0);

  // 会话归入虚拟文件夹，但内核工作目录保持原样（零 cwd 副作用），可继续对话。
  const folderGroup = page.locator("aside [data-folder-id]").filter({ hasText: "E2E 虚拟文件夹" }).first();
  await expect(folderGroup.locator('[data-session-id]').filter({ hasText: mark("e2e-move-project") })).toBeVisible();
  expect(await storedCwdOf(request, mark("e2e-move-project"))).toBe(dir("chat-a"));
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("chat-a")}`);
  await composer(page).fill("归入文件夹以后继续");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(assistantReplies(page).last()).toContainText("归入文件夹以后继续", { timeout: 30_000 });

  // 右键移出文件夹后回到「最近对话」。
  const movedRow = folderGroup.locator('[data-session-id]').filter({ hasText: mark("e2e-move-project") }).first();
  await movedRow.click({ button: "right" });
  await expect(ctxMenu).toBeVisible();
  await ctxMenu.getByRole("menuitem", { name: /移动到文件夹/ }).click();
  await ctxMenu.getByRole("menuitem", { name: "移出文件夹" }).click();
  await expect(page.locator('aside [data-group-key="recent"] [data-session-id]').filter({ hasText: mark("e2e-move-project") })).toBeVisible();
});

test("PRJ-07：项目文件夹被挪走后，项目页提示并重新选择，旧对话跟着能用", async ({ page, request }) => {
  await startChat(page, dir("moving"), `${mark("e2e-relocate")} 挪之前的对话`);
  renameSync(dir("moving"), dir("moved"));
  // 先回到对话：内核续聊时会把失效的 cwd 换成上级目录并写回库里。
  // 界面仍按原文件夹提示失效，对话也不能因此离开原项目。
  await page.reload();
  await expect(page.getByTestId("session-workspace-missing")).toContainText(`文件夹不存在：${dir("moving")}`);

  await page.goto("/projects");
  const projectRow = page.getByTestId("project-row").filter({ hasText: "moving" }).first();
  await expect(projectRow).toContainText("文件夹不存在");
  await projectRow.click();

  const row = folderRow(page, dir("moving"));
  await expect(row.getByRole("alert")).toContainText("文件夹不存在");
  await row.getByRole("button", { name: "重新选择文件夹" }).click();
  await answerPrompt(page, "重新选择文件夹", dir("moved"), "换成这个文件夹");

  await expect(page.getByRole("status").filter({ hasText: `已换成 ${dir("moved")}` })).toContainText("1 个对话已跟着迁移");
  await expect(folderRow(page, dir("moved"))).toContainText("主");
  await expect(folderRow(page, dir("moved"))).toHaveAttribute("data-status", "ok");
  await expect(folderRow(page, dir("moved")).getByRole("alert")).toHaveCount(0);
  await expect(folderRow(page, dir("moving"))).toHaveCount(0);
  await expect.poll(() => storedCwdOf(request, mark("e2e-relocate"))).toBe(dir("moved"));

  // 旧对话：工作目录是新路径，没有失效提示，能继续聊。
  await page.getByRole("main").getByRole("row").filter({ hasText: mark("e2e-relocate") }).click();
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("moved")}`);
  await expect(page.getByTestId("session-workspace-missing")).toHaveCount(0);
  await composer(page).fill("挪完以后继续");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(assistantReplies(page).last()).toContainText("挪完以后继续", { timeout: 30_000 });
});

test("PRJ-08：对话里看到“文件夹不存在”，直接重新选择（先确认），项目一起换过去", async ({ page, request }) => {
  await startChat(page, dir("gone"), `${mark("e2e-chat-missing")} 文件夹会被挪走`);
  renameSync(dir("gone"), dir("found"));
  await page.reload();

  const warning = page.getByTestId("session-workspace-missing");
  await expect(warning).toContainText(`文件夹不存在：${dir("gone")}`);
  await expect(page.getByRole("button", { name: /（文件夹不存在）$/ })).toBeVisible();
  await openAndPick(page, dir("found"), () => warning.getByRole("button", { name: "重新选择文件夹" }).click());

  // 和项目页一样先确认：说清楚项目的文件夹会换、旧文件夹下的对话会一起迁。
  const confirmDialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "换过去" }) });
  await expect(confirmDialog).toContainText(`项目「gone」的文件夹 ${dir("gone")} 会换成 ${dir("found")}`);
  await expect(confirmDialog).toContainText(/个对话会一起迁过去/);
  await confirmDialog.getByRole("button", { name: "换过去" }).click();
  await expect(confirmDialog).toHaveCount(0);

  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("found")}`);
  await expect(warning).toHaveCount(0);
  await expect(page.getByTestId("session-workspace-error")).toHaveCount(0);
  await expect.poll(() => storedCwdOf(request, mark("e2e-chat-missing"))).toBe(dir("found"));

  // 文件夹属于自动建的项目 gone：项目也换成了新路径，状态正常，没有多出项目。
  await page.goto("/projects");
  const projectRow = page.getByTestId("project-row").filter({ hasText: "gone" }).first();
  await expect(projectRow).toHaveAttribute("data-folder-status", "ok");
  await expect(projectRow).not.toContainText("文件夹不存在");
  await projectRow.click();
  await expect(folderRow(page, dir("found"))).toHaveAttribute("data-status", "ok");
  await expect(folderRow(page, dir("found"))).toContainText("主");
  await expect(folderRow(page, dir("gone"))).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("row").filter({ hasText: mark("e2e-chat-missing") })).toBeVisible();
});

test("PRJ-11：迁移时有对话正在回复：它不动，旧文件夹先留着；回复完再换一次就齐了", async ({ page, request }) => {
  await startChat(page, dir("busy-old"), `${mark("e2e-busy-idle")} 空闲的对话`);
  // 第二个对话慢慢回复，回复进行中去项目页换文件夹（不整页刷新）。
  await sendFromHome(page, dir("busy-old"), `${mark("e2e-busy-run")} slow-reply-e2e 正在回复的对话`);
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await expect.poll(async () => Boolean(await replyingSession(mark("e2e-busy-run")))).toBe(true);

  await openProject(page, "busy-old", { spa: true });
  await folderRow(page, dir("busy-old")).getByRole("button", { name: "更换文件夹" }).click();
  await answerPrompt(page, "更换文件夹", dir("busy-new"), "换成这个文件夹");

  const notice = page.getByRole("alert").filter({ hasText: `已添加新文件夹 ${dir("busy-new")}` });
  await expect(notice).toContainText(/个对话已迁过去/);
  await expect(notice).toContainText(/个对话正在回复，没有动/);
  await expect(notice).toContainText("旧文件夹先保留");
  await expect(folderRow(page, dir("busy-old"))).toBeVisible();
  await expect(folderRow(page, dir("busy-new"))).toContainText("主");
  await expect.poll(() => storedCwdOf(request, mark("e2e-busy-idle"))).toBe(dir("busy-new"));
  expect(await storedCwdOf(request, mark("e2e-busy-run"))).toBe(dir("busy-old"));

  // 停掉回复，再对旧文件夹点一次：剩下的对话迁过去，旧文件夹去掉。
  const running = await replyingSession(mark("e2e-busy-run"));
  if (running) await gatewayRpc("session.interrupt", { session_id: running.id });
  await expect.poll(async () => Boolean(await replyingSession(mark("e2e-busy-run"))), { timeout: 30_000 }).toBe(false);

  await folderRow(page, dir("busy-old")).getByRole("button", { name: "更换文件夹" }).click();
  await answerPrompt(page, "更换文件夹", dir("busy-new"), "换成这个文件夹");
  await expect(page.getByRole("status").filter({ hasText: `已换成 ${dir("busy-new")}` })).toBeVisible();
  await expect(folderRow(page, dir("busy-old"))).toHaveCount(0);
  await expect(folderRow(page, dir("busy-new"))).toContainText("主");
  await expect.poll(() => storedCwdOf(request, mark("e2e-busy-run"))).toBe(dir("busy-new"));
  expect(await storedCwdOf(request, mark("e2e-busy-idle"))).toBe(dir("busy-new"));
});
