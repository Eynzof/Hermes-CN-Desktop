import { expect, test, type Page } from "@playwright/test";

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
  state: string | undefined;
  chatWidth: number;
  innerWidth: number | null;
  shellWidth: number;
  visible: number;
  progress: number | null;
}

// Measure real layout and the moving left edge independently. Anchor t=0 to
// React's commit, then sample until the animation has settled and painted.
async function captureSlide(page: Page, phase: "opening" | "closing") {
  return page.evaluate(async (phase) => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="topbar-preview-rail-btn"]');
    const shell = document.querySelector<HTMLElement>('[data-testid="preview-rail-shell"]');
    const chat = document.querySelector<HTMLElement>('[data-part="chat-column"]');
    if (!button || !shell || !chat) throw new Error("Missing preview rail or chat column");
    const host = shell.parentElement!;
    const before = chat.getBoundingClientRect().width;
    const samples: FrameSample[] = [];
    let start = performance.now();
    let duration = 0;
    let easing = "";
    let position = "";
    let frames: number[] = [];
    let animation: Animation | undefined;
    const sample = (t: number) => {
      const rail = shell.querySelector("aside")?.getBoundingClientRect();
      samples.push({
        t,
        state: shell.dataset.state,
        chatWidth: chat.getBoundingClientRect().width,
        shellWidth: shell.getBoundingClientRect().width,
        innerWidth: rail?.width ?? null,
        visible: rail ? host.getBoundingClientRect().right - rail.left : 0,
        progress: animation?.effect?.getComputedTiming().progress ?? null,
      });
    };
    const observer = new MutationObserver(() => {
      if (shell.dataset.state !== phase || samples.length) return;
      start = performance.now();
      position = getComputedStyle(shell).position;
      animation = shell.querySelector("aside")?.getAnimations()[0];
      const effect = animation?.effect as KeyframeEffect | undefined;
      duration = Number(effect?.getTiming().duration);
      easing = effect?.getTiming().easing ?? "";
      frames = effect?.getKeyframes().map((key) => new DOMMatrix(String(key.transform)).m41) ?? [];
      sample(0);
    });
    observer.observe(shell, { attributes: true, attributeFilter: ["data-state"] });
    button.click();
    const endState = phase === "opening" ? "open" : "closed";
    while (performance.now() - start < 1500) {
      await new Promise(requestAnimationFrame);
      if (samples.length) sample(performance.now() - start);
      if (shell.dataset.state === endState) {
        await new Promise(requestAnimationFrame);
        sample(performance.now() - start);
        break;
      }
    }
    observer.disconnect();
    return { before, duration, easing, position, frames, samples };
  }, phase);
}

// Opt in locally for the WKWebView engine. CI only installs Chromium.
if (process.env.E2E_RAIL_WEBKIT === "1") test.use({ browserName: "webkit", permissions: [] });

