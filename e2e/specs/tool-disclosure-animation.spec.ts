import { expect, test, type Locator, type Page } from "@playwright/test";

// Real-browser frame-by-frame verification of Monoid-exact tool expand/collapse motion
// (AFK-surf/monoid steps_reveal_node + AFK-surf/invar Move k=7.4 / C² turnaround / cuts_softly / press_stays).
// Runs cleanly on both Chromium and WebKit.

const NOW_SEC = Math.floor(Date.now() / 1000);
const SESSION_ID = "tool-disclosure-anim-1";

const MOVE_K = 7.4;
const MOVE_END = 1 - (1 + MOVE_K) * Math.exp(-MOVE_K);

function moveMs(distancePx: number): number {
  const d = Number.isFinite(distancePx) && distancePx > 0 ? distancePx : 0;
  const snapped = Math.round((200 + 7.5 * Math.sqrt(d)) / 50) * 50;
  return Math.max(200, Math.min(500, snapped));
}

function moveAt(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const x = MOVE_K * t;
  return (1 - (1 + x) * Math.exp(-x)) / MOVE_END;
}

const LONG_TERMINAL_OUTPUT = Array.from(
  { length: 28 },
  (_, i) => `[test ${String(i + 1).padStart(2, "0")}/28] PASS monoid-move-motion checkpoint #${i + 1} (0.${(i * 3) % 9}ms)`,
).join("\n");

function buildFixtureMessages() {
  const messages: Array<Record<string, unknown>> = [];
  let id = 1;
  let ts = NOW_SEC - 600;

  // Populate enough upper conversation turns so timeline-scroll has generous scroll height,
  // positioning our target ToolActivity near the bottom of the viewport for press_stays testing.
  for (let turn = 1; turn <= 5; turn += 1) {
    messages.push({
      id: id++,
      session_id: SESSION_ID,
      role: "user",
      content: `历史对话第 ${turn} 轮：请帮我梳理桌面端工具折叠区展开与收起的渲染管线、布局裁切与滚动锚定细节。`,
      timestamp: ts,
    });
    ts += 10;
    messages.push({
      id: id++,
      session_id: SESSION_ID,
      role: "assistant",
      content: [
        `第 ${turn} 轮回复摘要：已核对时间线滚动容器、工具轨迹组件与临界阻尼弹簧参数。`,
        "",
        `- 核心曲线：critically damped Move spring (k = 7.4)，零过冲且第 1 帧即时起步。`,
        `- 距离自适应时长：200ms 到 500ms 按 50ms 整帧步进，展开与收起严格对称。`,
        `- 视觉裁切：24px 动态底部柔边遮罩（cuts_softly），静止展开后自动释放为 height: auto。`,
      ].join("\n"),
      timestamp: ts,
    });
    ts += 20;
  }

  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "user",
    content: "请运行检查命令并汇总工具展开动效验证结果。",
    timestamp: ts,
  });
  ts += 5;

  // Target assistant turn with reasoning + 4 tool calls (including a long terminal output).
  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "assistant",
    reasoning_content:
      "先检查核心动效模块与组件结构，再执行单元测试确认临界阻尼弹簧曲线和逐帧锁步表现。",
    content: "",
    tool_calls: [
      {
        id: "call_read_1",
        type: "function",
        function: {
          name: "read_file",
          arguments: JSON.stringify({ path: "web/src/lib/monoid-move-motion.ts" }),
        },
      },
      {
        id: "call_search_2",
        type: "function",
        function: {
          name: "search_files",
          arguments: JSON.stringify({ query: "evaluateComeWay" }),
        },
      },
      {
        id: "call_term_3",
        type: "function",
        function: {
          name: "terminal",
          arguments: JSON.stringify({
            command: "pnpm --filter @hermes/web exec vitest run src/lib/monoid-move-motion.test.ts",
            workdir: "wt-h237",
          }),
        },
      },
      {
        id: "call_edit_4",
        type: "function",
        function: {
          name: "patch",
          arguments: JSON.stringify({ path: "web/src/components/ui/collapsible.tsx" }),
        },
      },
    ],
    timestamp: ts,
  });
  ts += 2;

  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "tool",
    tool_call_id: "call_read_1",
    tool_name: "read_file",
    content: JSON.stringify({ content: "export const MOVE_K = 7.4;\nexport function moveMs(d: number) { ... }\n" }),
    timestamp: ts++,
  });
  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "tool",
    tool_call_id: "call_search_2",
    tool_name: "search_files",
    content: JSON.stringify({ matches: ["web/src/lib/monoid-move-motion.ts:181", "web/src/components/ui/collapsible.tsx:332"] }),
    timestamp: ts++,
  });
  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "tool",
    tool_call_id: "call_term_3",
    tool_name: "terminal",
    content: JSON.stringify({
      output: LONG_TERMINAL_OUTPUT,
      exit_code: 0,
      error: null,
      elapsed_seconds: 1.24,
    }),
    timestamp: ts++,
  });
  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "tool",
    tool_call_id: "call_edit_4",
    tool_name: "patch",
    content: JSON.stringify({ status: "ok", summary: "Updated Collapsible to Direct-DOM rAF Move spring." }),
    timestamp: ts++,
  });

  messages.push({
    id: id++,
    session_id: SESSION_ID,
    role: "assistant",
    content: "检查完成：4 个工具步骤均已通过，请展开上方工具轨迹验证逐帧动效。",
    timestamp: ts,
  });

  return messages;
}

