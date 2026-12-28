import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, expect } from "@playwright/test";
import {
  DASHBOARD_ORIGIN, DASHBOARD_TOKEN, FAKE_MODEL_BASE, HERMES_HOME, RUNTIME_DIR, ROUTE_GUARD_G10,
} from "../harness/config.mjs";
import { gatewayRpc } from "../harness/gateway-rpc.mjs";

// Run with H192_REQUIRE_ROUTE_GUARD=1 and the P-209 checkout in HERMES_CORE_DIR:
// pnpm --filter @hermes/e2e exec playwright test route-guard-g10.spec.ts
const headers = { "X-Hermes-Session-Token": DASHBOARD_TOKEN };
const bots = ["chief", "archivist", "cfo", "researcher", "memo"];
const requests = new URL("/e2e/chat-requests", FAKE_MODEL_BASE).href;
const provider = "custom:strata";
const profileHome = (name: string) => resolve(HERMES_HOME, "profiles", name);

function configure(name: string, model: string) {
  writeFileSync(resolve(profileHome(name), "config.yaml"), JSON.stringify({
    model: { provider, default: model, base_url: FAKE_MODEL_BASE, api_mode: "chat_completions",
      context_length: 200000, max_tokens: 256 },
    providers: { strata: { name: "Strata", base_url: FAKE_MODEL_BASE,
      api_key: "e2e-test-key", api_mode: "chat_completions" } },
    auxiliary: { title_generation: { enabled: false } },
    memory: { memory_enabled: false, user_profile_enabled: false },
    compression: { enabled: false },
  }));
}

// Reproduce both legacy projections from Core P-209 test_session_route_guard.
// Only the old row disagrees with the following-profile policy. Core must
// validate and adopt the saved pick itself on opening each Bot Chat.
function seedLegacyPick(name: string, id: string, original: string, pick: string) {
  const db = new DatabaseSync(resolve(profileHome(name), "state.db"));
  try {
    const after = name === "chief";
    const row = {
      model: pick, provider: "strata", base_url: FAKE_MODEL_BASE, api_mode: "chat_completions",
      follow_profile_config: true, bot_name: name,
      composer_override_profile: { model: original, provider },
      gateway_runtime: { model: after ? original : "one-shot", provider: "custom" },
    };
    const result = db.prepare("UPDATE sessions SET model=?, model_config=? WHERE id=? AND title='Bot Chat'")
      .run(after ? original : pick, JSON.stringify(row), id);
    expect(result.changes).toBe(1);
  } finally {
    db.close();
  }
}

