import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  DASHBOARD_ORIGIN, DASHBOARD_TOKEN, FAKE_MODEL_BASE, HERMES_HOME, ROUTE_GUARD_G10, RUNTIME_DIR,
} from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
const ledger = new URL("/e2e/chat-requests", FAKE_MODEL_BASE).href;

function unusedRows(path: string) {
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT id FROM sessions WHERE id LIKE 'local-%' AND message_count=0 AND hidden=0 ORDER BY id").all();
  } finally {
    db.close();
  }
}

test.beforeEach(async ({ page }) => {
  test.skip(!ROUTE_GUARD_G10, "requires the isolated canonical authority");
  expect(HERMES_HOME).toBe(resolve(RUNTIME_DIR, "hermes-home"));
  expect(existsSync(resolve(RUNTIME_DIR, "control.json"))).toBe(true);
  const description = await gatewayRpc("runtime.describe", {}, { timeoutMs: 45_000 });
  expect(description.capabilities).toContain("route-guard-v1");
  await page.addInitScript(() => {
    Object.assign(window, { __HERMES_RUNTIME__: {
      nativeGateway: true, currentProfile: "default", connectionMode: "managed",
    } });
  });
});

for (const [owner, first] of [
  ["default", "clarify"], ["default", "approval"], ["work", "approval"], ["review", "clarify"],
] as const) {
  test(`H196 ${owner} ${first}: Home, prompt identity and resumed answers`, async ({ page, request }) => {
    test.setTimeout(120_000);
    const named = owner !== "default";
    const model = named ? "fake-model" : "picked-model";
    const profiles = DASHBOARD_ORIGIN + "/api/profiles";
    if (named) {
      const created = await request.post(profiles, { headers, data: { name: owner, clone_from: "default" } });
      expect(created.ok(), await created.text()).toBeTruthy();
    }
    const requests: { id: string; method: string; params: Record<string, unknown>; time: number }[] = [];
    const events: { type: string; payload: { prompt_id: string; execution_generation: number } }[] = [];
    const replies = new Map<string, string>();
    page.on("websocket", (ws) => {
      // A reload starts another socket with its own w1, w2, ... request IDs.
      const responses = new Map<string, string>();
      ws.on("framesent", ({ payload }) => {
        const frame = JSON.parse(String(payload));
        requests.push({ ...frame, time: Date.now() });
        if (frame.method?.endsWith(".respond")) responses.set(frame.id, frame.params.prompt_id);
      });
      ws.on("framereceived", ({ payload }) => {
        const frame = JSON.parse(String(payload));
        if (frame.method === "event") events.push(frame.params);
        const prompt = responses.get(frame.id);
        if (prompt) replies.set(prompt, frame.result?.status ?? frame.error?.message);
      });
    });
    const calls = (method: string) => requests.filter((frame) => frame.method === method);
    const composer = page.getByRole("textbox", { name: "输入消息" });
    const picker = page.locator('button[data-role="model-picker"] span').first();
    try {
      const home = named ? resolve(HERMES_HOME, "profiles", owner) : HERMES_HOME;
      const path = resolve(home, "state.db");
      const before = unusedRows(path);
      await page.goto("/");
      await expect(composer).toBeVisible();
      if (named) {
        await page.getByRole("button", { name: /新对话发给档案 default/ }).click();
        await page.getByRole("button", { name: owner, exact: true }).click();
      } else {
        await page.evaluate(async ([path, model]) => {
          (await import(path)).rememberLastUsedModel({ model, provider: "custom" });
        }, ["/src/lib/last-used-model.ts", model]);
      }
      await expect(picker).toHaveText(model);
      expect((await request.delete(ledger)).ok()).toBe(true);
      const order = first === "approval" ? ["approval", "clarify"] : ["clarify", "approval"];
      for (const [turn, kind] of order.entries()) {
        const clarify = kind === "clarify";
        await composer.fill(clarify ? "clarify-single-e2e" : "approval-e2e");
        if (turn === 0) {
          expect(calls("session.create")).toHaveLength(0);
          await page.evaluate(() => {
            document.addEventListener("keydown", () => {
              const start = performance.now();
              const observer = new MutationObserver(() => {
                if (!document.querySelector('[data-testid="home-send-departure"]')) return;
                document.documentElement.dataset.departureMs = String(Math.round(performance.now() - start));
                observer.disconnect();
              });
              observer.observe(document.body, { childList: true, subtree: true });
            }, { capture: true, once: true });
          });
        }
        const start = Date.now();
        await composer.press("Enter");
        if (turn === 0) {
          await page.waitForURL(/\/tasks\//);
          const openMs = Date.now() - start;
          const departure = await page.locator("html").getAttribute("data-departure-ms");
          expect(departure).not.toBeNull();
          expect(Number(departure)).toBeLessThan(250);
          await expect.poll(() => calls("prompt.submit").length).toBe(1);
          const submit = calls("prompt.submit")[0];
          expect(submit.params).toMatchObject({ profile: owner, expected_route: expect.stringMatching(/^rt1:/) });
          const create = calls("session.create")[0];
          expect(create.params.profile).toBe(owner);
          expect(create.params).not.toHaveProperty("model");
          expect(create.params).not.toHaveProperty("provider");
          if (!named) {
            const picks = calls("session.mutate").filter((call) => call.params.operation === "model");
            expect(picks).toHaveLength(1);
            expect(picks[0].params.payload).toMatchObject({ model });
            expect(requests.indexOf(picks[0])).toBeLessThan(requests.indexOf(submit));
          }
          console.log("H196", owner, { departureMs: Number(departure), openMs, submitMs: submit.time - start });
        }
        const card = clarify ? page.getByRole("form", { name: "补充信息" }) : page.getByText("需要你确认");
        await expect(card).toBeVisible({ timeout: 30_000 });
        const prompt = events.find((e) => e.type === kind + ".request")?.payload;
        expect(prompt?.execution_generation).toBeGreaterThan(0);
        const sid = calls("prompt.submit")[turn].params.session_id;
        if (turn) {
          await page.reload();
          await expect(card).toBeVisible();
          expect(calls("session.resume").some(({ params }) => params.profile === owner && params.session_id === sid)).toBe(true);
        }
        // Reproduce the unscoped read which used to create a shadow tracker
        // entry. The answer must still carry this card's original generation.
        await page.evaluate(async (path) => {
          const client = (await import(path)).getGatewayClient();
          await client.request("session.usage", { session_id: location.pathname.split("/").at(-1) });
        }, "/src/lib/gateway-client.ts");
        expect(calls("session.stats").at(-1)?.params.profile).toBe(owner);
        if (clarify) {
          await card.getByRole("radio", { name: "Windows" }).check();
          await card.getByRole("button", { name: "提交回答" }).click();
        } else {
          await page.getByRole("button", { name: "拒绝", exact: true }).click();
        }
        await expect.poll(() => replies.get(prompt!.prompt_id)).toBe("resolved");
        expect(calls(kind + ".respond").map((frame) => frame.params)).toEqual([{
          session_id: sid, profile: owner, prompt_id: prompt!.prompt_id,
          execution_generation: prompt!.execution_generation,
          ...(clarify ? { answer: "Windows" } : { choice: "deny" }),
        }]);
        await expect(card).toHaveCount(0);
        await expect(page.getByRole("log").locator('[data-role="assistant"]').last())
          .toContainText(clarify ? "Windows" : "approval-e2e result:");
        await expect.poll(() => events.filter((event) => event.type === "message.complete").length).toBe(turn + 1);
        console.log("H196", owner, kind, turn ? "resume" : "new", "generation", prompt!.execution_generation, "resolved");
      }
      expect(calls("session.create")).toHaveLength(1);
      expect(calls("prompt.submit")).toHaveLength(2);
      const models = (await (await request.get(ledger)).json()).models;
      expect(models.length).toBeGreaterThanOrEqual(4);
      expect([...new Set(models)]).toEqual([model]);
      expect(unusedRows(path)).toEqual(before);
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        expect(db.prepare("SELECT model FROM sessions WHERE id=? AND message_count>0")
          .get(String(calls("prompt.submit")[0].params.session_id))).toMatchObject({ model });
      } finally {
        db.close();
      }
    } finally {
      await page.goto("about:blank");
      if (named) expect.soft((await request.delete(profiles + "/" + owner, { headers })).ok()).toBeTruthy();
    }
  });
}

