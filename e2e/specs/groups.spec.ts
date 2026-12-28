import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN } from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// 群聊：/groups 与 /groups/:roomId。对应 QA 用例 GRP-01、02、03、04、08（改群名）、09，
// 以及 GRP-10～13（选中复制、复制按钮、回复沿用话题、成员资料卡）、GRP-19～21（发图、发文件、
// 回答中排队、停止后排队的消息不再回答）。
// e2e 没有起内核消息网关，群由 dashboard 进程自己托管（standalone）。成员回合跑真实 Core，
// 模型是假模型：成员回复 `GROUP-E2E-REPLY <handle>：<去掉 @ 的用户原话>`，不带 @，
// 不会把别人拉进下一轮；原话里带 group-slow-e2e 时慢慢流式回复，留出点“停止”的时间。
// 断言只看页面和内核 groups.list / groups.state / groups.log。

const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
const A = "e2e-grp-a";
const B = "e2e-grp-b";
/** 三位成员：默认档案（群里叫 Hermes，@hermes）和两个新档案。 */
const HANDLES = ["hermes", A, B];
const ROOM_PREFIX = "E2E 群聊";
const roomName = `${ROOM_PREFIX} ${Date.now()}`;
const renamed = `${roomName} 改名`;
let roomId = "";

interface RoomEvent {
  seq: number;
  kind: string;
  actor: { kind?: string; id?: string };
  payload: Record<string, unknown>;
}
interface Room {
  room_id: string;
  name: string;
  members: Array<{ member_id: string; profile: string; handle: string }>;
  disbanded_at?: number | null;
}
interface RoomState {
  room: Room;
  context?: { routing?: string } | null;
  driver_status?: { working: boolean; pending_actions: unknown[]; member_activity: unknown[] } | null;
}

async function listRooms(): Promise<Room[]> {
  return ((await gatewayRpc("groups.list", { limit: 200, offset: 0 })) as { rooms: Room[] }).rooms;
}

async function roomState(): Promise<RoomState> {
  return (await gatewayRpc("groups.state", { room_id: roomId })) as RoomState;
}

async function roomLog(): Promise<RoomEvent[]> {
  return ((await gatewayRpc("groups.log", { room_id: roomId, since_seq: 0, limit: 500 })) as { events: RoomEvent[] })
    .events;
}

/** 内核里这个群没人在回复、没有排队、没有待处理的审批。 */
async function waitRoomIdle(timeout = 45_000) {
  await expect
    .poll(
      async () => {
        const driver = (await roomState()).driver_status;
        return !!driver && !driver.working && driver.member_activity.length === 0 && driver.pending_actions.length === 0;
      },
      { timeout, intervals: [500] },
    )
    .toBe(true);
}

/** 内核日志里，用户最近一条包含 `marker` 的话，以及它之后的事件。 */
async function eventsAfter(marker: string): Promise<{ user: RoomEvent; after: RoomEvent[] }> {
  const events = await roomLog();
  const user = events.filter((event) => event.kind === "message.user" && String(event.payload.text).includes(marker)).at(-1);
  expect(user, `内核日志里没有用户消息 ${marker}`).toBeTruthy();
  return { user: user!, after: events.filter((event) => event.seq > user!.seq) };
}

const memberSpeakers = (events: RoomEvent[]) =>
  events.filter((event) => event.kind === "message.member").map((event) => String(event.actor.id));

const groupInput = (page: Page) => page.getByRole("textbox", { name: "群聊消息" });
/** 时间线里对某句话的成员回复正文（仅匹配消息正文段落，排除引用头 QuoteRefHeader 的回显）。 */
const repliesTo = (page: Page, marker: string) =>
  page
    .getByTestId("group-member-message")
    .locator("p")
    .filter({ hasText: new RegExp(`^GROUP-E2E-REPLY \\S+：${marker}`) });

