import { expect, test, type Page } from "@playwright/test";

// 实机浏览器动画对称性验证：
// 1. 打开与收起 PreviewRail 时，外层 shell 的 computed transitionDuration 与 transitionTimingFunction 完全一致
//    （对齐 AFK-surf/monoid Move 临界阻尼弹簧 k=7.4，360–480px 动态分栏宽度下 move_ms=350ms）。
// 2. 打开与收起中途帧几何位移对称，无过冲、无首帧跳变，且内层面板始终锁定当前分栏目标宽度不挤压重排。
// 3. 收起过程不会在 0ms 提前卸载内层内容，仅在过渡完成后卸载。
// 4. 拖拽调宽期间禁用过渡（transitionDuration === "0s"），宽屏切换顺滑，prefers-reduced-motion 立即降级。

const NOW_SEC = Math.floor(Date.now() / 1000);
const SESSION_ID = "rail-anim-symmetry-1";

async function installSessionFixtures(page: Page) {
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
    if (url.pathname === "/api/sessions") {
      await route.fulfill({
        contentType: "application/json",
        json: {
          sessions: [
            {
              id: SESSION_ID,
              title: "右侧边栏动画对称性验证",
              preview: "测试 PreviewRail 开合动画",
              model: "fake-model",
              started_at: NOW_SEC - 120,
              ended_at: NOW_SEC - 60,
              last_active: NOW_SEC - 60,
              message_count: 2,
              input_tokens: 100,
              output_tokens: 160,
              estimated_cost_usd: null,
              profile: "default",
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
        },
      });
      return;
    }

    if (url.pathname === `/api/sessions/${SESSION_ID}`) {
      await route.fulfill({
        contentType: "application/json",
        json: {
          id: SESSION_ID,
          title: "右侧边栏动画对称性验证",
          preview: "测试 PreviewRail 开合动画",
          model: "fake-model",
          started_at: NOW_SEC - 120,
          ended_at: NOW_SEC - 60,
          last_active: NOW_SEC - 60,
          message_count: 2,
          input_tokens: 100,
          output_tokens: 160,
          estimated_cost_usd: null,
          profile: "default",
        },
      });
      return;
    }

    if (url.pathname === `/api/sessions/${SESSION_ID}/messages`) {
      await route.fulfill({
        contentType: "application/json",
        json: {
          session_id: SESSION_ID,
          messages: [
            {
              id: 1,
              session_id: SESSION_ID,
              role: "user",
              content: "请检查右侧边栏的展开与收起动画是否完全对称。",
              timestamp: NOW_SEC - 90,
            },
            {
              id: 2,
              session_id: SESSION_ID,
              role: "assistant",
              content: "已对齐临界阻尼 Move 弹簧曲线与距离自适应时长，开合两端对称。",
              timestamp: NOW_SEC - 60,
            },
          ],
        },
      });
      return;
    }

    await route.continue();
  });
}

interface FrameSample {
  t: number;
  shellWidth: number;
  state: string | null;
  overflow: string;
  innerPresent: boolean;
  innerWidth: number | null;
}

interface CaptureResult {
  duration: string;
  timingFunction: string;
  property: string;
  samples: FrameSample[];
}

function interpolateWidth(samples: FrameSample[], targetMs: number): number {
  if (samples.length === 0) return 0;
  if (targetMs <= samples[0]!.t) return samples[0]!.shellWidth;
  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1]!;
    const curr = samples[i]!;
    if (targetMs <= curr.t) {
      const span = curr.t - prev.t;
      if (span <= 0) return curr.shellWidth;
      const ratio = (targetMs - prev.t) / span;
      return prev.shellWidth + (curr.shellWidth - prev.shellWidth) * ratio;
    }
  }
  return samples[samples.length - 1]!.shellWidth;
}