test("H196 protected model: cancel restores Home, acceptance sends once", async ({ page, request }) => {
  const model = "openai/gpt-5.5-pro"; // cost guard, still routed to the local fake provider
  const calls: string[] = [];
  let cancelledId = "";
  page.on("websocket", (ws) => ws.on("framesent", ({ payload }) => {
    const { method, params } = JSON.parse(String(payload));
    if (method === "session.mutate" && params.operation === "model") {
      calls.push(params.payload.confirm ? "confirm" : "select");
    } else if (method === "session.detach") {
      cancelledId = params.session_id;
      calls.push(method);
    } else if (method === "session.create" || method === "prompt.submit") {
      calls.push(method);
    }
  }));
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await expect(composer).toBeVisible();
  await page.evaluate(async ([path, model]) => {
    (await import(path)).rememberLastUsedModel({ model, provider: "custom" });
  }, ["/src/lib/last-used-model.ts", model]);
  await expect(page.locator('button[data-role="model-picker"] span').first()).toHaveText(model);
  expect((await request.delete(ledger)).ok()).toBe(true);
  await composer.fill("guarded prompt");
  await composer.press("Enter");
  const confirm = page.getByRole("button", { name: "使用此模型" });
  await expect(confirm).toBeVisible();
  await expect(page).not.toHaveURL(/\/tasks\//);
  await expect(page.getByTestId("home-send-departure")).toBeVisible();
  await expect(page.getByText("上一条还在发送，请稍等。")).toHaveCount(0);
  expect(calls).toEqual(["session.create", "select"]);
  await page.getByRole("button", { name: "取消", exact: true }).last().click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("guarded prompt");
  await expect(page.getByTestId("home-send-departure")).toHaveCount(0);
  expect(calls).toEqual(["session.create", "select", "session.detach"]);
  expect(cancelledId).toMatch(/^local-/);
  expect((await (await request.get(ledger)).json()).models).toEqual([]);
  await composer.press("Enter");
  await expect(confirm).toBeVisible();
  await confirm.click();
  await page.waitForURL(/\/tasks\//);
  await expect(page.getByRole("log")).toContainText("PONG");
  expect(calls.slice(3)).toEqual(["session.create", "select", "confirm", "prompt.submit"]);
  expect((await (await request.get(ledger)).json()).models).toEqual([model]);
  await expect(page.getByTestId("workbench-chats-pane").locator(`[data-session-id="${cancelledId}"]`)).toHaveCount(0);
});