async function installToolDisclosureFixtures(page: Page) {
  const messages = buildFixtureMessages();

  await page.route("**/api/status**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        version: "1.0.3",
        release_date: "2026-12-27",
        gateway_running: true,
        gateway_state: "running",
        gateway_exit_reason: null,
        gateway_updated_at: null,
        active_sessions: 1,
        capabilities: { artifacts: true, report_export: false },
      },
    });
  });

  await page.route("**/api/version**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: { version: "1.0.3" },
    });
  });

  await page.route("**/api/profiles**", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      json: {
        profiles: [
          {
            name: "default",
            path: "/tmp/hermes-default",
            is_default: true,
            model: "fake-model",
            provider: "custom",
            has_env: true,
            skill_count: 0,
          },
        ],
      },
    });
  });

  await page.route("**/api/sessions**", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());
    const sessionSummary = {
      id: SESSION_ID,
      title: "工具展开动效逐帧验证",
      preview: "请运行检查命令并汇总工具展开动效验证结果。",
      model: "fake-model",
      started_at: NOW_SEC - 600,
      ended_at: NOW_SEC - 10,
      last_active: NOW_SEC - 10,
      message_count: messages.length,
      input_tokens: 420,
      output_tokens: 680,
      estimated_cost_usd: null,
      profile: "default",
    };

    if (url.pathname === "/api/sessions") {
      await route.fulfill({
        contentType: "application/json",
        json: { sessions: [sessionSummary], total: 1, limit: 50, offset: 0 },
      });
      return;
    }
    if (url.pathname === `/api/sessions/${SESSION_ID}`) {
      await route.fulfill({ contentType: "application/json", json: sessionSummary });
      return;
    }
    if (url.pathname === `/api/sessions/${SESSION_ID}/messages`) {
      await route.fulfill({
        contentType: "application/json",
        json: { session_id: SESSION_ID, messages },
      });
      return;
    }
    await route.continue();
  });
}

interface DisclosureFrameSample {
  t: number;
  tFromClick: number;
  state: string | null;
  durationMs: number;
  outerHeight: number;
  inlineHeight: string;
  innerHeight: number | null;
  innerWidth: number | null;
  innerOpacity: number | null;
  chevronProgress: number;
  chevronAngleDeg: number;
  chevronTransitionProperty: string;
  clipping: boolean;
  fadePx: number;
  inert: boolean;
  ariaHidden: string | null;
  triggerTop: number;
  innerPresent: boolean;
}

interface DisclosureCapture {
  initialTriggerTop: number;
  durationMs: number;
  samples: DisclosureFrameSample[];
}