async function captureRailTransition(
  page: Page,
  expectedTransitionState: "opening" | "closing",
): Promise<CaptureResult> {
  return await page.evaluate(async (expectedState) => {
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="topbar-preview-rail-btn"]');
    const shell = document.querySelector<HTMLElement>('[data-testid="preview-rail-shell"]');
    if (!btn || !shell) throw new Error("Missing preview rail toggle button or shell");

    const samples: FrameSample[] = [];
    const readSample = (t: number): FrameSample => {
      const cs = getComputedStyle(shell);
      const inner = shell.querySelector<HTMLElement>('aside[aria-label="预览面板"]');
      return {
        t,
        shellWidth: shell.getBoundingClientRect().width,
        state: shell.getAttribute("data-state"),
        overflow: cs.overflowX,
        innerPresent: Boolean(inner),
        innerWidth: inner ? inner.getBoundingClientRect().width : null,
      };
    };

    const clickAt = performance.now();
    let start = clickAt;
    let enteredState = false;
    let duration = "";
    let timingFunction = "";
    let property = "";

    // Capture the exact instant React commits the transition state via MutationObserver
    // so open and close timelines share the exact same t = 0 anchor.
    const observer = new MutationObserver(() => {
      if (!enteredState && shell.getAttribute("data-state") === expectedState) {
        enteredState = true;
        start = performance.now();
        const cs = getComputedStyle(shell);
        duration = cs.transitionDuration;
        timingFunction = cs.transitionTimingFunction;
        property = cs.transitionProperty;
        samples.push(readSample(0));
      }
    });
    observer.observe(shell, { attributes: true, attributeFilter: ["data-state"] });

    btn.click();

    await new Promise<void>((resolve) => {
      const tick = () => {
        const now = performance.now();
        if (enteredState) {
          const elapsed = now - start;
          samples.push(readSample(elapsed));
          if (elapsed >= 480) {
            observer.disconnect();
            resolve();
            return;
          }
        } else if (now - clickAt >= 1000) {
          observer.disconnect();
          const cs = getComputedStyle(shell);
          duration = cs.transitionDuration;
          timingFunction = cs.transitionTimingFunction;
          property = cs.transitionProperty;
          samples.push(readSample(now - clickAt));
          resolve();
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    return { duration, timingFunction, property, samples };
  }, expectedTransitionState);
}

test.describe("PreviewRail 展开/收起动画对称性（Monoid Move 对齐）", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("open 与 close 的 computed 过渡参数、内宽锁定、非 0ms 卸载与中途帧位移完全对称", async ({
    page,
  }) => {
    await installSessionFixtures(page);
    await page.goto(`/tasks/${SESSION_ID}`);

    const shell = page.getByTestId("preview-rail-shell");
    await expect(shell).toHaveAttribute("data-state", "closed");
    await expect(page.getByRole("complementary", { name: "预览面板" })).toHaveCount(0);

    // 1. Capture OPEN (0 -> dynamic split default width)
    const openCapture = await captureRailTransition(page, "opening");
    await expect(shell).toHaveAttribute("data-state", "open");
    await expect(page.getByRole("complementary", { name: "预览面板" })).toBeVisible();

    // 2. Capture CLOSE (settled width -> 0px)
    const closeCapture = await captureRailTransition(page, "closing");
    await expect(shell).toHaveAttribute("data-state", "closed");
    await expect(page.getByRole("complementary", { name: "预览面板" })).toHaveCount(0);

    // Settled open state establishes the responsive split target width (360–480px at 1280px viewport).
    const openEnd = openCapture.samples[openCapture.samples.length - 1]!;
    const targetWidth = openEnd.shellWidth;
    expect(targetWidth).toBeGreaterThanOrEqual(320);
    expect(targetWidth).toBeLessThanOrEqual(600);
    expect(openEnd.overflow).toBe("visible");

    // Computed transitionDuration & transitionTimingFunction must match 100% symmetrically.
    const openWidthDur = openCapture.duration.split(",")[0]?.trim();
    const closeWidthDur = closeCapture.duration.split(",")[0]?.trim();
    expect(openWidthDur).toBe("0.35s");
    expect(closeWidthDur).toBe(openWidthDur);

    const openTiming = openCapture.timingFunction;
    const closeTiming = closeCapture.timingFunction;
    expect(openTiming).toContain("linear(");
    expect(closeTiming).toBe(openTiming);

    // Open must produce genuine mid-flight width frames (0 < w < targetWidth) with inner width locked at targetWidth.
    const openMid = openCapture.samples.filter(
      (f) => f.shellWidth > 20 && f.shellWidth < targetWidth - 20,
    );
    expect(openMid.length).toBeGreaterThanOrEqual(3);
    for (const frame of openMid) {
      expect(frame.innerPresent).toBe(true);
      expect(frame.innerWidth).not.toBeNull();
      expect(Math.abs((frame.innerWidth ?? 0) - targetWidth)).toBeLessThan(1.5);
      expect(frame.overflow).toBe("hidden");
    }

    // Close must NOT unmount inner content at 0ms or mid-flight, and must keep inner width locked at targetWidth.
    const closeFirst = closeCapture.samples[0]!;
    expect(closeFirst.innerPresent).toBe(true);
    expect(closeFirst.state).toBe("closing");

    const closeMid = closeCapture.samples.filter(
      (f) => f.shellWidth > 20 && f.shellWidth < targetWidth - 20,
    );
    expect(closeMid.length).toBeGreaterThanOrEqual(3);
    for (const frame of closeMid) {
      expect(frame.innerPresent).toBe(true);
      expect(frame.innerWidth).not.toBeNull();
      expect(Math.abs((frame.innerWidth ?? 0) - targetWidth)).toBeLessThan(1.5);
      expect(frame.overflow).toBe("hidden");
    }

    // Geometric trajectory symmetry: normalized open progress ~= normalized close progress at matched elapsed times.
    for (const probeMs of [80, 140, 200, 260]) {
      const openProgress = interpolateWidth(openCapture.samples, probeMs) / targetWidth;
      const closeProgress =
        (targetWidth - interpolateWidth(closeCapture.samples, probeMs)) / targetWidth;
      expect(Math.abs(openProgress - closeProgress)).toBeLessThan(0.15);
    }

    // Settled closed state unmounts inner panel.
    const closeEnd = closeCapture.samples[closeCapture.samples.length - 1]!;
    expect(closeEnd.shellWidth).toBeLessThan(1);
    expect(closeEnd.innerPresent).toBe(false);
  });

  test("拖拽调宽禁用过渡防滞后，宽屏切换与 prefers-reduced-motion 正常降级", async ({ page }) => {
    await installSessionFixtures(page);
    await page.goto(`/tasks/${SESSION_ID}`);

    const toggleBtn = page.getByTestId("topbar-preview-rail-btn");
    const shell = page.getByTestId("preview-rail-shell");
    await toggleBtn.click();
    await expect(shell).toHaveAttribute("data-state", "open");
    await page.waitForTimeout(420);
    const widthBeforeDrag = await shell.evaluate((el) => el.getBoundingClientRect().width);
    expect(widthBeforeDrag).toBeGreaterThanOrEqual(320);

    // Drag resize handle: transitionDuration must immediately drop to 0s while dragging.
    const handle = page.getByRole("separator", { name: "调整预览面板宽度" });
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await expect(shell).toHaveAttribute("data-resizing", "true");
    const dragDuration = await shell.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(dragDuration).toBe("0s");

    await page.mouse.move(box!.x - 80, box!.y + box!.height / 2);
    await page.mouse.up();
    await expect(shell).not.toHaveAttribute("data-resizing", "true");
    const widthAfterDrag = await shell.evaluate((el) => el.getBoundingClientRect().width);
    expect(widthAfterDrag).toBeGreaterThan(widthBeforeDrag + 50);

    // Wide mode toggle smoothly expands and collapses without conflict with resize state.
    const wideToggle = page.getByTestId("preview-rail-wide-toggle");
    await wideToggle.click();
    await expect(wideToggle).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(450);
    const wideW = await shell.evaluate((el) => el.getBoundingClientRect().width);
    expect(wideW).toBeGreaterThan(widthAfterDrag);

    // prefers-reduced-motion: reduce disables transition and settles immediately on close/open.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reducedDuration = await shell.evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(reducedDuration).toBe("0s");
    await toggleBtn.click();
    await expect(shell).toHaveAttribute("data-state", "closed");
    await expect(page.getByRole("complementary", { name: "预览面板" })).toHaveCount(0);
  });
});
