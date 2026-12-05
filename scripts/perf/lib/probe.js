// In-page performance probe, injected with page.addInitScript before any app
// code runs. Everything here is plain ES2020 that runs in the page; the Node
// side (bench.mjs) only reads window.__perf.
//
// What it records:
//   - longtask entries (main-thread tasks > 50ms)
//   - long-animation-frame entries (Chrome LoAF; blockingDuration)
//   - Event Timing entries >= 16ms (keydown / input / pointer / click)
//   - every requestAnimationFrame timestamp (dropped-frame accounting)
//   - key -> next paint latency for every keydown (rAF + MessageChannel)
//   - loading-indicator episodes in the main area (route Suspense fallback,
//     aria-busy LoadingState, explicit data-skeleton) per frame
//   - text watchers: first time a marker string is visible on screen
(() => {
  if (window.__perf) return;
  const now = () => performance.now();
  const P = {
    longtasks: [],
    loafs: [],
    events: [],
    frames: [],
    keyLatency: [],
    inputs: [],
    loading: [], // [{ start, end }]
    hits: {},
    watchers: [],
  };
  window.__perf = P;

  const observe = (type, opts, fn) => {
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) fn(e);
      }).observe({ type, buffered: true, ...opts });
    } catch {
      /* entry type unsupported */
    }
  };
  observe("longtask", {}, (e) => P.longtasks.push({ s: e.startTime, d: e.duration }));
  observe("long-animation-frame", {}, (e) =>
    P.loafs.push({ s: e.startTime, d: e.duration, b: e.blockingDuration || 0 }),
  );
  observe("event", { durationThreshold: 16 }, (e) =>
    P.events.push({ n: e.name, s: e.startTime, d: e.duration, id: e.interactionId || 0 }),
  );

  // "After next paint": rAF fires before paint; a message posted from the rAF
  // callback runs right after that frame is presented.
  const afterPaint = (cb) => {
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => cb(now());
      ch.port2.postMessage(0);
    });
  };
  P.afterPaint = afterPaint;

  for (const type of ["pointerdown", "click", "keydown"]) {
    window.addEventListener(
      type,
      (e) => {
        P.inputs.push({ type, t: e.timeStamp });
        if (type === "keydown") {
          const t0 = e.timeStamp;
          afterPaint((t1) => P.keyLatency.push({ s: t0, d: t1 - t0 }));
        }
      },
      true,
    );
  }

  // Loading indicators the app actually uses: the route-level Suspense
  // fallback, the shared LoadingState (role=status aria-busy=true), and any
  // explicit skeleton marker. The sidebar/status bar are excluded so a
  // background list refresh doesn't count as a main-area flash.
  const LOADING_SELECTOR = '[data-route-loading], [role="status"][aria-busy="true"], [data-skeleton]';
  const excluded = (el) => !!el.closest("#app-sidebar, [data-perf-ignore-loading]");
  // Plain-text placeholders ("加载中…", "正在加载对话…") count too; they are
  // collected from mutations so the per-frame check stays O(candidates).
  const LOADING_TEXT = /加载中|正在加载/;
  const loadingTextEls = new Set();
  const isShown = (el) =>
    el.checkVisibility ? el.checkVisibility({ checkVisibilityCSS: true }) : el.getClientRects().length > 0;
  const loadingVisible = () => {
    const list = document.querySelectorAll(LOADING_SELECTOR);
    for (const el of list) {
      if (excluded(el)) continue;
      if (isShown(el)) return true;
    }
    for (const el of loadingTextEls) {
      if (!el.isConnected || !LOADING_TEXT.test(el.textContent || "")) {
        loadingTextEls.delete(el);
        continue;
      }
      // Ignore option labels inside closed selects/menus and the sidebar.
      if (excluded(el) || el.closest("option, select, [role=option], [role=menu], [role=listbox]")) continue;
      if (isShown(el)) return true;
    }
    return false;
  };

  const findTextElements = (text) => {
    const out = [];
    if (!document.body) return out;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue && n.nodeValue.includes(text) && n.parentElement) out.push(n.parentElement);
    }
    return out;
  };
  const visible = (el) =>
    el.isConnected &&
    (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : el.getClientRects().length > 0);

  // watchText(marker): records the post-paint time at which an element
  // containing `marker` is first visible. Candidate elements come from a
  // one-off scan plus a MutationObserver, so per-frame cost is O(candidates).
  P.watchText = (text, key = text) => {
    delete P.hits[key];
    const w = { text, key, candidates: new Set(findTextElements(text)), done: false };
    P.watchers.push(w);
    return key;
  };
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      const nodes = r.type === "characterData" ? [r.target] : r.addedNodes;
      for (const node of nodes) {
        const value = node.nodeType === 3 ? node.nodeValue : node.textContent;
        if (!value) continue;
        if (LOADING_TEXT.test(value) && value.length < 2000) {
          if (node.nodeType === 3) {
            if (node.parentElement) loadingTextEls.add(node.parentElement);
          } else {
            for (const el of findWithin(node, LOADING_TEXT)) loadingTextEls.add(el);
          }
        }
        for (const w of P.watchers) {
          if (w.done || !value.includes(w.text)) continue;
          if (node.nodeType === 3) {
            if (node.parentElement) w.candidates.add(node.parentElement);
          } else {
            for (const el of findWithin(node, w.text)) w.candidates.add(el);
          }
        }
      }
    }
  });
  const findWithin = (root, text) => {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const v = n.nodeValue;
      if (v && (typeof text === "string" ? v.includes(text) : text.test(v)) && n.parentElement) out.push(n.parentElement);
    }
    return out;
  };
  const startMo = () => mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  if (document.documentElement) startMo();
  else document.addEventListener("DOMContentLoaded", startMo, { once: true });

  let loadingOpen = null;
  const tick = (t) => {
    P.frames.push(t);
    const isLoading = loadingVisible();
    P.loadingNow = isLoading;
    if (isLoading && !loadingOpen) {
      loadingOpen = { start: t, end: null };
      P.loading.push(loadingOpen);
    } else if (!isLoading && loadingOpen) {
      loadingOpen.end = t;
      P.loadingClearedAt = t;
      loadingOpen = null;
    }
    for (const w of P.watchers) {
      if (w.done) continue;
      for (const el of w.candidates) {
        if (visible(el)) {
          w.done = true;
          afterPaint((t1) => {
            P.hits[w.key] = t1;
          });
          break;
        }
      }
    }
    if (P.watchers.length && P.watchers.every((w) => w.done)) P.watchers = [];
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  P.reset = () => {
    P.longtasks.length = 0;
    P.loafs.length = 0;
    P.events.length = 0;
    P.frames.length = 0;
    P.keyLatency.length = 0;
    P.inputs.length = 0;
    P.loading = loadingOpen ? [loadingOpen] : [];
    P.loadingClearedAt = 0;
    P.hits = {};
    P.watchers = [];
    return now();
  };
  P.now = now;

  const pct = (arr, p) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  };
  const r1 = (v) => Math.round(v * 10) / 10;

  // Aggregate everything that happened in [t0, t1].
  P.summary = (t0, t1 = now()) => {
    const lt = P.longtasks.filter((e) => e.s >= t0 && e.s <= t1);
    const loaf = P.loafs.filter((e) => e.s >= t0 && e.s <= t1);
    const frames = P.frames.filter((t) => t >= t0 && t <= t1);
    const FRAME = 1000 / 60;
    let dropped = 0;
    let maxGap = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const gap = frames[i] - frames[i - 1];
      maxGap = Math.max(maxGap, gap);
      dropped += Math.max(0, Math.round(gap / FRAME) - 1);
    }
    const keys = P.keyLatency.filter((e) => e.s >= t0 && e.s <= t1).map((e) => e.d);
    const evts = P.events.filter((e) => e.s >= t0 && e.s <= t1 && /key|input|pointer|click/.test(e.n));
    const loading = P.loading.filter((e) => (e.end ?? Infinity) >= t0 && e.start <= t1);
    return {
      windowMs: r1(t1 - t0),
      longTaskCount: lt.length,
      longTaskTotalMs: r1(lt.reduce((a, e) => a + e.d, 0)),
      longTaskMaxMs: r1(lt.reduce((a, e) => Math.max(a, e.d), 0)),
      blockingTimeMs: r1(lt.reduce((a, e) => a + Math.max(0, e.d - 50), 0)),
      loafBlockingMs: r1(loaf.reduce((a, e) => a + e.b, 0)),
      loafTotalMs: r1(loaf.reduce((a, e) => a + e.d, 0)),
      frames: frames.length,
      droppedFrames: dropped,
      maxFrameGapMs: r1(maxGap),
      keyToPaintP50Ms: r1(pct(keys, 50)),
      keyToPaintP95Ms: r1(pct(keys, 95)),
      keyToPaintMaxMs: r1(keys.length ? Math.max(...keys) : 0),
      keyCount: keys.length,
      slowEvents: evts.filter((e) => e.d >= 50).length,
      eventMaxMs: r1(evts.reduce((a, e) => Math.max(a, e.d), 0)),
      loadingFlashes: loading.length,
      loadingVisibleMs: r1(loading.reduce((a, e) => a + (Math.min(e.end ?? t1, t1) - Math.max(e.start, t0)), 0)),
    };
  };
})();
