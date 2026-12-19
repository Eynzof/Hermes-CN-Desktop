import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { DASHBOARD_ORIGIN, DASHBOARD_TOKEN } from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// 群聊：/groups 与 /groups/:roomId。对应 QA 用例 GRP-01、02、03、04、08（改群名）、09。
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
/** 时间线里对某句话的成员回复（按页面顺序）。 */
const repliesTo = (page: Page, marker: string) =>
  page.getByRole("main").getByText(new RegExp(`^GROUP-E2E-REPLY \\S+：${marker}`));

async function send(page: Page, text: string) {
  await groupInput(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(groupInput(page)).toHaveValue("");
}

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

test("新建三人群（每个人都回答），不 @ 人时每人按顺序各回复一次", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/groups");
  await expect(page.getByRole("heading", { level: 1, name: "群聊" })).toBeVisible();
  await page.getByRole("button", { name: "新建群聊" }).first().click();

  // GRP-01：选默认、A、B，回答方式“每个人都回答”。
  const dialog = page.getByRole("dialog", { name: "新建群聊" });
  await dialog.getByLabel("群名").fill(roomName);
  const members = dialog.getByRole("group", { name: "选择成员" });
  await members.getByRole("checkbox", { name: /^Hermes/ }).check();
  await members.getByRole("checkbox", { name: new RegExp(`^${A}`) }).check();
  await members.getByRole("checkbox", { name: new RegExp(`^${B}`) }).check();
  await dialog.getByRole("radio", { name: /每个人都回答/ }).check();
  await dialog.getByRole("button", { name: "建群" }).click();

  await expect(page).toHaveURL(/\/groups\/room-[^/]+$/, { timeout: 20_000 });
  roomId = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(roomName);
  await expect(page.getByText("3 位成员 · 每个人都回答", { exact: true })).toBeVisible();
  const chips = page.locator('[aria-label="群成员"] button');
  await expect(chips).toHaveCount(3);
  for (const handle of HANDLES) await expect(page.locator(`[aria-label="群成员"] button[title="@${handle}"]`)).toHaveCount(1);

  // 群聊列表里有这个群。
  await page.goto("/groups");
  await expect(page.getByRole("main").getByRole("button", { name: new RegExp(roomName) })).toBeVisible();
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
  const { after } = await eventsAfter("group-slow-e2e");
  const kinds = after.map((event) => event.kind);
  expect(kinds).toContain("room.stop_requested");
  expect(kinds).toContain("turn.cancelled");
  expect(memberSpeakers(after)).toEqual([]);
});

test("群设置里改群名，再解散群", async ({ page }) => {
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);

  // GRP-08（改群名部分）：页面和内核都换成新名字，时间线有提示。
  await page.getByRole("button", { name: "群设置" }).click();
  const settings = page.getByRole("dialog", { name: "群设置" });
  await settings.getByLabel("群名").fill(renamed);
  await settings.getByRole("button", { name: "保存" }).click();
  await expect(settings).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(renamed);
  await expect(page.getByText(`群名改为「${renamed}」`, { exact: true })).toBeVisible();
  await expect.poll(async () => (await listRooms()).find((room) => room.room_id === roomId)?.name).toBe(renamed);

  // GRP-09：解散要确认、写明不能恢复；之后回到列表，列表和内核里都没有这个群。
  await page.getByRole("button", { name: "群设置" }).click();
  await page.getByRole("dialog", { name: "群设置" }).getByRole("button", { name: "解散群" }).click();
  const confirm = page.getByRole("dialog", { name: `解散「${renamed}」？` });
  await expect(confirm).toContainText("不能恢复");
  await confirm.getByRole("button", { name: "解散", exact: true }).click();

  await expect(page).toHaveURL(/\/groups$/);
  await expect(page.getByRole("main").getByText(renamed)).toHaveCount(0);
  await expect.poll(async () => (await listRooms()).some((room) => room.room_id === roomId)).toBe(false);

  // 再打开这个群：找不到，也没有输入框。
  await page.goto(`/groups/${encodeURIComponent(roomId)}`);
  await expect(page.getByText(/找不到这个群/)).toBeVisible();
  await expect(groupInput(page)).toHaveCount(0);
});
