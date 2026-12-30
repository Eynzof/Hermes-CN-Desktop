import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN } from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// 智能体（Bot 模式）：/agents 页、侧栏名册、常驻对话（Bot Chat）。
// 对应 QA 用例 BOT-01、02、03、05、08，以及默认头像（内置团子）。真实 Core + 假模型；断言只看页面和内核
// `profiles.list`，不依赖真实模型。智能体之间传话（message_agent）要内核消息网关，
// e2e 里没有起，不在这里测。

const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
/** 先建成普通档案、再在页面上“设为智能体”的那个。 */
const PEER = "e2e-bot-peer";
/** 一直是普通档案，名册和 @ 补全里都不该有它。 */
const PLAIN = "e2e-bot-plain";
/** 在“新建智能体”对话框里建的。 */
const NEW = "e2e-bot-new";
const NEW_TITLE = "E2E 新智能体";
const BOT_META_KEY = "hermes-bots";
/** 1×1 的 PNG，当上传的头像图片用。 */
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

interface RosterRow {
  name: string;
  has_avatar?: boolean;
  ui_meta?: Record<string, unknown> | null;
  canonical_session?: { id?: string; resolved_id?: string } | null;
}

async function roster(): Promise<RosterRow[]> {
  const result = (await gatewayRpc("profiles.list", { include_sessions: true })) as { profiles: RosterRow[] };
  return result.profiles;
}

async function rosterRow(name: string): Promise<RosterRow | undefined> {
  return (await roster()).find((row) => row.name === name);
}

async function deleteProfile(request: APIRequestContext, name: string) {
  await request.delete(`${DASHBOARD_ORIGIN}/api/profiles/${name}`, { headers, timeout: 30_000 }).catch(() => undefined);
}

/** 会话 id：常驻对话的地址是 /tasks/<id>?profile=<档案>。 */
function sessionIdOf(page: Page): string {
  const match = new URL(page.url()).pathname.match(/^\/tasks\/([^/]+)$/);
  expect(match, page.url()).toBeTruthy();
  return decodeURIComponent(match![1]!);
}

const composer = (page: Page) => page.getByRole("textbox", { name: "输入消息" });
const mentionMenu = (page: Page) => page.getByRole("listbox", { name: "插入引用" });
/** 侧栏的“智能体”一段（`<section aria-label="智能体">`）。 */
const sidebarRoster = (page: Page) => page.getByRole("region", { name: "智能体" });
/** 智能体页正文里，标题为 `heading` 的那一段。 */
const pageSection = (page: Page, heading: string) =>
  page.getByRole("main").locator("section").filter({ has: page.getByRole("heading", { level: 2, name: heading, exact: true }) });
