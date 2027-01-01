import { prefersReducedMotion } from "../components/Collapsible";
import { readGraphThemeColors } from "../components/wiki-graph-theme";
import { readAnchors, saveAnchors } from "./galaxy-anchors";
import { filterPages, vertexMask } from "./galaxy-filter";
import { attachInput, hitTest, placeLabels } from "./galaxy-input";
import { clamp, mix, smooth } from "./galaxy-math";
import { GalaxyRenderer } from "./galaxy-renderer";
import { drawScene, type Camera, type Projection, type Signal } from "./galaxy-scene";
import { buildTopology } from "./galaxy-topology";
import {
  adaptGalaxy,
  type GalaxyOptions,
  type LayoutCache,
  type Mode,
  type Page,
  type System,
  type Topology,
} from "./galaxy-types";

const shots = [
  // Seconds, continuous level, azimuth, tilt and zoom.
  [0, 0, -0.29, 0.123, 0.94],
  [4.4, 0, 0.077, -0.07, 1.093],
  [7.4, 0, 0.285, -0.145, 1.17],
  [11, 1, -0.085, 0.042, 1.02],
  [12, 1, 0.035, 0.058, 1.07],
  [15.3, 2, -0.31, -0.09, 1.1],
  [18.65, 2, 0.41, 0.186, 1.35],
  [20.75, 1, 0.27, 0.075, 1.15],
  [22.85, 0, 0.15, 0.046, 1.16],
  [24.93, 1, 0.05, 0.16, 4.1],
  [25.65, 1, -0.056, 0.06, 3.85],
  [28.8, 0, -0.29, 0.123, 0.94],
];
const playDuration = 21100;
const origin: Camera = { u: 0, yaw: 0, pitch: 0, panX: 0, panY: 0, cover: 0, boost: 1 };