async function send(page: Page, text: string) {
  await groupInput(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(groupInput(page)).toHaveValue("");
}

/** 成员正在回答时发：按钮是「排队发送」。 */
async function sendQueued(page: Page, text: string) {
  await groupInput(page).fill(text);
  await page.getByRole("button", { name: "排队发送", exact: true }).click();
  await expect(groupInput(page)).toHaveValue("");
}

/** 时间线里自己发的、包含 `marker` 的那条消息。 */
const myMessage = (page: Page, marker: string) => page.getByTestId("group-user-message").filter({ hasText: marker });

// 1×1 的 PNG。
const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

async function deleteProfile(request: APIRequestContext, name: string) {
  await request.delete(`${DASHBOARD_ORIGIN}/api/profiles/${name}`, { headers, timeout: 30_000 }).catch(() => undefined);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  for (const name of [A, B]) await deleteProfile(request, name);
  // 从 default 复制，成员的模型配置就指向假模型。
  for (const name of [A, B]) {
    const created = await request.post(`${DASHBOARD_ORIGIN}/api/profiles`, {
      headers,
      data: { name, clone_from: "default" },
      timeout: 60_000,
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
});

test.afterAll(async ({ request }) => {
  // 中途失败时留下的群先解散，再删成员档案。
  for (const room of await listRooms().catch(() => [] as Room[])) {
    if (room.name.startsWith(ROOM_PREFIX)) {
      await gatewayRpc("groups.disband", { room_id: room.room_id, cancel_id: `e2e-cleanup-${Date.now()}` }).catch(
        () => undefined,
      );
    }
  }
  for (const name of [A, B]) await deleteProfile(request, name);
});

test("新建三人群（全员轮流），不 @ 人时每人按顺序各回复一次", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/groups");
  await expect(page.getByRole("heading", { level: 1, name: "新建协作群聊" })).toBeVisible();

  // GRP-01：切换到「自由组建」模板，选默认、A、B，发言调度模式「全员轮流」。
  await page.getByTestId("group-template-custom").click();
  const form = page.getByTestId("group-launcher-form");
  await form.getByLabel("群聊名称").fill(roomName);
  const members = form.getByRole("group", { name: "参与成员" });
  for (const label of ["Hermes", A, B]) {
    const checkbox = members.getByRole("checkbox", { name: new RegExp(`^(?:选择|取消选择) ${label}$`) });
    if ((await checkbox.getAttribute("aria-checked")) !== "true") {
      await checkbox.click();
    }
    await expect(checkbox).toHaveAttribute("aria-checked", "true");
  }
  await form
    .getByRole("radiogroup", { name: "未 @ 人时的发言调度模式" })
    .getByRole("radio", { name: "全员轮流" })
    .click();
  await form.getByRole("button", { name: "创建群聊", exact: true }).click();

  await expect(page).toHaveURL(/\/groups\/room-[^/]+$/, { timeout: 20_000 });
  roomId = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(roomName);
  await expect(page.getByTestId("group-routing-pill")).toHaveText("全员轮流");
  const chips = page.locator('[aria-label="群成员"] button[data-handle]');
  await expect(chips).toHaveCount(3);
  for (const handle of HANDLES) await expect(page.locator(`[aria-label="群成员"] button[data-handle="${handle}"]`)).toHaveCount(1);

  // 侧栏群聊列表里有这个群。
  await page.goto("/groups");
  const sidebarRow = page.getByTestId("workbench-groups-pane").locator(`[data-room-id="${roomId}"]`);
  await expect(sidebarRow).toBeVisible();
  await expect(sidebarRow).toContainText(roomName);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);

  // 内核：成员和档案一致，回答方式是 everyone。
  const listed = (await listRooms()).find((room) => room.room_id === roomId);
  expect(listed?.name).toBe(roomName);
  expect(listed?.members.map((member) => [member.profile, member.handle])).toEqual([
    ["default", "hermes"],
    [A, A],
    [B, B],
  ]);
  expect((await roomState()).context?.routing ?? "everyone").toBe("everyone");

  // GRP-03：不 @ 人发一句，三个人按成员顺序各回复一次，讨论自然结束、没有暂停。
  await send(page, "group-e2e-everyone");
  await expect(repliesTo(page, "group-e2e-everyone")).toHaveCount(3, { timeout: 60_000 });
  await waitRoomIdle();
  const { after } = await eventsAfter("group-e2e-everyone");
  const speakers = memberSpeakers(after);
  expect([...speakers].sort()).toEqual(["default", A, B].sort());
  const shown = (await repliesTo(page, "group-e2e-everyone").allInnerTexts()).map((text) => text.split(/[ ：]/)[1]);
  const handleOf: Record<string, string> = { default: "hermes", [A]: A, [B]: B };
  expect(shown).toEqual(speakers.map((id) => handleOf[id]));
  const activity = after.filter((event) => event.kind === "room.activity").map((event) => event.payload.status);
  expect(activity).toContain("settled");
  expect(activity).not.toContain("bounded");
  await expect(page.getByTestId("group-paused")).toHaveCount(0);
});

test("@ 某个成员时只有他回复", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await expect(groupInput(page)).toBeEnabled();

  // GRP-02：输入 @e2e-grp，候选里有 A 和 B；选 A，输入框变成“@A …”。
  await groupInput(page).click();
  await groupInput(page).pressSequentially("@e2e-grp");
  const menu = page.getByRole("listbox", { name: "选择要 @ 的成员" });
  await expect(menu.getByRole("option", { name: new RegExp(`@${A}$`) })).toBeVisible();
  await expect(menu.getByRole("option", { name: new RegExp(`@${B}$`) })).toBeVisible();
  await expect(menu.getByRole("option", { name: /@hermes$/ })).toHaveCount(0);
  await menu.getByRole("option", { name: new RegExp(`@${A}$`) }).click();
  await expect(groupInput(page)).toHaveValue(`@${A} `);
  await expect(menu).toBeHidden();
  // 选中后光标在下一帧才挪到 @A 后面，紧接着逐字输入会插错位置；正文直接整句填。
  await send(page, `@${A} group-e2e-mention`);

  await expect(repliesTo(page, "group-e2e-mention")).toHaveCount(1, { timeout: 45_000 });
  await expect(repliesTo(page, "group-e2e-mention")).toHaveText(`GROUP-E2E-REPLY ${A}：group-e2e-mention`);
  await waitRoomIdle();
  await expect(repliesTo(page, "group-e2e-mention")).toHaveCount(1);
  // 内核：这句话之后只有 A 发言。
  const { user, after } = await eventsAfter("group-e2e-mention");
  expect(String(user.payload.text)).toBe(`@${A} group-e2e-mention`);
  expect(memberSpeakers(after)).toEqual([A]);
});