test("G10 default → chief, drift recovery, five legacy Bot Chats and structured model switch", async ({ page, request }) => {
  test.setTimeout(240_000);
  // Standard web-e2e runs the legacy dashboard pool on runtime-v1.0.3-cn.14.
  test.skip(!ROUTE_GUARD_G10, "needs the canonical G10 harness");
  const { capabilities } = await gatewayRpc("runtime.describe", {}, { timeoutMs: 45_000 });
  expect(capabilities).toContain("route-guard-v1");
  // Refuse to seed profiles outside our own Playwright harness.
  const control = JSON.parse(readFileSync(resolve(RUNTIME_DIR, "control.json"), "utf8"));
  expect(HERMES_HOME).toBe(resolve(RUNTIME_DIR, "hermes-home"));
  const active = async () => (await (await request.get(DASHBOARD_ORIGIN + "/api/profiles/active", { headers })).json()).current;
  expect(await active()).toBe("default");
  const created: string[] = [];
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const picker = page.locator('button[data-role="model-picker"]');
  const label = picker.locator("span").first();
  const send = page.getByRole("button", { name: "发送消息" });
  const banner = page.getByTestId("route-mismatch-banner");
  const submits: { profile: string; expected_route: string; session_id: string }[] = [];
  const refusals: number[] = [];
  const switches: string[] = [];
  const events: string[] = [];
  page.on("websocket", (ws) => {
    const ids = new Set<string>();
    ws.on("framesent", ({ payload }) => {
      const frame = JSON.parse(String(payload));
      if (frame.method === "prompt.submit") {
        submits.push(frame.params);
        ids.add(frame.id);
      }
      if (frame.method === "session.mutate" && frame.params.operation === "model") {
        switches.push(frame.params.payload.model);
      }
    });
    ws.on("framereceived", ({ payload }) => {
      const frame = JSON.parse(String(payload));
      if (ids.has(frame.id) && frame.error?.data?.reason === "route_mismatch") refusals.push(frame.error.code);
      if (frame.method === "event") events.push(frame.params.type);
    });
  });
  const ledger = async () => (await request.get(requests)).json();
  async function roundTrip(owner: string, model: string, marker: string, recovery = false) {
    await expect(label).toHaveText(model);
    const displayed = await label.innerText();
    // Soft switching can leave /api/profiles/active on default while the
    // renderer changed. Read the same Jotai store as the Desktop top bar.
    const activeProfile = await page.evaluate(async (path) => (await import(path)).launchProfile(),
      "/src/lib/session-profile.ts");
    expect(activeProfile).toBe("default");
    expect((await request.delete(requests)).ok()).toBe(true);
    const before = submits.length;
    events.length = 0;
    if (recovery) {
      await page.getByTestId("route-mismatch-actual-btn").click();
    } else {
      await composer.fill(marker);
      await send.click();
    }
    await expect(page.getByRole("log").locator('[data-role="assistant"]').last()).toContainText(marker, { timeout: 30_000 });
    await expect.poll(() => events).toContain("message.complete");
    expect(events).toEqual(expect.arrayContaining(["message.start", "message.delta", "message.complete"]));
    expect(submits).toHaveLength(before + 1);
    expect(submits.at(-1)?.profile ?? "default").toBe(owner);
    expect(submits.at(-1)?.expected_route).toMatch(/^rt1:[a-f0-9]{32}$/);
    const received = await ledger();
    expect(received.models).toEqual([displayed]);
    await expect(banner).toHaveCount(0);
    await expect(composer).toHaveValue("");
    console.log("G10", marker, "active=" + activeProfile, "owner=" + owner, "label=" + displayed, "model=" + received.last_model);
  }
  try {
    for (const name of bots) {
      const response = await request.post(DASHBOARD_ORIGIN + "/api/profiles", {
        headers, data: { name, clone_from: "default" }, timeout: 60_000,
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      created.push(name);
      configure(name, name + "-default");
      const saved = await gatewayRpc("profiles.configure", {
        name, ui_meta: { "hermes-bots": { title: name } }, ui_meta_expected_revisions: { "hermes-bots": 0 },
      });
      expect(saved.applied.ui_meta).toBe(true);
    }
    await page.addInitScript(() => {
      Object.assign(window, { __HERMES_RUNTIME__: { nativeGateway: true, currentProfile: "default" } });
    });
    await page.goto("/");
    await roundTrip("default", "fake-model", "g10-home");
    await page.goto("/agents");
    await page.getByRole("region", { name: "智能体" }).getByText("chief", { exact: true }).click({ timeout: 15_000 });
    await expect(page.getByTestId("bot-chat-identity-bar")).toContainText("@chief");
    await roundTrip("chief", "chief-default", "g10-new");
    const chiefId = submits.at(-1)!.session_id;
    await roundTrip("chief", "chief-default", "g10-existing");

    expect((await request.delete(requests)).ok()).toBe(true);
    const draft = "g10-recover";
    await composer.fill(draft);
    configure("chief", "chief-drift");
    await send.click();
    await expect(banner).toBeVisible();
    await expect(composer).toHaveValue(draft);
    expect(refusals).toEqual([4009]);
    expect((await ledger()).count).toBe(0);
    console.log("G10 drift code=4009 requests=0 draft=preserved");
    await roundTrip("chief", "chief-drift", draft, true);

    // Detach the UI before changing legacy rows and cold-opening the profiles.
    await page.goto("about:blank");
    const ids = new Map<string, string>();
    for (const name of bots) {
      const id = name === "chief" ? chiefId : (await gatewayRpc("session.create", {
        source: "gui", profile: name, title: "Bot Chat", hidden: true, follow_profile_config: true,
      })).session_id;
      ids.set(name, id);
      seedLegacyPick(name, id, name === "chief" ? "chief-drift" : name + "-default", name + "-picked");
    }
    const restart = await request.post(control.url + "/restart", { timeout: 45_000 });
    expect(restart.ok(), await restart.text()).toBe(true);
    await page.goto("/");
    for (const name of bots) {
      await page.getByTestId("workbench-chats-pane")
        .locator('[data-bot-session="true"][data-agent-name="' + name + '"]').click({ timeout: 15_000 });
      await expect(page.getByTestId("bot-chat-identity-bar")).toContainText("@" + name);
      await expect(page).toHaveURL(new RegExp("/tasks/" + ids.get(name) + "[?]profile=" + name));
      await roundTrip(name, name + "-picked", "g10-legacy-" + name);
      expect(await active()).toBe("default");
      if (name === "chief") {
        await picker.click();
        await page.getByRole("option", { name: /^切换到 .* 的 fake-model$/ }).first().click({ timeout: 15_000 });
        await roundTrip(name, "fake-model", "g10-switched");
        expect(switches).toEqual(["fake-model"]);
      }
    }
  } finally {
    await page.goto("about:blank");
    for (const name of created) {
      const removed = await request.delete(DASHBOARD_ORIGIN + "/api/profiles/" + name, { headers });
      expect.soft(removed.ok(), "cleanup of " + name).toBe(true);
    }
  }
});
