import { mkdirSync, renameSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN, E2E_DIR } from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// 项目文件夹可改（对应真机 QA 用例 PRJ-01…PRJ-08）：
// 改项目文件夹、给没文件夹的项目补一个、对话改工作目录、回复中改目录被拒、
// 把对话移到另一个项目、文件夹被挪走后重新选择。真实 Core + 假模型，
// 浏览器里没有原生选择框，选文件夹走输入路径的对话框 / 目录浏览弹窗。

const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
// 放在仓库的 e2e/.runtime 下（在用户主目录里，目录浏览弹窗能进去）；每轮起后端时会被清掉。
const ROOT = resolve(E2E_DIR, ".runtime", "project-folder-e2e");
// 每条用例（含 --repeat-each / 重试）用自己的一套文件夹和标记，互不干扰。
let runRoot = ROOT;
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
  rmSync(ROOT, { recursive: true, force: true });
});

test.beforeEach(({}, testInfo) => {
  tag = `${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}`;
  runRoot = resolve(ROOT, tag);
  for (const name of ["alpha", "beta", "chat-a", "chat-b", "target", "moving", "gone"]) {
    mkdirSync(dir(name), { recursive: true });
  }
});

test.afterAll(() => {
  rmSync(ROOT, { recursive: true, force: true });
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

/** 在 `folder` 里开一个新对话，发一句话，等假模型回完。 */
async function startChat(page: Page, folder: string, text: string) {
  await page.goto(`/?workspace=${encodeURIComponent(folder)}`);
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page).toHaveURL(/\/tasks\//);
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

/** 浏览器里的目录浏览弹窗：输入路径回车，再点“选择这个文件夹”。 */
async function pickInBrowser(page: Page, folder: string) {
  const picker = page.getByRole("dialog");
  const manual = picker.getByPlaceholder(/粘贴主目录下的路径/);
  await manual.fill(folder);
  await manual.press("Enter");
  await expect(picker.getByText(folder).first()).toBeVisible();
  await picker.getByRole("button", { name: "选择这个文件夹" }).click();
  await expect(picker).toHaveCount(0);
}

async function openProject(page: Page, name: string) {
  await page.goto("/projects");
  await page.getByTestId("project-row").filter({ hasText: name }).first().click();
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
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

test("PRJ-04/05：已有对话改工作目录；回复进行中改目录被拒", async ({ page, request }) => {
  await startChat(page, dir("chat-a"), `${mark("e2e-cwd-change")} 第一句`);
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("chat-a")}`);

  // 空闲时改到 chat-b：内核里的 cwd 跟着变，刷新后输入框显示新目录。
  await workspaceButton(page).click();
  await pickInBrowser(page, dir("chat-b"));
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

test("PRJ-06：把对话移到另一个项目", async ({ page, request }) => {
  // 先有一个带文件夹的目标项目。
  await page.goto("/projects");
  await page.getByRole("button", { name: "新建项目" }).click();
  await answerPrompt(page, "新建项目", "E2E 目标项目", "创建");
  await page.getByRole("region", { name: "项目文件夹" }).getByRole("button", { name: "添加文件夹" }).first().click();
  await answerPrompt(page, "添加文件夹", dir("target"), "添加");

  await startChat(page, dir("chat-a"), `${mark("e2e-move-project")} 要移走的对话`);
  const row = page.locator("aside").getByRole("button").filter({ hasText: mark("e2e-move-project") }).first();
  await expect(row).toBeVisible();
  await row.hover();
  await row.getByRole("button", { name: "对话操作" }).click();
  await page.getByRole("menuitem", { name: /移到项目/ }).click();
  await page.getByRole("menuitem", { name: "E2E 目标项目" }).click();

  await expect(row).toContainText("E2E 目标项目");
  await expect.poll(() => storedCwdOf(request, mark("e2e-move-project"))).toBe(dir("target"));
  // 打开的对话也跟着换了目录，还能接着聊。
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("target")}`);
  await composer(page).fill("移过去以后继续");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(assistantReplies(page).last()).toContainText("移过去以后继续", { timeout: 30_000 });

  await openProject(page, "E2E 目标项目");
  await expect(page.getByRole("main").getByRole("row").filter({ hasText: mark("e2e-move-project") })).toBeVisible();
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
  await expect(folderRow(page, dir("moved")).getByRole("alert")).toHaveCount(0);
  await expect.poll(() => storedCwdOf(request, mark("e2e-relocate"))).toBe(dir("moved"));

  // 旧对话：工作目录是新路径，没有失效提示，能继续聊。
  await page.getByRole("main").getByRole("row").filter({ hasText: mark("e2e-relocate") }).click();
  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("moved")}`);
  await expect(page.getByTestId("session-workspace-missing")).toHaveCount(0);
  await composer(page).fill("挪完以后继续");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(assistantReplies(page).last()).toContainText("挪完以后继续", { timeout: 30_000 });
});

test("PRJ-08：对话里看到“文件夹不存在”，直接重新选择", async ({ page, request }) => {
  await startChat(page, dir("gone"), `${mark("e2e-chat-missing")} 文件夹会被挪走`);
  renameSync(dir("gone"), dir("found"));
  await page.reload();

  const warning = page.getByTestId("session-workspace-missing");
  await expect(warning).toContainText(`文件夹不存在：${dir("gone")}`);
  await expect(page.getByRole("button", { name: /（文件夹不存在）$/ })).toBeVisible();
  await warning.getByRole("button", { name: "重新选择文件夹" }).click();
  await pickInBrowser(page, dir("found"));

  await expect(workspaceButton(page)).toHaveAttribute("aria-label", `更改工作目录，当前：${dir("found")}`);
  await expect(warning).toHaveCount(0);
  await expect.poll(() => storedCwdOf(request, mark("e2e-chat-missing"))).toBe(dir("found"));
  // 文件夹属于自动建的项目 gone：项目也换成了新路径。
  await page.goto("/projects");
  await expect(page.getByTestId("project-row").filter({ hasText: "gone" }).first()).not.toContainText("文件夹不存在");
});