export function createGalaxy(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  pool: HTMLElement,
  initial: GalaxyOptions,
) {
  const stage = canvas.parentElement!;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let options = initial;
  let topology: Topology;
  let matches: ReadonlySet<Page> | null = null;
  let cache = readAnchors(initial.graphId);
  let engine: GalaxyRenderer | undefined,
    ready = false,
    failed = false;
  let projection: Projection | undefined;
  let w = 1,
    h = 1,
    top = 88,
    bottom = 108,
    white = !readGraphThemeColors(stage).isDark;
  let root: System, focus: Page | undefined, hover: Page | undefined;
  let mode: Mode = "idle",
    start = 0,
    lastProgress = 0;
  let saved: { camera: Camera; root: System; focus?: Page } | undefined;
  let signals: Signal[] = [];
  const target = { ...origin },
    camera = { ...origin };
  let flight: { u: number; start: number; end: number; duration: number; root: System; focus?: Page }[] = [];
  let raf = 0,
    previous = 0,
    restoreTimer = 0,
    wheelTimer = 0,
    idleTimer = 0;
  let frameCount = 0;
  const baseline = () => (topology.stage === "solar" ? 1 : 0);
  const cancelWheel = () => window.clearTimeout(wheelTimer);
  const cover = () => (options.selectedUid ? Math.min(w * 0.92, 400) : 0);
  const cinema = () => mode === "cinema";
  const resize = () => {
    w = Math.max(1, stage.clientWidth);
    h = Math.max(1, stage.clientHeight);
    const toolbar = stage.querySelector<HTMLElement>(".wk-graph-toolbar");
    const dock = stage.querySelector<HTMLElement>(".wk-bottom-dock");
    const controls = stage.querySelector<HTMLElement>(".wk-galaxy-panel");
    const banner = stage.querySelector<HTMLElement>(".wk-whisper-banner");
    const toolbarEnd = (toolbar?.offsetTop ?? 12) + (toolbar?.offsetHeight ?? 32);
    const controlsTop = toolbarEnd + 8;
    stage.style.setProperty("--wk-galaxy-top", controlsTop + "px");
    top = controlsTop + (controls?.offsetHeight ?? 28) + 8 + (banner?.offsetHeight ?? 0);
    stage.style.setProperty("--wk-galaxy-info", controlsTop + (controls?.offsetHeight ?? 28) + 8 + "px");
    bottom = dock ? dock.offsetHeight + 28 : 104;
    if (!cinema()) target.cover = cover();
    wake();
  };
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : undefined;
  const readTheme = () => {
    white = !readGraphThemeColors(stage).isDark;
    wake();
  };
  const mo = new MutationObserver(readTheme);

  function updateFilter() {
    matches = filterPages(topology, options);
    engine?.filter(vertexMask(topology, matches));
  }

  function notify() {
    const selected = options.selectedUid ? topology.pages.get(options.selectedUid) : undefined;
    options.onDomain(selected?.drift ? "游离星带" : selected?.system.title);
    const domain = target.u > 1.5 && focus?.drift ? "游离星带" : root.title;
    options.onNavigation({
      mode,
      domain:
        target.u >= 0.5 && (root !== topology.home || !baseline() || target.u > 1.5) ? domain : undefined,
      planet: target.u > 1.5 ? focus?.title : undefined,
    });
  }
  function configureLayout(previousOptions?: GalaxyOptions) {
    const reset = previousOptions && options.layoutSeed !== previousOptions.layoutSeed;
    if (reset) cache = { epoch: cache.epoch + 1, anchors: new Map() };
    const next = buildTopology(adaptGalaxy(options), cache);
    // Filtering a graph must not discard the angle of a temporarily hidden star.
    cache = { epoch: cache.epoch, anchors: new Map([...cache.anchors, ...next.cache.anchors]) };
    saveAnchors(options.graphId, cache);
    const oldRoot = root?.uid,
      oldFocus = focus?.uid;
    const newStage = topology?.stage !== next.stage;
    topology = next;
    projection = undefined;
    flight = [];
    root = next.systems.find((s) => s.uid === oldRoot) ?? next.home;
    focus = (oldFocus ? next.pages.get(oldFocus)?.owner : undefined) ?? root.children[0];
    if (newStage || reset || (focus && focus.system !== root)) {
      root = topology.home;
      focus = root.children[0];
      Object.assign(target, origin, { u: baseline(), cover: cover() });
      Object.assign(camera, target);
    }
    engine?.load(next.catalogue);
    updateFilter();
    const selected = options.selectedUid && next.pages.get(options.selectedUid);
    if (selected) fly(selected, false);
    else notify();
  }
  function update(next: GalaxyOptions) {
    const prev = options;
    options = next;
    if (
      next.dataset !== prev.dataset ||
      next.layoutSeed !== prev.layoutSeed ||
      next.activity !== prev.activity ||
      next.journey !== prev.journey
    ) {
      stop();
      configureLayout(prev);
      setHover();
    } else if (next.filterMode !== prev.filterMode || next.matchSet !== prev.matchSet) {
      updateFilter();
      setHover();
    }
    if (next.selectedUid !== prev.selectedUid) {
      if (cinema()) stop();
      target.cover = cover();
      const selected = next.selectedUid && topology.pages.get(next.selectedUid);
      if (selected && (focus !== selected.owner || root !== selected.system || target.u < 1)) fly(selected);
      if (!selected && prev.selectedUid && target.u > 1) fly(root);
      notify();
      setHover();
    }
    if (next.privacyMasked !== prev.privacyMasked) setHover();
    if (next.hasBanner !== prev.hasBanner) resize();
    if (next.cutoffMs !== prev.cutoffMs && next.cutoffMs !== null && mode === "idle" && target.u > baseline())
      fly();
    wake();
  }
  function positions() {
    return options.dataset.nodes.map(({ uid, title, isNorthStar, isHub, degree }) => {
      const p = topology.pages.get(uid)!;
      const small = baseline() && !p.star && p.system === topology.home;
      const x = small ? Math.cos(p.owner.angle) * p.owner.orbit : p.position.x * 480;
      const y = small ? Math.sin(p.owner.angle) * p.owner.orbit : p.position.y * 480;
      return { uid, title, x, y, isNorthStar, isHub, degree };
    });
  }
  function fly(page?: Page, animate = true) {
    cancelWheel();
    flight = [];
    const dest = page?.system ?? topology.home;
    const planet = page && !page.star ? page.owner : dest.children[0];
    const end = page ? (page.star ? 1 : 2) : baseline();
    let from = camera.u,
      when = performance.now();
    function leg(level: number, system: System, body?: Page) {
      const duration = clamp(280 + Math.abs(from - level) * 460, 280, 1280);
      flight.push({ u: from, start: when, end: level, duration, root: system, focus: body });
      from = level;
      when += duration;
    }
    if (root !== dest && from > 0.01 && !baseline()) leg(0, root, focus);
    else if (focus !== planet && from > 1.01) leg(1, root, focus);
    leg(end, dest, planet);
    root = dest;
    focus = planet;
    Object.assign(target, origin, { u: end, cover: cover() });
    if (!animate || prefersReducedMotion()) {
      flight = [];
      Object.assign(camera, target);
    }
    notify();
    wake();
  }
  function choose(p?: Page) {
    stop();
    if (options.cutoffMs !== null) options.onTimeline(100);
    options.onSelect(p?.node ? p.uid : null);
    fly(p);
  }
  function center(uid: string) {
    const page = topology.pages.get(uid);
    if (!page) return;
    stop();
    if (page.createdAt > (options.cutoffMs ?? Infinity)) options.onTimeline(100);
    fly(page);
  }
  function back(domain = false) {
    stop();
    options.onSelect(null);
    fly(domain ? root : undefined);
  }
  function zoom(delta: number, x = w / 2, y = h / 2, immediate = false) {
    exitCinema();
    cancelWheel();
    flight = [];
    setHover();
    const nearest = (star: boolean) =>
      projection?.markers
        .filter((m) => m.page.star === star && m.page.owner === m.page)
        .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0]?.page;
    const prev = target.u;
    if (delta > 0 && prev <= 0.01) {
      root = nearest(true)?.system ?? topology.home;
      focus = root.children[0];
    }
    if (delta > 0 && prev <= 1.003 && prev + delta > 1) {
      const p = nearest(false);
      focus = p?.system === root ? p : root.children[0];
    }
    target.u = clamp(prev + delta, baseline(), focus ? 2 : 1);
    target.panX = target.panY = 0;
    const settle = () => {
      const u = target.u;
      target.u = Math.floor(u) + Number(u % 1 > (delta > 0 ? 0.235 : 0.765));
      if (target.u === 2 && focus?.node) options.onSelect(focus.uid);
      else if (target.u < 2 && options.selectedUid) options.onSelect(null);
      notify();
      wake();
    };
    if (immediate) settle();
    else wheelTimer = window.setTimeout(settle, 168);
    wake();
  }
  function step(now: number, dt: number) {
    if (cinema()) {
      const phase = ((now - start) * 0.001) % 28.8;
      let i = 1;
      while (i < shots.length - 1 && shots[i][0] < phase) i++;
      const [ta, a, y, p, l] = shots[i - 1],
        [tb, b, z, q, k] = shots[i];
      const s = smooth((phase - ta) / (tb - ta));
      Object.assign(camera, origin, {
        u: clamp(mix(a, b, s), baseline(), focus ? 2 : 1),
        yaw: mix(y, z, s),
        pitch: mix(p, q, s),
        boost: mix(l, k, s),
      });
      return true;
    }
    if (mode === "playing") {
      const next = Math.floor(clamp((now - start) / playDuration) * 1000) / 10;
      if (next !== lastProgress) {
        lastProgress = next;
        options.onTimeline(next);
      }
      if (next >= 100) {
        mode = "idle";
        notify();
      }
    }
    if (flight.length) {
      const leg = flight[0],
        t = clamp((now - leg.start) / leg.duration);
      camera.u = mix(leg.u, leg.end, smooth(t));
      if (t >= 1) flight.shift();
    }
    let moving = flight.length > 0;
    const speed = prefersReducedMotion() ? 1 : 1 - Math.exp(-dt * 9);
    for (const key of Object.keys(target) as (keyof Camera)[]) {
      if (key === "u" && flight.length) continue;
      const diff = target[key] - camera[key];
      if (Math.abs(diff) < 0.0001) camera[key] = target[key];
      else {
        camera[key] += diff * speed;
        moving = true;
      }
    }
    return moving;
  }
  function stop() {
    if (mode === "idle") return;
    if (saved) {
      root = saved.root;
      focus = saved.focus;
      Object.assign(camera, saved.camera);
      Object.assign(target, camera);
      saved = undefined;
    }
    mode = "idle";
    notify();
    wake();
  }
  function exitCinema() {
    if (cinema()) stop();
  }
  function showcase() {
    if (cinema()) {
      stop();
      return;
    }
    stop();
    cancelWheel();
    flight = [];
    setHover();
    saved = { camera: { ...target }, root, focus };
    root =
      topology.systems.filter((s) => s.children.length).sort((a, b) => b.mass - a.mass)[0] ?? topology.home;
    focus = root.children.find((p) => p.node?.supersededBlockCount) ?? root.children[0] ?? topology.drift[0];
    start = performance.now();
    mode = "cinema";
    if (options.cutoffMs !== null) options.onTimeline(100);
    notify();
    wake();
  }
  function playback() {
    if (mode === "playing") {
      mode = "paused";
      notify();
      return;
    }
    if (cinema()) stop();
    if (mode !== "paused") {
      options.onSelect(null);
      fly(undefined, false);
      lastProgress = options.timelineProgress >= 100 ? 0 : options.timelineProgress;
      options.onTimeline(lastProgress);
    }
    start = performance.now() - (lastProgress * playDuration) / 100;
    mode = "playing";
    notify();
    wake();
  }
  function seek(value: number) {
    lastProgress = value;
    if (mode === "playing") start = performance.now() - (value * playDuration) / 100;
    options.onTimeline(value);
  }
  function emit(ids: readonly string[], kind: Signal["kind"]) {
    if (kind === "arrival") exitCinema();
    const now = ready ? performance.now() : 0;
    if (prefersReducedMotion() && kind !== "recall") return;
    const unique = [...new Set(ids)].filter((id) => topology.pages.has(id)).slice(0, 32);
    if (kind === "arrival") signals = signals.filter((s) => s.kind !== "arrival");
    unique.forEach((uid, i) =>
      signals.push({ uid, kind, start: now + (prefersReducedMotion() ? 0 : i * 120) }),
    );
    signals = signals.slice(-48);
    wake();
  }
  function skip() {
    signals = signals.filter((s) => s.kind !== "arrival");
    wake();
  }
  function hit(x: number, y: number) {
    return projection ? hitTest(projection, topology, x, y) : undefined;
  }
  function setHover(x?: number, y?: number) {
    const p = x !== undefined && y !== undefined && !cinema() ? hit(x, y) : undefined;
    if (p === hover) return;
    hover = p;
    canvas.style.cursor = p ? "pointer" : "grab";
    options.onHover(
      !options.privacyMasked && p?.node ? { node: p.node, x: Math.min(x!, w - 276), y: y! } : null,
    );
    wake();
  }
  function render(now: number, moving: boolean) {
    if (!ready || !engine) return;
    const dpr = Math.min(window.devicePixelRatio || 1, engine.software && moving ? 1 : 2);
    const width = Math.round(w * dpr),
      height = Math.round(h * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const leg = flight[0];
    projection = drawScene({
      topology,
      options,
      engine,
      camera,
      w,
      h,
      dpr,
      now,
      time: prefersReducedMotion() ? 0 : now * 0.001,
      white,
      signals,
      matches,
      hover,
      root: leg ? leg.root : root,
      focus: leg ? leg.focus : focus,
      cinema: cinema(),
      cache: !moving,
    });
    const hidden = cinema() || options.privacyMasked;
    placeLabels(pool, hidden ? [] : projection.markers, w - camera.cover, h, top, bottom, hover, matches);
    if (frameCount++ === 0) {
      if (gl.getError() !== gl.NO_ERROR) throw Error("星图初始化失败");
      canvas.dataset.renderer = "webgl2";
    }
  }
  function frame(now: number) {
    raf = 0;
    if (!ready || document.hidden || signal.aborted || gl.isContextLost()) return;
    try {
      const moving = step(now, clamp((now - previous) * 0.001, 0.001, 0.16));
      previous = now;
      signals = signals.filter((s) => now - s.start <= 1500);
      render(now, moving);
      if (moving || mode === "playing" || signals.length) wake();
      else if (camera.u > 0.01 && !prefersReducedMotion()) {
        const interval = engine?.software ? 64 : camera.u > 1.5 ? 16 : 32;
        idleTimer = window.setTimeout(wake, interval);
      }
    } catch {
      if (!gl.isContextLost()) fail();
    }
  }
  function wake() {
    if (!ready || signal.aborted || document.hidden) return;
    window.clearTimeout(idleTimer);
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function exportImage(onResult: (ok: boolean) => void) {
    if (!ready || gl.isContextLost()) {
      onResult(false);
      return;
    }
    try {
      // Redraw synchronously before the default framebuffer is discarded.
      render(performance.now(), false);
      canvas.toBlob((blob) => {
        if (signal.aborted) return;
        if (!blob) {
          onResult(false);
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.download = "WanderMemory-星图.png";
        a.href = url;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        onResult(true);
      }, "image/png");
    } catch {
      onResult(false);
    }
  }
  function dispose() {
    if (signal.aborted) return;
    lifetime.abort();
    stage.style.removeProperty("--wk-galaxy-top");
    stage.style.removeProperty("--wk-galaxy-info");
    ro?.disconnect();
    mo.disconnect();
    cancelWheel();
    window.clearTimeout(idleTimer);
    window.clearTimeout(restoreTimer);
    cancelAnimationFrame(raf);
    ready = false;
    engine?.dispose();
    engine = undefined;
  }
  function fail() {
    if (failed || signal.aborted) return;
    failed = true;
    dispose();
    options.onFallback();
  }
  function prepare() {
    let current: GalaxyRenderer | undefined;
    try {
      current = engine = GalaxyRenderer.create(gl);
      current.load(topology.catalogue);
      current.filter(vertexMask(topology, matches));
      if (signal.aborted || current !== engine || gl.isContextLost()) return;
      window.clearTimeout(restoreTimer);
      frameCount = 0;
      // Start queued arrivals only once the first frame can actually be drawn.
      const now = performance.now();
      for (const item of signals) item.start += now;
      ready = true;
      resize();
      wake();
    } catch {
      if (!gl.isContextLost() && current === engine) fail();
    }
  }
  function lost(e: Event) {
    e.preventDefault();
    ready = false;
    signals = [];
    cancelAnimationFrame(raf);
    raf = 0;
    engine?.dispose();
    engine = undefined;
    delete canvas.dataset.renderer;
    window.clearTimeout(restoreTimer);
    restoreTimer = window.setTimeout(fail, 3500);
  }
  try {
    configureLayout();
    const listen = { signal };
    canvas.addEventListener("webglcontextlost", lost, listen);
    canvas.addEventListener("webglcontextrestored", prepare, listen);
    document.addEventListener("visibilitychange", wake, listen);
    window.addEventListener("resize", resize, listen);
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (mode !== "idle") {
          e.preventDefault();
          stop();
          return;
        }
        if (
          options.selectedUid ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        )
          return;
        if (target.u > baseline() || root !== topology.home) back(target.u > 1);
      },
      { signal, capture: true },
    );
    window.matchMedia?.("(prefers-color-scheme: dark)")?.addEventListener?.("change", readTheme, listen);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    ro?.observe(stage);
    for (const el of stage.querySelectorAll(".wk-graph-toolbar,.wk-bottom-dock,.wk-galaxy-panel"))
      ro?.observe(el);
    attachInput(
      canvas,
      {
        target,
        zoom,
        wake,
        hover: setHover,
        interact: () => {
          exitCinema();
          options.onInteract?.();
        },
        pick: (x, y) => {
          const p = hit(x, y);
          if (p) choose(p);
          else if (options.selectedUid) options.onSelect(null);
        },
        open: (x, y) => {
          const p = hit(x, y);
          if (p?.node) options.onOpen(p.uid);
          else if (!p) back(target.u > 1);
        },
      },
      signal,
    );
    pool.addEventListener(
      "click",
      (e) => {
        const uid = (e.target as HTMLElement).dataset.uid;
        if (uid) choose(topology.pages.get(uid) ?? topology.systems.find((s) => s.uid === uid));
      },
      listen,
    );
    if (gl.isContextLost()) restoreTimer = window.setTimeout(fail, 3500);
    else prepare();
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    dispose,
    update,
    positions,
    center,
    back,
    skip,
    playback,
    seek,
    showcase,
    exitCinema,
    exportImage,
    zoomBy: (factor: number) => zoom(factor > 1 ? 1 : -1, w / 2, h / 2, true),
    sonar: (uid: string, color: "ok" | "warn" | "heal" = "ok") => emit([uid], color),
    recall: (ids: readonly string[]) => emit(ids, "recall"),
    arrival: (ids: readonly string[]) => emit(ids, "arrival"),
    sweep: () => emit([...topology.pages.keys()].slice(0, 18), "arrival"),
  };
}
export type GalaxyController = ReturnType<typeof createGalaxy>;