/** 时间线里某条成员消息（整行，含头像和操作；按正文段落匹配以防误命中引用头）。 */
const memberMessage = (page: Page, text: string) =>
  page.getByTestId("group-member-message").filter({ has: page.locator("p", { hasText: text }) });

test("消息文字能选中，「复制」复制原文；「回复」挂引用并沿用那条消息的话题", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await expect(groupInput(page)).toBeEnabled();
  const replyText = `GROUP-E2E-REPLY ${A}：group-e2e-mention`;
  const row = memberMessage(page, replyText);
  await expect(row).toHaveCount(1);

  // GRP-10：成员回复和自己的话都能用鼠标选中。
  const replyLine = repliesTo(page, "group-e2e-mention");
  await expect(replyLine).toHaveCSS("user-select", "text");
  await replyLine.click({ clickCount: 3 });
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toContain(replyText);
  const mine = page.getByTestId("group-user-message").filter({ hasText: "group-e2e-mention" });
  const myText = mine.getByText(`@${A} group-e2e-mention`);
  await myText.click({ clickCount: 3 });
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toContain("group-e2e-mention");

  // GRP-11：「复制」把原文放进剪贴板，按钮短暂显示“已复制”。
  await row.getByRole("button", { name: "复制" }).click();
  await expect(row.getByRole("button", { name: "已复制" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(replyText);
  await mine.getByRole("button", { name: "复制" }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`@${A} group-e2e-mention`);

  // GRP-12：回复 A 的这条：输入框上方出现引用，输入框以 @A 开头；发出去的话接着那条消息的话题。
  await row.getByRole("button", { name: "回复" }).click();
  const chip = page.getByTestId("group-reply-chip");
  await expect(chip).toContainText("回复");
  await expect(chip).toContainText(replyText);
  await expect(groupInput(page)).toHaveValue(`@${A} `);
  await send(page, `@${A} group-e2e-reply`);
  await expect(chip).toHaveCount(0);
  await expect(repliesTo(page, "group-e2e-reply")).toHaveCount(1, { timeout: 45_000 });
  await waitRoomIdle();
  const events = await roomLog();
  const replied = events.find(
    (event) => event.kind === "message.member" && String(event.payload.text) === replyText,
  );
  const { user, after } = await eventsAfter("group-e2e-reply");
  expect(user.payload.thread_id).toBeTruthy();
  expect(user.payload.thread_id).toBe(replied?.payload.thread_id);
  expect(memberSpeakers(after)).toEqual([A]);
});

test("点成员头像弹资料卡：@ 此成员、编辑资料（改头衔后群里跟着变）、发消息", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await expect(groupInput(page)).toBeEnabled();
  const chipA = page.locator(`[aria-label="群成员"] button[data-handle="${A}"]`);

  // GRP-13：点成员栏的 A：弹资料卡，不往输入框里塞 @；卡上「@ 此成员」才 @。
  await chipA.click();
  await expect(groupInput(page)).toHaveValue("");
  const card = page.getByRole("dialog", { name: /资料卡$/ });
  await expect(card).toContainText(`@${A}`);
  await expect(card).toContainText(`档案${A}`);
  await card.getByRole("button", { name: "@ 此成员" }).click();
  await expect(card).toBeHidden();
  await expect(groupInput(page)).toHaveValue(`@${A} `);
  await groupInput(page).fill("");

  // 主档案（Hermes）还不是智能体：资料卡不给「编辑资料」（会把主档案变成智能体），人格、模型照常。
  await page.locator(`[aria-label="群成员"] button[data-handle="hermes"]`).click();
  const mainCard = page.getByRole("dialog", { name: /资料卡$/ });
  await expect(mainCard).toContainText("档案default");
  await expect(mainCard.getByRole("button", { name: "编辑资料" })).toHaveCount(0);
  await expect(mainCard.getByRole("button", { name: "编辑人格" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mainCard).toBeHidden();

  // 时间线里点 A 的头像，同样的资料卡；「编辑资料」打开编辑框。A 还不是智能体，框里说明改头衔的后果。
  const row = memberMessage(page, `GROUP-E2E-REPLY ${A}：group-e2e-mention`);
  await row.getByRole("button", { name: /^查看 .+ 的资料$/ }).click();
  await page.getByRole("dialog", { name: /资料卡$/ }).getByRole("button", { name: "编辑资料" }).click();
  const edit = page.getByRole("dialog", { name: "编辑智能体" });
  await expect(edit).toContainText("还不是智能体");
  const title = "E2E 研究员";
  await edit.getByPlaceholder(A).fill(title);
  await edit.getByRole("button", { name: "保存" }).click();
  await expect(edit).toBeHidden({ timeout: 20_000 });

  // 群里的名字跟着新头衔变：成员栏、时间线都换成新名字，@ 名字不变。
  await expect(chipA).toContainText(title, { timeout: 20_000 });
  await expect(row).toContainText(title);
  await expect(row).toContainText(`@${A}`);

  // 「发消息」打开和 A 的单独对话（A 现在是智能体：它的常驻对话）。
  await chipA.click();
  await page.getByRole("dialog", { name: `${title} 资料卡` }).getByRole("button", { name: "发消息" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/[^?]+\\?profile=${A}$`), { timeout: 30_000 });
});

test("发图片和文件：先存进群再发言，成员真的收到了，消息里显示图片和文件", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await waitRoomIdle();

  // GRP-19：用「添加附件」选一张图和一个文本文件，附件条里列出来。
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await chooser).setFiles([
    { name: "pixel.png", mimeType: "image/png", buffer: PIXEL_PNG },
    { name: "说明.txt", mimeType: "text/plain", buffer: Buffer.from("群聊附件 e2e\n") },
  ]);
  const tray = page.getByTestId("group-attachment-tray");
  await expect(tray).toContainText("pixel.png");
  await expect(tray).toContainText("说明.txt");
  await send(page, `@${A} 看看附件 group-att-e2e`);
  await expect(tray).toBeHidden();

  // 自己的消息里：图片直接显示，文件显示名字和下载按钮。
  const mine = myMessage(page, "group-att-e2e");
  await expect(mine.getByRole("img", { name: "pixel.png" })).toBeVisible({ timeout: 15_000 });
  await expect(mine.getByRole("button", { name: "下载 说明.txt" })).toBeVisible();

  // 点下载：存下来的内容和发出去的文件一样（网页里用 Blob 下载）。
  const downloading = page.waitForEvent("download");
  await mine.getByRole("button", { name: "下载 说明.txt" }).click();
  const saved = await downloading;
  expect(saved.suggestedFilename()).toBe("说明.txt");
  const stream = await saved.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString("utf-8")).toBe("群聊附件 e2e\n");

  // 成员收到了图片（看得到字节数）和文件（提示词里附了文件路径）。
  const reply = repliesTo(page, "看看附件 group-att-e2e");
  await expect(reply).toHaveCount(1, { timeout: 45_000 });
  await expect(reply).toContainText(/看到图片 \d+ 字节/);
  await expect(reply).toContainText("看到 1 个文件");

  // 内核：这条用户消息带着两个附件，类型分别是图片和文件。
  const { user, after } = await eventsAfter("group-att-e2e");
  const attachments = user.payload.attachments as Array<{ kind: string; name: string; size: number }>;
  expect(attachments.map((item) => [item.kind, item.name])).toEqual([["image", "pixel.png"], ["file", "说明.txt"]]);
  expect(attachments[0]!.size).toBe(PIXEL_PNG.length);
  expect(memberSpeakers(after)).toEqual([A]);
  await waitRoomIdle();
});

test("成员回答时发的消息排队：标「排队中」，前面那条答完后接着回答", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await waitRoomIdle();

  // GRP-20：A 慢慢回答第一条时，发第二条给 B：按钮是「排队发送」，消息标「排队中」。
  await send(page, `@${A} 先说这个 group-slow-e2e q1-e2e`);
  await expect(page.getByText("正在回复…").first()).toBeVisible({ timeout: 30_000 });
  await sendQueued(page, `@${B} 排队的问题 q2-e2e`);
  const queued = myMessage(page, "q2-e2e");
  await expect(queued.getByTestId("group-queued")).toBeVisible({ timeout: 10_000 });
  await expect(queued.getByTestId("group-queued")).toContainText("排队中");

  // A 答完第一条，B 接着答第二条，「排队中」消失。
  await expect(repliesTo(page, "排队的问题 q2-e2e")).toHaveCount(1, { timeout: 90_000 });
  await expect(queued.getByTestId("group-queued")).toBeHidden();
  await waitRoomIdle();

  // 内核：第二条的回答排在第一条的回答之后。
  const events = await roomLog();
  const said = events.filter((event) => event.kind === "message.member").map((event) => String(event.payload.text));
  const first = said.findIndex((text) => text.includes("q1-e2e"));
  const second = said.findIndex((text) => text.includes("q2-e2e"));
  expect(first).toBeGreaterThanOrEqual(0);
  expect(second).toBeGreaterThan(first);
});

test("排队时点停止：排着的消息不再回答，可以放回输入框", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await waitRoomIdle();

  // GRP-21：A 慢慢回答时排一条给 B，然后点停止。
  await send(page, `@${A} 讲个长的 group-slow-e2e q3-e2e`);
  await expect(page.getByText("正在回复…").first()).toBeVisible({ timeout: 30_000 });
  await sendQueued(page, `@${B} 停止前排着的 q4-e2e`);
  await expect(myMessage(page, "q4-e2e").getByTestId("group-queued")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByText("已停止讨论", { exact: true }).last()).toBeVisible({ timeout: 30_000 });
  await waitRoomIdle(60_000);

  // 排着的那条标「没人回答」，B 没有回答它；「放回输入框」把原话放回来。
  const dropped = myMessage(page, "q4-e2e").getByTestId("group-unanswered");
  await expect(dropped).toContainText("讨论停止了，这条没人回答");
  await expect(repliesTo(page, "停止前排着的 q4-e2e")).toHaveCount(0);
  await dropped.getByRole("button", { name: "放回输入框" }).click();
  await expect(groupInput(page)).toHaveValue(`@${B} 停止前排着的 q4-e2e`);
  // 接着原来的话题：输入框上方挂着那条消息的引用。
  await expect(page.getByTestId("group-reply-chip")).toContainText("停止前排着的 q4-e2e");
  await page.getByRole("button", { name: "取消回复" }).click();
  await groupInput(page).fill("");
  const { after } = await eventsAfter("q4-e2e");
  expect(memberSpeakers(after)).toEqual([]);
});

test("成员回复过程中点停止，显示“已停止讨论”，之后没人再发言", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);

  // GRP-04：不 @ 人发一句慢回复的话；第一个成员“正在回复…”时点停止。
  await send(page, "group-slow-e2e 写一段长文");
  await expect(page.getByText("正在回复…").first()).toBeVisible({ timeout: 30_000 });
  const stop = page.getByRole("button", { name: "停止", exact: true });
  await expect(stop).toBeVisible();
  await stop.click();

  await expect(page.getByText("已停止讨论", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(stop).toBeHidden({ timeout: 30_000 });
  await waitRoomIdle(60_000);
  await expect(groupInput(page)).toBeEnabled();
  await expect(repliesTo(page, "group-slow-e2e")).toHaveCount(0);

  // 内核：记下了停止请求，进行中的回合被取消，这句话之后没有任何成员发言。
  // 回合取消的记录可能比群空闲晚一点写进日志（本地连跑偶尔遇到），等一会儿再判。
  await expect
    .poll(async () => (await eventsAfter("group-slow-e2e")).after.map((event) => event.kind), {
      timeout: 15_000,
      intervals: [500],
    })
    .toEqual(expect.arrayContaining(["room.stop_requested", "turn.cancelled"]));
  const { after } = await eventsAfter("group-slow-e2e");
  expect(memberSpeakers(after)).toEqual([]);
});

test("群设置里改群名，再解散群", async ({ page }) => {
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);

  // GRP-08（改群名部分）：在右侧协作面板「设置与规则」改群名，页面和内核都换成新名字，时间线有提示。
  const collabToggle = page.getByTestId("group-collab-toggle");
  if ((await collabToggle.getAttribute("aria-pressed")) !== "true") {
    await collabToggle.click();
  }
  const rail = page.getByTestId("group-collab-rail");
  await expect(rail).toBeVisible();
  await rail.getByRole("tab", { name: "设置与规则" }).click();
  await rail.getByLabel("群聊名称").fill(renamed);
  await rail.getByRole("button", { name: "保存群名" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(renamed);
  await expect(page.getByText(`群名改为「${renamed}」`, { exact: true })).toBeVisible();
  await expect.poll(async () => (await listRooms()).find((room) => room.room_id === roomId)?.name).toBe(renamed);

  // GRP-09：解散要确认、写明不能恢复及 90 天保留策略；之后回到列表，列表和内核里都没有这个群。
  await rail.getByRole("button", { name: "解散群聊" }).click();
  const confirm = page.getByRole("dialog", { name: `解散「${renamed}」？` });
  await expect(confirm).toContainText("不能恢复");
  await expect(confirm).toContainText("90 天");
  await confirm.getByRole("button", { name: "解散", exact: true }).click();

  await expect(page).toHaveURL(/\/groups$/);
  await expect(page.getByTestId("workbench-groups-pane").getByText(renamed)).toHaveCount(0);
  await expect.poll(async () => (await listRooms()).some((room) => room.room_id === roomId)).toBe(false);

  // 再打开这个群：找不到，也没有输入框。
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await expect(page.getByText(/找不到这个群/)).toBeVisible();
  await expect(groupInput(page)).toHaveCount(0);
});