const pageRow = (page: Page, heading: string, name: string) =>
  pageSection(page, heading).locator("li").filter({ hasText: `@${name}` });

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  for (const name of [NEW, PEER, PLAIN]) await deleteProfile(request, name);
  // 从 default 复制，档案的模型配置就指向假模型。
  for (const name of [PEER, PLAIN]) {
    const created = await request.post(`${DASHBOARD_ORIGIN}/api/profiles`, {
      headers,
      data: { name, clone_from: "default" },
      timeout: 60_000,
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
});

// 不留智能体给后面的 spec：有智能体时侧栏多出一段，常驻对话也会多出 message_agent 工具。
test.afterAll(async ({ request }) => {
  for (const name of [NEW, PEER, PLAIN]) await deleteProfile(request, name);
});

test("智能体页列出档案，设为智能体后进名册和侧栏", async ({ page }) => {
  await page.goto("/agents");
  await expect(page.getByRole("heading", { level: 1, name: "智能体" })).toBeVisible();

  // BOT-01：还不是智能体的档案在“其他档案”里，侧栏没有它们。
  await expect(pageRow(page, "其他档案", PEER)).toBeVisible();
  await expect(pageRow(page, "其他档案", PLAIN)).toBeVisible();
  await expect(sidebarRoster(page).getByText(PEER, { exact: true })).toHaveCount(0);

  await pageRow(page, "其他档案", PEER).getByRole("button", { name: "设为智能体" }).click();

  await expect(pageRow(page, "智能体", PEER)).toBeVisible();
  await expect(pageRow(page, "其他档案", PEER)).toHaveCount(0);
  await expect(pageRow(page, "其他档案", PLAIN)).toBeVisible();
  await expect(sidebarRoster(page).getByText(PEER, { exact: true })).toBeVisible();
  await expect(sidebarRoster(page).getByText(PLAIN, { exact: true })).toHaveCount(0);

  // 内核：智能体标记写进了档案的 ui_meta，普通档案没有。
  await expect.poll(async () => typeof (await rosterRow(PEER))?.ui_meta?.[BOT_META_KEY]).toBe("object");
  expect((await rosterRow(PLAIN))?.ui_meta?.[BOT_META_KEY]).toBeUndefined();
});

test("新建智能体：进名册、打开常驻对话、假模型回复、@ 补全只列别的智能体", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/agents");
  await page.getByRole("main").getByRole("button", { name: "新建智能体" }).first().click();

  // BOT-02：名字、头衔、从 default 复制（带上假模型配置），创建后直接进常驻对话。
  const dialog = page.getByRole("dialog", { name: "新建智能体" });
  await dialog.getByPlaceholder("例如 researcher").fill(NEW);
  await dialog.getByPlaceholder("例如 资料研究员").fill(NEW_TITLE);
  await dialog.getByLabel("复制自").selectOption("default");
  await dialog.getByRole("button", { name: "创建并开始对话" }).click();

  await expect(page).toHaveURL(new RegExp(`/tasks/[^?]+\\?profile=${NEW}$`), { timeout: 30_000 });
  // H241 界面解耦：打开常驻对话原地留在「智能体」栏，顶部呈现轻量 Bot 身份条，左二轨保持「智能体」列表并高亮该智能体。
  const botHeader = page.getByTestId("bot-chat-identity-bar");
  await expect(botHeader).toBeVisible();
  await expect(botHeader).toContainText(NEW_TITLE);
  await expect(botHeader).toContainText(`@${NEW}`);
  await expect(botHeader).toContainText("常驻对话");
  await expect(page.locator('[data-rail-item="agents"]')).toHaveAttribute("data-active", "true");
  await expect(page.locator('[data-rail-item="chats"]')).not.toHaveAttribute("data-active", "true");
  await expect(
    page
      .getByTestId("workbench-agents-pane")
      .locator(`[title="和 ${NEW_TITLE} 的常驻对话"]`),
  ).toHaveAttribute("data-active", "true");
  // 切到「对话」栏，智能体常驻会话不得混入普通对话列表；再切回「智能体」原地恢复该常驻对话。
  await page.locator('[data-rail-item="chats"]').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("workbench-chats-pane")).toBeVisible();
  await expect(
    page.getByTestId("workbench-chats-pane").locator('[data-bot-session="true"]'),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("workbench-chats-pane").getByText(NEW_TITLE, { exact: true }),
  ).toHaveCount(0);
  await page.locator('[data-rail-item="agents"]').click();
  await expect(page).toHaveURL(new RegExp(`/tasks/[^?]+\\?profile=${NEW}$`));
  await expect(page.locator('[data-rail-item="agents"]')).toHaveAttribute("data-active", "true");

  // 常驻对话里发一句，假模型照原话回。
  await composer(page).fill("bot-chat-e2e-hello");
  await page.getByRole("button", { name: "发送消息" }).click();
  await expect(page.getByRole("log").locator('[data-role="assistant"]').last()).toContainText("bot-chat-e2e-hello", {
    timeout: 30_000,
  });

  // 内核：新档案是智能体，头衔写在标记里，名册登记了它的常驻对话。
  await expect.poll(async () => {
    const row = await rosterRow(NEW);
    const meta = row?.ui_meta?.[BOT_META_KEY] as { title?: string } | undefined;
    return { title: meta?.title, chat: !!row?.canonical_session?.id };
  }).toEqual({ title: NEW_TITLE, chat: true });
  const canonical = (await rosterRow(NEW))!.canonical_session!;
  const botChatId = canonical.resolved_id || canonical.id!;

  // BOT-05：常驻对话里输入 @，补全列出别的智能体（带“智能体”说明），没有它自己，也没有普通档案。
  await composer(page).fill("@");
  const menu = mentionMenu(page);
  await expect(menu).toBeVisible();
  const peerOption = menu.getByRole("option", { name: new RegExp(`@${PEER}\\b`) });
  await expect(peerOption).toBeVisible();
  await expect(peerOption).toContainText("智能体");
  await expect(menu.getByRole("option", { name: new RegExp(`@${NEW}\\b`) })).toHaveCount(0);
  await expect(menu.getByRole("option", { name: new RegExp(`@${PLAIN}\\b`) })).toHaveCount(0);
  await composer(page).press("Escape");
  await composer(page).fill("");

  // H267：/agents 管理页聚焦管理动作（行内模型选择器 + 人设 + 编辑 + 移出名册），移除与侧栏重复的「对话」「从侧栏隐藏」；
  // 若从侧栏隐藏了某个智能体，管理页保留「在侧栏显示」恢复入口。
  await page.goto("/agents");
  const newRow = pageRow(page, "智能体", NEW);
  await expect(newRow.getByRole("button", { name: "对话", exact: true })).toHaveCount(0);
  await expect(newRow.getByRole("button", { name: "从侧栏隐藏", exact: true })).toHaveCount(0);
  await expect(newRow.getByRole("combobox", { name: "模型" })).toBeVisible();
  await newRow.getByRole("button", { name: "人设", exact: true }).click();
  const rowSoul = page.getByRole("dialog", { name: /编辑人格（SOUL\.md）/ });
  await expect(rowSoul).toContainText(NEW);
  await page.keyboard.press("Escape");
  await expect(rowSoul).toBeHidden();

  // 窄窗（960×680）与桌面窗（1280×800 / 1440×900）下均不得产生横向溢出。
  const prevViewport = page.viewportSize();
  try {
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 960, height: 680 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `viewport ${vp.width}x${vp.height} horizontal overflow`).toBeLessThanOrEqual(1);
    }
  } finally {
    if (prevViewport) await page.setViewportSize(prevViewport);
  }

  // 从侧栏菜单隐藏后，管理页显示「在侧栏显示」恢复入口；点击后回到侧栏。
  const sideRow = sidebarRoster(page).locator(`[title="和 ${NEW_TITLE} 的常驻对话"]`);
  await sideRow.hover();
  await sidebarRoster(page).getByRole("button", { name: `${NEW_TITLE} 的操作`, exact: true }).click();
  await page.getByRole("menuitem", { name: /从侧栏隐藏/ }).click();
  await expect(sidebarRoster(page).getByText(NEW_TITLE, { exact: true })).toHaveCount(0);
  await expect(newRow.getByRole("button", { name: "在侧栏显示", exact: true })).toBeVisible();
  await newRow.getByRole("button", { name: "在侧栏显示", exact: true }).click();
  await expect(newRow.getByRole("button", { name: "在侧栏显示", exact: true })).toHaveCount(0);
  await expect(sidebarRoster(page).getByText(NEW_TITLE, { exact: true })).toBeVisible();

  // BOT-03：从侧栏再次打开，仍是名册登记的那一个常驻对话，前面的对话还在，不会另建。
  await sidebarRoster(page).getByText(NEW_TITLE, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${encodeURIComponent(botChatId)}\\?profile=${NEW}$`));
  expect(sessionIdOf(page)).toBe(botChatId);
  await expect(page.getByRole("log").locator('[data-role="assistant"]').last()).toContainText("bot-chat-e2e-hello");
  const after = (await rosterRow(NEW))!.canonical_session!;
  expect(after.resolved_id || after.id).toBe(botChatId);

  // 常驻对话里点智能体的头像：弹它自己的资料卡（不是主档案的），「编辑人格」编辑的是它的 SOUL.md。
  await page.getByRole("button", { name: `查看 ${NEW_TITLE} 资料` }).last().click();
  const card = page.getByRole("dialog", { name: `${NEW_TITLE} 资料卡` });
  await expect(card).toContainText(`@${NEW}`);
  await expect(card).toContainText(`档案${NEW}`);
  await expect(card.getByRole("button", { name: "更换头像" })).toHaveCount(0);
  await card.getByRole("button", { name: "编辑人格" }).click();
  const soul = page.getByRole("dialog", { name: /编辑人格（SOUL\.md）/ });
  await expect(soul).toContainText(NEW);
  await page.keyboard.press("Escape");
  await expect(soul).toBeHidden();
  await page.getByRole("button", { name: `查看 ${NEW_TITLE} 资料` }).last().click();
  await page.getByRole("dialog", { name: `${NEW_TITLE} 资料卡` }).getByRole("button", { name: "模型设置" }).click();
  await expect(page.getByRole("dialog", { name: /模型/ })).toContainText(NEW);
  await page.keyboard.press("Escape");

  // 普通对话里输入 @，不列智能体。
  await page.goto("/");
  await composer(page).fill("@");
  await expect(mentionMenu(page)).toBeVisible();
  await expect(mentionMenu(page).getByRole("option", { name: new RegExp(`@${PEER}\\b`) })).toHaveCount(0);
});

test("默认头像是内置团子；编辑里挑一个别的团子，侧栏和智能体页跟着换，写进标记", async ({ page }) => {
  await page.goto("/agents");
  // 没上传图片：侧栏和智能体页都是按档案名分到的同一个团子，不再是首字方块。
  const sideAvatar = sidebarRoster(page).locator(`[title="和 ${NEW_TITLE} 的常驻对话"] [data-blob]`);
  const rowAvatar = pageRow(page, "智能体", NEW).locator("[data-blob]");
  await expect(sideAvatar).toHaveAttribute("data-blob", /^blob-\d{2}$/);
  const auto = await sideAvatar.getAttribute("data-blob");
  await expect(rowAvatar).toHaveAttribute("data-blob", auto!);

  await pageRow(page, "智能体", NEW).getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /编辑智能体/ });
  const picker = dialog.getByRole("radiogroup", { name: "内置头像" });
  await expect(picker.getByRole("radio")).toHaveCount(20);
  await expect(dialog.getByRole("radiogroup", { name: "颜色" })).toHaveCount(0);
  const [pick, pickId] = auto === "blob-05" ? ["团子 6", "blob-06"] : ["团子 5", "blob-05"];
  await picker.getByRole("radio", { name: pick, exact: true }).click();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();

  await expect(sideAvatar).toHaveAttribute("data-blob", pickId);
  await expect(rowAvatar).toHaveAttribute("data-blob", pickId);
  await expect.poll(async () => {
    const meta = (await rosterRow(NEW))?.ui_meta?.[BOT_META_KEY] as { blob?: string } | undefined;
    return meta?.blob;
  }).toBe(pickId);
});

test("上传图片后再挑团子：只去掉正在编辑的这个智能体的图片，别的档案的头像不动", async ({ page }) => {
  // 另一个智能体也有上传的头像；主档案的头像状态记下来，最后核对没变。
  await gatewayRpc("profiles.set_asset", { name: PEER, asset: "avatar", data: `data:image/png;base64,${PNG_BASE64}` });
  const mainBefore = (await roster()).find((row) => row.name === "default")?.has_avatar ?? false;

  await page.goto("/agents");
  const editNew = async () => {
    await pageRow(page, "智能体", NEW).getByRole("button", { name: "编辑", exact: true }).click();
    return page.getByRole("dialog", { name: /编辑智能体/ });
  };

  // 给 NEW 上传一张图：侧栏换成图片。
  let dialog = await editNew();
  await dialog.getByLabel("选择头像图片").setInputFiles({ name: "a.png", mimeType: "image/png", buffer: Buffer.from(PNG_BASE64, "base64") });
  await expect(dialog.getByAltText("新头像预览")).toBeVisible();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await rosterRow(NEW))?.has_avatar).toBe(true);
  const sideNew = sidebarRoster(page).locator(`[title="和 ${NEW_TITLE} 的常驻对话"]`);
  await expect(sideNew.locator("img:not([src^='data:image/svg'])")).toHaveCount(1);

  // 再挑一个团子：NEW 的图片去掉，换成团子；PEER 和主档案的头像都还在。
  dialog = await editNew();
  await dialog.getByRole("radiogroup", { name: "内置头像" }).getByRole("radio", { name: "团子 7", exact: true }).click();
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await rosterRow(NEW))?.has_avatar ?? false).toBe(false);
  await expect(sideNew.locator("[data-blob]")).toHaveAttribute("data-blob", "blob-07");
  const after = await roster();
  expect(after.find((row) => row.name === PEER)?.has_avatar).toBe(true);
  expect(after.find((row) => row.name === "default")?.has_avatar ?? false).toBe(mainBefore);
});

test("移出名册后档案还在，重新设为智能体打开的还是原来的常驻对话", async ({ page }) => {
  const before = await rosterRow(NEW);
  const botChatId = before?.canonical_session?.resolved_id || before?.canonical_session?.id;
  expect(botChatId, "上一条用例应已建好常驻对话").toBeTruthy();

  await page.goto("/agents");
  // BOT-08：移出要先确认；之后档案回到“其他档案”，侧栏没有它。
  const row = pageRow(page, "智能体", NEW);
  await row.getByRole("button", { name: "移出名册" }).click();
  await expect(row).toContainText("档案保留");
  await row.getByRole("button", { name: "移出", exact: true }).click();
  await expect(pageRow(page, "其他档案", NEW)).toBeVisible();
  await expect(pageRow(page, "智能体", NEW)).toHaveCount(0);
  await expect(sidebarRoster(page).getByText(NEW_TITLE, { exact: true })).toHaveCount(0);
  await expect.poll(async () => (await rosterRow(NEW))?.ui_meta?.[BOT_META_KEY] ?? null).toBeNull();

  await pageRow(page, "其他档案", NEW).getByRole("button", { name: "设为智能体" }).click();
  await expect(pageRow(page, "智能体", NEW)).toBeVisible();
  // 移出名册会清空 hermes-bots 里的头衔，重新设为智能体后侧栏按档案名显示。
  await expect(sidebarRoster(page).getByText(NEW, { exact: true })).toBeVisible();
  await sidebarRoster(page).getByText(NEW, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${encodeURIComponent(botChatId!)}\\?profile=${NEW}$`));
  await expect(page.getByRole("log").locator('[data-role="assistant"]').last()).toContainText("bot-chat-e2e-hello");
});