function interpolateHeight(samples: DisclosureFrameSample[], targetMs: number): number {
  if (samples.length === 0) return 0;
  if (targetMs <= samples[0]!.t) return samples[0]!.outerHeight;
  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1]!;
    const curr = samples[i]!;
    if (targetMs <= curr.t) {
      const span = curr.t - prev.t;
      if (span <= 0) return curr.outerHeight;
      const ratio = (targetMs - prev.t) / span;
      return prev.outerHeight + (curr.outerHeight - prev.outerHeight) * ratio;
    }
  }
  return samples[samples.length - 1]!.outerHeight;
}

async function captureDisclosureToggle(
  buttonLocator: Locator,
  expectedSettledState: "open" | "closed",
  maxWaitMs = 750,
): Promise<DisclosureCapture> {
  return await buttonLocator.evaluate(
    async (el, { settledState, timeoutMs }) => {
      const btn = el as HTMLButtonElement;
      const root =
        btn.closest<HTMLElement>("[class*='detailSection']") ??
        btn.closest<HTMLElement>("[data-status]") ??
        btn.parentElement!;
      const chevron = btn.querySelector<SVGElement>('[data-hermes-icon="ctrl-chevron-right"]');

      const parseAngle = (transform: string): number => {
        if (!transform || transform === "none") return 0;
        const m = transform.match(/^matrix\(([^)]+)\)$/);
        if (!m) return 0;
        const parts = m[1]!.split(",").map((v) => Number.parseFloat(v.trim()));
        const a = parts[0] ?? 1;
        const b = parts[1] ?? 0;
        return (Math.atan2(b, a) * 180) / Math.PI;
      };

      const findCollapsible = (): HTMLElement | null => {
        // Pick the direct collapsible belonging to this disclosure root (not an activityErrors sibling).
        const candidates = Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-collapsible]"));
        if (candidates.length === 0) return null;
        return candidates[candidates.length - 1]!;
      };

      const readSample = (t: number, tFromClick: number): DisclosureFrameSample => {
        const col = findCollapsible();
        const inner = col?.firstElementChild as HTMLElement | null;
        const innerCs = inner ? getComputedStyle(inner) : null;
        const colCs = col ? getComputedStyle(col) : null;
        const chevCs = chevron ? getComputedStyle(chevron) : null;
        const rawProgress = chevCs ? chevCs.getPropertyValue("--disclosure-progress").trim() : "0";
        const rawFade = colCs ? colCs.getPropertyValue("--disclosure-fade").trim() : "";

        return {
          t,
          tFromClick,
          state: col ? col.getAttribute("data-state") : "closed",
          durationMs: col ? Number.parseFloat(col.getAttribute("data-duration-ms") ?? "0") || 0 : 0,
          outerHeight: col ? col.getBoundingClientRect().height : 0,
          inlineHeight: col ? col.style.height : "",
          innerHeight: inner ? inner.getBoundingClientRect().height : null,
          innerWidth: inner ? inner.getBoundingClientRect().width : null,
          innerOpacity: innerCs ? Number.parseFloat(innerCs.opacity) : null,
          chevronProgress: Number.parseFloat(rawProgress) || 0,
          chevronAngleDeg: chevCs ? parseAngle(chevCs.transform) : 0,
          chevronTransitionProperty: chevCs ? chevCs.transitionProperty : "",
          clipping: col?.getAttribute("data-clipping") === "true",
          fadePx: Number.parseFloat(rawFade) || 0,
          inert: Boolean(col?.hasAttribute("inert")),
          ariaHidden: col ? col.getAttribute("aria-hidden") : null,
          triggerTop: btn.getBoundingClientRect().top,
          innerPresent: Boolean(inner),
        };
      };

      const initialTriggerTop = btn.getBoundingClientRect().top;
      const samples: DisclosureFrameSample[] = [];
      let detectedDurationMs = 0;
      const expectedTransitionState = settledState === "open" ? "opening" : "closing";

      await new Promise<void>((resolve) => {
        const clickAt = performance.now();
        let commitAt = clickAt;
        let startedSampling = false;
        let settledAt: number | null = null;

        const tick = () => {
          const now = performance.now();
          const elapsed = now - commitAt;
          const elapsedClick = now - clickAt;
          const sample = readSample(elapsed, elapsedClick);
          if (sample.durationMs > 0 && detectedDurationMs === 0) {
            detectedDurationMs = sample.durationMs;
          }
          samples.push(sample);

          if (sample.state === settledState && elapsed >= 30) {
            if (settledAt === null) settledAt = now;
            // Capture 2 extra settled frames to verify zero post-settle ResizeObserver catapult!
            if (now - settledAt >= 48) {
              observer.disconnect();
              resolve();
              return;
            }
          }
          if (elapsedClick >= timeoutMs) {
            observer.disconnect();
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };

        const startLoopIfNeeded = () => {
          if (startedSampling) return;
          const col = findCollapsible();
          const st = col?.getAttribute("data-state");
          if (st === expectedTransitionState || st === settledState) {
            startedSampling = true;
            commitAt = performance.now();
            const initial = readSample(0, commitAt - clickAt);
            if (initial.durationMs > 0) detectedDurationMs = initial.durationMs;
            samples.push(initial);
            // Register AFTER Collapsible's useLayoutEffect registered its rAF tick so every
            // sample reads the exact height written for the current frame right before paint.
            requestAnimationFrame(tick);
          }
        };

        const observer = new MutationObserver(() => {
          startLoopIfNeeded();
        });
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-state"],
        });

        btn.click();
        startLoopIfNeeded();

        // Fallback guard in case state already settled synchronously before observer fired.
        queueMicrotask(() => {
          if (!startedSampling) {
            startedSampling = true;
            commitAt = performance.now();
            samples.push(readSample(0, commitAt - clickAt));
            requestAnimationFrame(tick);
          }
        });
      });

      return { initialTriggerTop, durationMs: detectedDurationMs, samples };
    },
    { settledState: expectedSettledState, timeoutMs: maxWaitMs },
  );
}