test.describe("PreviewRail 展开与收起", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const overlay of [false, true]) {
    test(overlay ? "浮层滑动时聊天列宽度不变" : "分栏开合只改变一次布局，面板可见边缘对称滑动", async ({
      page, browserName,
    }) => {
      // Mobile (<768px) hides the rail. Keep its desktop host under the
      // 721px split threshold even with only the 72px navigation rail.
      if (overlay) await page.setViewportSize({ width: 780, height: 800 });
      await installSessionFixtures(page);
      await page.goto(`/tasks/${SESSION_ID}`);
      const shell = page.getByTestId("preview-rail-shell");
      await expect(shell).toHaveAttribute("data-state", "closed");
      if (overlay) await expect(shell).toHaveAttribute("data-overlay", "true");
      const open = await captureSlide(page, "opening");
      await expect(shell).toHaveAttribute("data-state", "open");
      const close = await captureSlide(page, "closing");
      await expect(shell).toHaveAttribute("data-state", "closed");

      const width = open.samples.at(-1)!.shellWidth;
      expect(width).toBeGreaterThanOrEqual(320);
      expect(open.position).toBe(overlay ? "absolute" : "relative");
      expect(close.position).toBe("absolute");
      expect(open.duration).toBe(350);
      expect(close.duration).toBe(open.duration);
      expect(open.frames).toHaveLength(29);
      expect(close.frames).toHaveLength(open.frames.length);
      for (let i = 0; i < open.frames.length; i++) {
        expect(open.frames[i] + close.frames[i]).toBeCloseTo(width, 2);
      }
      const splitWidth = open.before - (overlay ? 0 : width);
      expect(close.before).toBeCloseTo(splitWidth, 1);
      for (const [phase, capture] of [["opening", open], ["closing", close]] as const) {
        const opening = phase === "opening";
        const { samples } = capture;
        expect(capture.easing).toBe("linear");
        expect(samples[0].state).toBe(phase);
        expect(samples[0].innerWidth).toBeCloseTo(width, 2);
        expect(samples.at(-1)!.state).toBe(opening ? "open" : "closed");
        expect(samples.at(-1)!.innerWidth).toBe(opening ? width : null);
        expect(samples.at(-1)!.shellWidth).toBe(opening ? width : 0);
        const widths = [...new Set(samples.map((f) => f.chatWidth))];
        const gaps = samples.slice(1).map((f, i) => f.t - samples[i].t).sort((a, b) => a - b);
        console.log(browserName, phase, { overlay, before: capture.before, widths,
          frames: samples.length, p95: gaps[Math.ceil(gaps.length * 0.95) - 1],
          over20ms: gaps.filter((d) => d > 20).length });
        // From the first commit through unmount there is only the final chat width.
        expect(widths).toHaveLength(1);
        expect(widths[0]).toBeCloseTo(opening ? splitWidth : open.before, 1);
        const mid = samples.filter((f) => f.visible > 2 && f.visible < width - 2);
        expect(mid.length).toBeGreaterThanOrEqual(1);
        for (const frame of samples) {
          if (frame.state !== phase) continue;
          // WebKit returns sub-millipixel roundoff for translated DOMRects.
          expect(frame.innerWidth).toBeCloseTo(width, 2);
          expect(frame.shellWidth).toBe(width);
          expect(frame.visible).toBeGreaterThanOrEqual(-0.5);
          expect(frame.visible).toBeLessThanOrEqual(width + 0.5);
        }
        // Match geometry against the animation clock, with extra headroom for headless CI jitter.
        for (const frame of mid) {
          expect(frame.progress).not.toBeNull();
          const x = 7.4 * frame.progress!;
          const expected = (1 - (1 + x) * Math.exp(-x)) / (1 - 8.4 * Math.exp(-7.4));
          const progress = opening ? frame.visible / width : 1 - frame.visible / width;
          expect(Math.abs(progress - expected)).toBeLessThan(0.15);
        }
      }
      await expect(shell.locator("aside")).toHaveCount(0);
    });
  }

  test("中途反向从当前可见边缘继续，剩余距离决定时长", async ({ page }) => {
    await installSessionFixtures(page);
    await page.goto(`/tasks/${SESSION_ID}`);
    const shell = page.getByTestId("preview-rail-shell");
    await expect(shell).toHaveAttribute("data-state", "closed");
    const result = await shell.evaluate(async (el) => {
      const button = document.querySelector<HTMLButtonElement>('[data-testid="topbar-preview-rail-btn"]')!;
      button.click();
      await new Promise(requestAnimationFrame);
      const panel = el.querySelector("aside")!;
      const width = panel.offsetWidth;
      const opening = panel.getAnimations()[0];
      const duration = Number(opening.effect!.getTiming().duration);
      // Seek to a known mid-flight position even on a busy CI worker.
      opening.pause();
      opening.currentTime = duration * 0.2;
      const liveX = new DOMMatrix(getComputedStyle(panel).transform).m41;
      button.click();
      await new Promise(requestAnimationFrame);
      const closing = panel.getAnimations()[0].effect as KeyframeEffect;
      return {
        samePanel: panel === el.querySelector("aside"),
        liveX,
        width,
        startX: new DOMMatrix(String(closing.getKeyframes()[0].transform)).m41,
        duration: Number(closing.getTiming().duration),
        expectedDuration: duration * (width - liveX) / width,
      };
    });
    expect(result.samePanel).toBe(true);
    expect(result.liveX).toBeGreaterThan(0);
    expect(result.liveX).toBeLessThan(result.width);
    expect(result.startX).toBeCloseTo(result.liveX, 1);
    expect(result.duration).toBeCloseTo(result.expectedDuration, 1);
    await expect(shell).toHaveAttribute("data-state", "closed");
    await expect(shell.locator("aside")).toHaveCount(0);
  });

  test("拖拽调宽禁用过渡防滞后，宽屏切换与 prefers-reduced-motion 正常降级", async ({ page }) => {
    await installSessionFixtures(page);
    await page.goto(`/tasks/${SESSION_ID}`);

    const toggleBtn = page.getByTestId("topbar-preview-rail-btn");
    const shell = page.getByTestId("preview-rail-shell");
    await toggleBtn.click();
    await expect(shell).toHaveAttribute("data-state", "open");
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
    await expect.poll(() => shell.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(widthBeforeDrag + 50);
    const savedWidth = () => page.evaluate(() => localStorage.getItem("hermes:preview-rail:width"));
    expect(await savedWidth()).toBeNull();
    await page.mouse.up();
    await expect(shell).not.toHaveAttribute("data-resizing", "true");
    const widthAfterDrag = await shell.evaluate((el) => el.getBoundingClientRect().width);
    expect(widthAfterDrag).toBeGreaterThan(widthBeforeDrag + 50);
    expect(await savedWidth()).toBe(String(widthAfterDrag));

    // Wide mode applies the final width in the click commit.
    const wideToggle = page.getByTestId("preview-rail-wide-toggle");
    await wideToggle.click();
    await expect(wideToggle).toHaveAttribute("aria-pressed", "true");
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