test.describe("Tool disclosure Monoid-exact motion parity (Move k=7.4 / lockstep / C² / press_stays)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("verifies all 8 frame-by-frame Monoid motion invariants across L1 group, L2 detail, L3 long output, mid-flight reversal, press_stays, and reduced motion", async ({
    page,
  }, testInfo) => {
    await installToolDisclosureFixtures(page);
    await page.goto(`/tasks/${SESSION_ID}`);

    const l1Selector = 'button[class*="activitySummary"]';
    const l1Button = page.locator(l1Selector).last();
    await expect(l1Button).toBeVisible();

    // Ensure timeline is scrolled all the way to the bottom of the finished conversation.
    const scrollInfo = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-part="timeline-scroll"]');
      if (!scroller) return null;
      scroller.scrollTop = scroller.scrollHeight;
      return {
        scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight,
        scrollTop: scroller.scrollTop,
      };
    });
    expect(scrollInfo).not.toBeNull();
    expect(scrollInfo!.scrollHeight).toBeGreaterThan(scrollInfo!.clientHeight + 150);

    // ─── 1. L1 ToolActivity OPEN & CLOSE symmetry, Move(k=7.4), lockstep chevron, soft-cut, press_stays ───
    const l1Open = await captureDisclosureToggle(l1Button, "open");
    const l1SettledOpen = l1Open.samples.at(-1)!;
    expect(l1SettledOpen.state).toBe("open");
    expect(l1SettledOpen.inlineHeight).toBe("auto");
    expect(l1SettledOpen.clipping).toBe(false);
    expect(l1SettledOpen.innerPresent).toBe(true);
    const l1FullH = l1SettledOpen.outerHeight;
    expect(l1FullH).toBeGreaterThan(80);
    expect(l1Open.durationMs).toBe(moveMs(Math.round(l1FullH)));

    // Invariant #2: Frame-1 instant launch (zero 32ms double-rAF dead wait)
    const firstMovingOpen = l1Open.samples.find((f) => f.outerHeight > 0);
    expect(firstMovingOpen).toBeDefined();
    expect(firstMovingOpen!.tFromClick).toBeLessThanOrEqual(35);
    expect(firstMovingOpen!.state).toBe("opening");

    // Capture L1 CLOSE
    const l1Close = await captureDisclosureToggle(l1Button, "closed");
    const l1SettledClose = l1Close.samples.at(-1)!;
    expect(l1SettledClose.state).toBe("closed");
    expect(l1SettledClose.innerPresent).toBe(false);

    // Invariant #1: 100% symmetric open/close duration
    expect(l1Close.durationMs).toBe(l1Open.durationMs);

    // Invariant #3: Exact Move(k=7.4) spring trajectory & zero overshoot
    for (const f of l1Open.samples) {
      expect(f.outerHeight).toBeGreaterThanOrEqual(0);
      expect(f.outerHeight).toBeLessThanOrEqual(l1FullH + 1);
    }
    for (const f of l1Close.samples) {
      expect(f.outerHeight).toBeGreaterThanOrEqual(0);
      expect(f.outerHeight).toBeLessThanOrEqual(l1FullH + 1);
    }
    let maxCurveErr = 0;
    let maxSymmetryErr = 0;
    for (const u of [0.15, 0.3, 0.5, 0.7]) {
      const probeMs = u * l1Open.durationMs;
      const openProgress = interpolateHeight(l1Open.samples, probeMs) / l1FullH;
      const closeProgress = (l1FullH - interpolateHeight(l1Close.samples, probeMs)) / l1FullH;
      const theoretical = moveAt(u);
      const curveErr = Math.abs(openProgress - theoretical);
      const symErr = Math.abs(closeProgress - openProgress);
      maxCurveErr = Math.max(maxCurveErr, curveErr);
      maxSymmetryErr = Math.max(maxSymmetryErr, symErr);
      expect(curveErr).toBeLessThan(0.08);
      expect(symErr).toBeLessThan(0.08);
    }

    // Invariant #4: Chevron lockstep rotation + zero competing CSS transform transition
    const l1OpenMid = l1Open.samples.filter(
      (f) => f.outerHeight > l1FullH * 0.05 && f.outerHeight < l1FullH * 0.95,
    );
    const l1CloseMid = l1Close.samples.filter(
      (f) => f.outerHeight > l1FullH * 0.05 && f.outerHeight < l1FullH * 0.95,
    );
    expect(l1OpenMid.length).toBeGreaterThanOrEqual(3);
    expect(l1CloseMid.length).toBeGreaterThanOrEqual(3);

    let maxChevronErr = 0;
    for (const f of [...l1OpenMid, ...l1CloseMid]) {
      expect(f.chevronTransitionProperty).not.toContain("transform");
      const chevErr = Math.abs(f.chevronAngleDeg / 90 - f.outerHeight / l1FullH);
      maxChevronErr = Math.max(maxChevronErr, chevErr);
      expect(chevErr).toBeLessThan(0.06);
    }

    // Invariant #5: Zero text reflow + zero opacity fade + dynamic 24px soft cut
    const settledInnerW = l1SettledOpen.innerWidth!;
    for (const f of [...l1OpenMid, ...l1CloseMid]) {
      expect(Math.abs((f.innerWidth ?? 0) - settledInnerW)).toBeLessThan(1.0);
      expect(Math.abs((f.innerHeight ?? 0) - l1FullH)).toBeLessThan(1.5);
      expect(f.innerOpacity).toBe(1);
    }
    const openSoftFrames = l1OpenMid.filter((f) => f.clipping && f.fadePx > 0 && f.fadePx <= 24.5);
    expect(openSoftFrames.length).toBeGreaterThanOrEqual(2);

    // Invariant #6: Deferred unmount during close with inert + aria-hidden
    for (const f of l1Close.samples.filter((s) => s.outerHeight > 5)) {
      expect(f.innerPresent).toBe(true);
      expect(f.inert).toBe(true);
      expect(f.ariaHidden).toBe("true");
    }

    // Invariant #8 (part A): press_stays — trigger header NEVER catapults upward at bottom of finished chat
    for (const f of l1Open.samples) {
      expect(Math.abs(f.triggerTop - l1Open.initialTriggerTop)).toBeLessThanOrEqual(1.5);
    }
    for (const f of l1Close.samples) {
      expect(Math.abs(f.triggerTop - l1Close.initialTriggerTop)).toBeLessThanOrEqual(1.5);
    }

    // ─── 2. L2 ToolRow (terminal) & L3 DetailCodeSection (long output header toggle) ───
    await l1Button.click();
    await expect(page.locator('[class*="activity"] > [data-collapsible][data-state="open"]').last()).toBeVisible();

    // Locate the terminal row button inside the opened L1 group
    const termBtn = page.locator('button[class*="toolRow"]', { hasText: "运行命令" }).last();
    await expect(termBtn).toBeVisible();

    const l2Open = await captureDisclosureToggle(termBtn, "open");
    const l2FullH = l2Open.samples.at(-1)!.outerHeight;
    expect(l2FullH).toBeGreaterThan(250);
    expect(l2Open.durationMs).toBe(moveMs(Math.round(l2FullH)));
    // Taller L2 detail card gets a longer distance-scaled duration than shorter L1 list
    expect(l2Open.durationMs).toBeGreaterThanOrEqual(l1Open.durationMs);
    for (const f of l2Open.samples) {
      expect(Math.abs(f.triggerTop - l2Open.initialTriggerTop)).toBeLessThanOrEqual(1.5);
    }

    // Verify L3 long output toggle sits inside .detailHead (never runs away) with 24px soft cut
    const l3Btn = page.locator('button[class*="detailExpand"]').last();
    await expect(l3Btn).toBeVisible();
    const l3Meta = await l3Btn.evaluate((el) => {
      const head = el.closest('[class*="detailHead"]');
      const section = el.closest('[class*="detailSection"]');
      const col = section?.querySelector<HTMLElement>('[data-collapsible]');
      return {
        inDetailHead: Boolean(head),
        initialState: col?.getAttribute("data-state"),
        initialHeight: col?.getBoundingClientRect().height ?? 0,
        initialClipping: col?.getAttribute("data-clipping") === "true",
        initialFade: Number.parseFloat(col ? getComputedStyle(col).getPropertyValue("--disclosure-fade") : "0"),
      };
    });
    expect(l3Meta.inDetailHead).toBe(true);
    expect(l3Meta.initialState).toBe("closed");
    expect(Math.abs(l3Meta.initialHeight - 240)).toBeLessThan(2);
    expect(l3Meta.initialClipping).toBe(true);
    expect(l3Meta.initialFade).toBeGreaterThan(20);

    const l3Open = await captureDisclosureToggle(l3Btn, "open");
    const l3FullH = l3Open.samples.at(-1)!.outerHeight;
    expect(l3FullH).toBeGreaterThan(400);
    expect(l3Open.durationMs).toBe(moveMs(Math.round(l3FullH - 240)));
    expect(l3Open.samples.at(-1)!.clipping).toBe(false);
    expect(l3Open.samples.at(-1)!.inlineHeight).toBe("auto");
    for (const f of l3Open.samples) {
      expect(Math.abs(f.triggerTop - l3Open.initialTriggerTop)).toBeLessThanOrEqual(1.5);
    }

    const l3Close = await captureDisclosureToggle(l3Btn, "closed");
    expect(l3Close.durationMs).toBe(l3Open.durationMs);
    expect(Math.abs(l3Close.samples.at(-1)!.outerHeight - 240)).toBeLessThan(2);
    expect(l3Close.samples.at(-1)!.clipping).toBe(true);
    for (const f of l3Close.samples) {
      expect(Math.abs(f.triggerTop - l3Close.initialTriggerTop)).toBeLessThanOrEqual(1.5);
    }

    // Close L2 and L1 cleanly before mid-flight reversal test
    const l2Close = await captureDisclosureToggle(termBtn, "closed");
    expect(l2Close.durationMs).toBe(l2Open.durationMs);
    await captureDisclosureToggle(l1Button, "closed");

    // ─── 3. Invariant #7: Mid-flight rapid reversal (C² turnaround + exact DOM node survival) ───
    const reversalMetrics = await page.evaluate(async (selector) => {
      const btn = document.querySelector<HTMLButtonElement>(selector)!;
      const root = btn.closest<HTMLElement>("[data-status]")!;
      const chevron = btn.querySelector<SVGElement>('[data-hermes-icon="ctrl-chevron-right"]')!;
      const getCol = () => {
        const list = Array.from(root.querySelectorAll<HTMLElement>(":scope > [data-collapsible]"));
        return list[list.length - 1] ?? null;
      };
      const parseAngle = (transform: string): number => {
        if (!transform || transform === "none") return 0;
        const m = transform.match(/^matrix\(([^)]+)\)$/);
        if (!m) return 0;
        const parts = m[1]!.split(",").map((v) => Number.parseFloat(v.trim()));
        return (Math.atan2(parts[1] ?? 0, parts[0] ?? 1) * 180) / Math.PI;
      };

      // Part A: Mid-OPEN (~90ms) -> reverse to CLOSE
      const openToCloseFrames: Array<{ t: number; h: number; angle: number; state: string | null }> = [];
      const startA = performance.now();
      btn.click(); // open
      let reversedA = false;
      let heightAtReverseA = 0;
      await new Promise<void>((resolve) => {
        const tick = () => {
          const elapsed = performance.now() - startA;
          const col = getCol();
          const h = col ? col.getBoundingClientRect().height : 0;
          const angle = parseAngle(getComputedStyle(chevron).transform);
          openToCloseFrames.push({ t: elapsed, h, angle, state: col?.getAttribute("data-state") ?? "closed" });
          if (!reversedA && elapsed >= 90) {
            reversedA = true;
            heightAtReverseA = h;
            btn.click(); // reverse to close mid-open
          }
          if (reversedA && !col && elapsed >= 150) {
            resolve();
            return;
          }
          if (elapsed >= 900) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      // Open fully so we can stamp a live DOM token inside before Part B
      btn.click();
      await new Promise<void>((resolve) => {
        const waitOpen = () => {
          if (getCol()?.getAttribute("data-state") === "open") {
            resolve();
            return;
          }
          requestAnimationFrame(waitOpen);
        };
        requestAnimationFrame(waitOpen);
      });
      const detailsNode = root.querySelector<HTMLElement>('[class*="activityDetails"]')!;
      detailsNode.dataset.instanceToken = "alive";

      // Part B: Mid-CLOSE (~90ms) -> reverse back to OPEN (same DOM node must survive!)
      const closeToOpenFrames: Array<{ t: number; h: number; innerPresent: boolean; state: string | null }> = [];
      const startB = performance.now();
      btn.click(); // close
      let reversedB = false;
      await new Promise<void>((resolve) => {
        const tick = () => {
          const elapsed = performance.now() - startB;
          const col = getCol();
          const h = col ? col.getBoundingClientRect().height : 0;
          const innerPresent = Boolean(col?.firstElementChild);
          const state = col?.getAttribute("data-state") ?? "closed";
          closeToOpenFrames.push({ t: elapsed, h, innerPresent, state });
          if (!reversedB && elapsed >= 90) {
            reversedB = true;
            btn.click(); // revive mid-close
          }
          if (reversedB && state === "open" && elapsed >= 180) {
            resolve();
            return;
          }
          if (elapsed >= 950) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      const revivedDetails = root.querySelector<HTMLElement>('[class*="activityDetails"]');
      const revivedCol = getCol();
      return {
        heightAtReverseA,
        openToCloseFrames,
        closeToOpenFrames,
        tokenSurvived: revivedDetails?.dataset.instanceToken === "alive",
        sameDomNode: revivedDetails === detailsNode,
        revivedHeightStyle: revivedCol?.style.height ?? "",
        revivedInert: Boolean(revivedCol?.hasAttribute("inert")),
      };
    }, l1Selector);

    // Part A checks: smooth reversal with no teleport to 0 or fullH, clean final unmount
    expect(reversalMetrics.heightAtReverseA).toBeGreaterThan(20);
    expect(reversalMetrics.heightAtReverseA).toBeLessThan(l1FullH - 5);
    expect(reversalMetrics.openToCloseFrames.at(-1)!.state).toBe("closed");
    const postReverseA = reversalMetrics.openToCloseFrames.filter((f) => f.t >= 90 && f.t <= 140);
    expect(postReverseA.length).toBeGreaterThanOrEqual(2);
    // Must not snap immediately to 0px on click frame
    expect(postReverseA[0]!.h).toBeGreaterThan(15);

    // Part B checks: EXACT SAME DOM node survived mid-close revival with zero unmount flash
    expect(reversalMetrics.tokenSurvived).toBe(true);
    expect(reversalMetrics.sameDomNode).toBe(true);
    expect(reversalMetrics.revivedHeightStyle).toBe("auto");
    expect(reversalMetrics.revivedInert).toBe(false);
    expect(reversalMetrics.closeToOpenFrames.every((f) => f.innerPresent)).toBe(true);

    // ─── 4. Invariant #8 (part B): prefers-reduced-motion synchronous open & unmount ───
    await page.emulateMedia({ reducedMotion: "reduce" });
    await l1Button.click(); // close synchronously
    const reducedClose = await page.evaluate((selector) => {
      const btn = document.querySelector<HTMLButtonElement>(selector)!;
      const root = btn.closest<HTMLElement>("[data-status]")!;
      const col = root.querySelector<HTMLElement>(":scope > [data-collapsible]");
      return { present: Boolean(col) };
    }, l1Selector);
    expect(reducedClose.present).toBe(false);

    await l1Button.click(); // open synchronously
    const reducedOpen = await page.evaluate((selector) => {
      const btn = document.querySelector<HTMLButtonElement>(selector)!;
      const root = btn.closest<HTMLElement>("[data-status]")!;
      const col = root.querySelector<HTMLElement>(":scope > [data-collapsible]");
      return {
        state: col?.getAttribute("data-state") ?? null,
        inlineHeight: col?.style.height ?? "",
      };
    }, l1Selector);
    expect(reducedOpen.state).toBe("open");
    expect(reducedOpen.inlineHeight).toBe("auto");

    // Emit structured summary metrics for gate evidence
    console.log(
      JSON.stringify({
        browser: testInfo.project.name,
        l1: {
          fullH: Number(l1FullH.toFixed(1)),
          openDurMs: l1Open.durationMs,
          closeDurMs: l1Close.durationMs,
          firstMovingFromClickMs: Number(firstMovingOpen!.tFromClick.toFixed(1)),
          maxCurveErr: Number(maxCurveErr.toFixed(4)),
          maxSymmetryErr: Number(maxSymmetryErr.toFixed(4)),
          maxChevronErr: Number(maxChevronErr.toFixed(4)),
          maxTriggerDriftOpen: Number(
            Math.max(...l1Open.samples.map((f) => Math.abs(f.triggerTop - l1Open.initialTriggerTop))).toFixed(2),
          ),
          maxTriggerDriftClose: Number(
            Math.max(...l1Close.samples.map((f) => Math.abs(f.triggerTop - l1Close.initialTriggerTop))).toFixed(2),
          ),
        },
        l2: {
          fullH: Number(l2FullH.toFixed(1)),
          openDurMs: l2Open.durationMs,
          closeDurMs: l2Close.durationMs,
        },
        l3: {
          fullH: Number(l3FullH.toFixed(1)),
          openDurMs: l3Open.durationMs,
          closeDurMs: l3Close.durationMs,
        },
        midFlightReversalNodeSurvived: reversalMetrics.sameDomNode && reversalMetrics.tokenSurvived,
      }),
    );
  });
});
