import { clamp, mix, polar, smooth, turn } from "./galaxy-math";
import { visiblePrefix } from "./galaxy-topology";
import {
  DAY,
  type GalaxyOptions,
  type Page,
  type Point,
  type RGB,
  type System,
  type Topology,
} from "./galaxy-types";
import type { Disk, Frame, GalaxyRenderer, Planet, World } from "./galaxy-renderer";

export interface Camera {
  u: number;
  yaw: number;
  pitch: number;
  panX: number;
  panY: number;
  cover: number;
  boost: number;
}
export interface Marker extends World {
  page: Page;
  planet?: Planet;
}
export interface Signal {
  uid: string;
  start: number;
  kind: "ok" | "warn" | "heal" | "recall" | "arrival";
}
export interface Scene {
  topology: Topology;
  root: System;
  focus?: Page;
  hover?: Page;
  engine: GalaxyRenderer;
  options: GalaxyOptions;
  camera: Camera;
  w: number;
  h: number;
  dpr: number;
  white: boolean;
  now: number;
  time: number;
  signals: Signal[];
  matches: ReadonlySet<Page> | null;
  cinema: boolean;
  cache: boolean;
}
export interface Projection {
  markers: Marker[];
  disk: Disk;
}

const { cos, sin, sqrt, min, max, hypot } = Math;
const ice: RGB = [0.81, 0.878, 1],
  amber: RGB = [1, 0.69, 0.225],
  pale: RGB = [0.15, 0.25, 0.4],
  blue: RGB = [0.38, 0.71, 1];

// The CPU and GLSL use the same column-major basis, including during a flight.
function axesOf(yaw: number, pitch: number, angle: number) {
  const c = cos(yaw),
    s = sin(yaw),
    b = cos(pitch),
    v = sin(pitch),
    a = cos(angle),
    d = sin(angle);
  return new Float32Array([
    a * c - d * s * b,
    d * c + a * s * b,
    s * v,
    -a * s - d * c * b,
    -d * s + a * c * b,
    c * v,
    d * v,
    -a * v,
    b,
  ]);
}
function transform(m: Float32Array, p: Point) {
  const { x, y, z } = p;
  return {
    x: m[0] * x + m[3] * y + m[6] * z,
    y: m[1] * x + m[4] * y + m[7] * z,
    z: m[2] * x + m[5] * y + m[8] * z,
  };
}
export function project(disk: Disk, p: Point): Point {
  const v = transform(disk.axes, p);
  return { x: disk.x + v.x * disk.k, y: disk.y + v.y * disk.k, z: v.z * disk.k };
}
function sunlight(offset: Point, p: Page): RGB {
  const l = hypot(offset.x, offset.y) || 1,
    gas = p.material === 0;
  const x = (-offset.x / l) * (gas ? 1.06 : 0.95),
    y = (offset.y / l) * (gas ? 0.46 : 0.9);
  const z = clamp((gas ? 0.46 : 0.25) - (offset.z / max(1, p.orbit)) * 0.29, -0.17, 0.56);
  const len = hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}
function circle(engine: GalaxyRenderer, o: Point, r: number, c: RGB, a: number, width = 1) {
  const path = [];
  const segments = r >= 80 ? 160 : 64;
  for (let j = 0; j <= segments; j++) {
    const t = (j * turn) / segments;
    path.push({ x: o.x + cos(t) * r, y: o.y + sin(t) * r, z: o.z });
  }
  engine.path(path, c, width, a);
}

function arc(a: Point, b: Point, t: number, bend: number, through?: Point) {
  const f = 4 * t * (1 - t);
  return {
    x: mix(a.x, b.x, t) + f * (through ? through.x - (a.x + b.x) * 0.5 : (b.y - a.y) * bend),
    y: mix(a.y, b.y, t) + f * (through ? through.y - (a.y + b.y) * 0.5 : (a.x - b.x) * bend),
    z: mix(a.z, b.z, t),
    alpha: 0.45 + 0.54 * sin(t * Math.PI),
  };
}
function connect(
  engine: GalaxyRenderer,
  a: Point,
  b: Point,
  ink: RGB,
  opacity: number,
  dotted = false,
  through?: Point,
) {
  const path = [];
  for (let j = 0; j <= 64; j++) path.push(arc(a, b, j / 64, 0.084, through));
  if (dotted) {
    for (let j = 0; j < 64; j += 4) engine.path(path.slice(j, j + 3), ink, 1, opacity);
  } else engine.path(path, ink, through ? 1.12 : 0.87, opacity);
}

function plotDisk(scene: Scene): Disk {
  const { w, h, camera, topology, options, cache, root } = scene;
  const { u, yaw, pitch, panX, panY, cover, boost } = camera;
  const portrait = w - cover < h * 0.78;
  const axes = axesOf(yaw, clamp(0.987 + pitch, 0.12, 1.418), portrait ? -1.35 : -0.234);
  const r = min(max(200, w - cover) * (portrait ? 0.625 : 0.463), max(120, h - 128) * 0.697);
  const t = smooth(u / 0.96),
    k = r * Math.exp(2.63 * t) * mix(1, boost, 1 - t);
  const pivot = transform(axes, root.position);
  const approach = r * (1 - t) * boost;
  const x = (w - cover) * 0.5 + panX - (k - approach) * pivot.x,
    y = h * 0.5 + panY - (k - approach) * pivot.y;
  const fade = 1 - smooth((u - 0.32) / 0.635);
  const cutoff = options.cutoffMs;
  return {
    x,
    y,
    k,
    axes,
    day: cutoff == null ? -1 : 1 + (cutoff - topology.firstAt) / DAY,
    count: visiblePrefix(topology.vertices, cutoff),
    fade,
    cache: cache && u === 0,
    mag: clamp(r / 563, portrait ? 0.53 : 0.79, 1.15) * (1 + t * 0.89),
  };
}

function brightness({ matches }: Scene, a: Page, b?: Page) {
  return !matches || matches.has(a) || (b && matches.has(b)) ? 1 : 0.14;
}

function drawBelt(scene: Scene, markers: Marker[], at: (p: Point) => Point, opacity: number) {
  const { engine, white, topology, options } = scene;
  if (!topology.drift.length || opacity < 0.01) return;
  const ink: RGB = white ? [0.14, 0.29, 0.53] : [0.59, 0.77, 1];
  if (topology.drift[0].createdAt > (options.cutoffMs ?? Infinity)) return;
  const path = [];
  for (let j = 0; j <= 320; j++) {
    const a = (j * turn) / 320;
    path.push({ ...at(polar(0.934, a)), alpha: 0.6 + 0.32 * sin(7 * a) });
  }
  engine.path(path, ink, 0.78, opacity * (scene.matches ? 0.05 : topology.stage === "spiral" ? 0.18 : 0.39));
  const size = topology.drift.length < 10 ? 1.42 : topology.stage === "cluster" ? 1.06 : 0.8;
  for (const page of topology.drift) {
    if (page.createdAt > (options.cutoffMs ?? Infinity)) continue;
    const p = at(page.position);
    const level = brightness(scene, page) * (topology.drift.length > 100 ? 0.52 : 1);
    engine.dot(p.x, p.y, p.z, 7 * size, ink, opacity * level);
    if (!white) engine.dot(p.x, p.y, p.z, 32 * size, ink, opacity * 0.57 * level, true);
    if (size > 1.3) circle(engine, p, size * 7.5, ink, opacity * 0.52 * level, 0.89);
    if (opacity > 0.65) markers.push({ ...p, page, r: 4 * size, opacity });
  }
}

type Bodies = Frame["bodies"];
function galaxy(scene: Scene, disk: Disk, markers: Marker[], bodies: Bodies) {
  const { topology, engine, options, time, camera, white } = scene;
  const { u } = camera,
    { fade } = disk;
  const limit = options.cutoffMs ?? Infinity;
  const hosts = new Map<System, Marker>();
  for (const s of topology.systems) {
    if (s.createdAt > limit) continue;
    const level = fade * brightness(scene, s);
    const o = { ...project(disk, s.position), page: s, r: s === topology.home ? 19 : 7, opacity: fade };
    if (topology.stage === "cluster" && u < 0.38) {
      o.r = (s === topology.home ? 31 : 13 + sqrt(s.mass) * 0.78) * disk.mag;
      bodies.push({
        ...o,
        star: true,
        opacity: level * (1 - smooth(u / 0.38)),
        hue: s.hue,
        seed: s.index * 0.22 + 0.45,
      });
    }
    if (!s.node) {
      const warm = s === topology.home;
      engine.dot(o.x, o.y, o.z, warm ? 112 : 86, warm ? amber : white ? pale : blue, 0.87 * level, true);
      engine.dot(o.x, o.y, o.z, warm ? 17 : 10, warm ? amber : white ? pale : ice, 0.91 * level);
    }
    if (!white && s.index < 14)
      engine.dot(
        o.x,
        o.y,
        o.z,
        52,
        s.index ? blue : amber,
        (0.25 + 0.21 * sin(time * 1.65 + 3.4 * s.index)) * level,
        true,
      );
    hosts.set(s, o);
    if (fade > 0.65 && u < 0.37) markers.push(o);
  }
  const at = (p: Point) => project(disk, p);
  drawBelt(scene, markers, at, fade * (1 - smooth(u / 0.46)));
  const visiblePairs = new Set<string>();
  const ink: RGB = white ? [0.16, 0.32, 0.612] : [0.48, 0.706, 1];
  const bridgeInk: RGB = white ? [0.01, 0.38, 0.48] : [0.39, 0.965, 1];
  if (u > 0.72) return;
  for (const { from, to, createdAt, mention } of topology.references) {
    if (
      createdAt > limit ||
      from.system === to.system ||
      from.drift ||
      to.drift ||
      (!options.showMentions && mention)
    )
      continue;
    const a = hosts.get(from.system),
      b = hosts.get(to.system);
    if (!a || !b) continue;
    const key = [
      min(from.system.index, to.system.index),
      max(from.system.index, to.system.index),
      mention,
    ].join("/");
    if (visiblePairs.has(key)) continue;
    visiblePairs.add(key);
    connect(
      engine,
      a,
      b,
      ink,
      (topology.stage === "cluster" ? 0.51 : 0.19) *
        fade *
        (1 - smooth(u / 0.72)) *
        brightness(scene, from, to),
      mention,
    );
    if (visiblePairs.size >= 72) break;
  }
  for (const page of topology.bridges) {
    const from = hosts.get(page.system),
      to = hosts.get(page.bridge!.to);
    if (!from || !to || page.createdAt > limit) continue;
    const p = at(page.position),
      visibility = fade * (1 - smooth(u / 0.43)),
      opacity = visibility * brightness(scene, page);
    connect(engine, from, to, bridgeInk, 0.78 * opacity, false, p);
    circle(engine, p, 9, bridgeInk, 0.92 * opacity, 1.14);
    engine.dot(p.x, p.y, p.z, 56, bridgeInk, 0.68 * opacity, true);
    engine.dot(p.x, p.y, p.z, 8, bridgeInk, 0.98 * opacity);
    if (visibility > 0.65) markers.push({ ...p, page, r: 8, opacity: visibility });
  }
}
function moons(scene: Scene, host: Planet, page: Page, bodies: Bodies, markers: Marker[], focus: number) {
  const { pitch, yaw } = scene.camera,
    opacity = smooth((focus - 0.15) / 0.63);
  if (opacity <= 0.01) return;
  for (const moon of page.children) {
    if (moon.createdAt > (scene.options.cutoffMs ?? Infinity)) continue;
    const j = moon.slot,
      phi = 0.52 + (j * turn) / page.children.length + (scene.time * 0.023) / (1 + j * 0.066) + yaw * 0.52;
    const r = host.r * ((host.rings ? 2.31 : 1.79) + 0.054 * j);
    const orbit = axesOf(0, clamp(0.965 - j * 0.045 + pitch * 0.34, 0.31, 1.33), host.tilt * 0.82);
    const point = (t: number) => {
      const p = transform(orbit, polar(r, t));
      return { x: host.x + p.x, y: host.y + p.y, z: host.z + p.z };
    };
    const p = point(phi);
    if (j === 0 || moon.uid === scene.options.selectedUid) {
      const path = [];
      for (let i = 0; i <= 144; i++) path.push(point((i * turn) / 144));
      scene.engine.path(path, scene.white ? pale : ice, 0.82, opacity * 0.207 * brightness(scene, moon));
    }
    if (p.z < host.z && hypot(p.x - host.x, p.y - host.y) < host.r) continue;
    if (p.x < 0 || p.x > scene.w || p.y < 0 || p.y > scene.h) continue;
    const planet: Planet = {
      ...p,
      r: max(3, host.r * (0.068 + (0.042 * ((j * 5 + 2) % 4)) / 3)),
      rings: 0,
      sun: host.sun,
      tilt: 0.34,
      opening: 0.12,
      material: 5,
      rotation: j * 0.22 + scene.time * 0.003,
      opacity: opacity * brightness(scene, moon),
      star: false,
    };
    bodies.push(planet);
    markers.push({ ...planet, page: moon, planet, opacity });
  }
}

function solar(scene: Scene, disk: Disk, markers: Marker[], bodies: Bodies) {
  const { w, h, camera, topology, root, focus: target, options, engine, time, white } = scene;
  const { u, yaw, pitch, cover, boost } = camera;
  const limit = options.cutoffMs ?? Infinity,
    small = topology.stage === "solar";
  const m = axesOf(yaw, clamp(0.961 + pitch, 0.11, 1.495), -0.212);
  const focus = clamp(u - 1),
    landing = clamp(u),
    free = max(180, w - cover);
  const local = max(0.12, min((h - 132) / 739, free / 1250));
  const rings = (p: Page) => p.node?.supersededBlockCount ?? 0;
  function radius(p: Page) {
    if (small) return min(58, 26 + sqrt(p.facts) * 6 + p.slot * 2);
    return rings(p) >= 3 ? 59 : p.slot === 0 ? 34 : 9 + sqrt(min(50, p.facts)) * 3.85;
  }
  const hero = target ? min(free * (rings(target) ? 0.174 : 0.222), h * 0.213) / radius(target) : local;
  const k = local * Math.exp(-3.25 * (1 - landing) ** 1.6 + Math.log(hero / local) * focus) * boost;
  const q = target ? transform(m, polar(target.orbit, target.angle)) : { x: 0, y: 0 };
  const travel = focus > 0 ? k - local * (1 - focus) : 0;
  const anchor = project(disk, root.position);
  const x = anchor.x - q.x * travel,
    y = anchor.y - q.y * travel;
  const px = (p: Point) => ({ x: x + p.x * k, y: y + p.y * k, z: p.z * k });
  const orbit = (p: Point) => px(transform(m, p));
  const starAlpha = smooth((u - 0.045) / 0.357) * (1 - smooth(focus / 0.73));
  const planetAlpha = smooth((u - 0.214) / 0.443),
    family = 1 - smooth(focus / 0.69);
  const star = {
    x,
    y,
    z: 0,
    r: (small ? 83 : 69) * k,
    hue: root.hue,
    star: true as const,
    opacity: starAlpha * brightness(scene, root),
    seed: root.index * 0.171 + 0.53 + yaw * 0.087,
  };
  if (root.createdAt <= limit) {
    if (starAlpha > 0.001) bodies.push(star);
    if (u > 0.68 && focus < 0.35) markers.push({ ...star, page: root, opacity: starAlpha });
  }
  const spots = new Map<Page, Point>([[root, star]]);
  const topics = target?.drift ? [...root.children, target] : root.children;
  for (const p of topics) {
    if (p.createdAt > limit) continue;
    if (planetAlpha < 0.001) break;
    const active = target === p,
      opacity = planetAlpha * (active ? (p.drift ? smooth(focus * 2) : 1) : family);
    if (opacity < 0.002) continue;
    const rel = transform(m, polar(p.orbit, p.angle));
    const planet: Planet = {
      ...px(rel),
      r: radius(p) * k,
      star: false,
      opacity: opacity * brightness(scene, p),
      material: p.material,
      tilt: p.tilt + 0.21 * sin(yaw) - 0.14 * sin(pitch),
      opening: clamp(0.316 + 0.225 * sin(pitch + 0.29 * yaw), 0.105, 0.62),
      rings: rings(p),
      rotation:
        (p.material === 0 ? 0.011 : p.index * 0.113) +
        0.14 * yaw +
        time * (p.material === 0 ? 0.00074 : 0.0024),
      sun: sunlight(rel, p),
    };
    spots.set(p, planet);
    if (family > 0.004 && p.slot < 32 && !p.drift) {
      const path = [];
      for (let j = 0; j <= 144; j++) {
        const t = (turn * j) / 144;
        path.push({ ...orbit(polar(p.orbit, t)), alpha: 0.77 + 0.229 * cos(p.angle - t) });
      }
      engine.path(path, white ? pale : ice, 0.86, 0.388 * family * planetAlpha * brightness(scene, p));
    }
    if (p.slot >= 64 && !active) {
      engine.dot(planet.x, planet.y, planet.z, 5, white ? pale : ice, planet.opacity);
      planet.r = 3;
    } else bodies.push(planet);
    if (u > 0.67 && opacity > 0.46) markers.push({ ...planet, page: p, planet, opacity });
    if (active && focus > 0.08) moons(scene, planet, p, bodies, markers, focus);
  }
  if (small && root === topology.home && family > 0.01) {
    for (const s of topology.domains) {
      if (s.createdAt > limit) continue;
      const p = s.position;
      const pos = orbit({ x: p.x * 616, y: p.y * 616, z: p.z * 616 });
      const o = {
        ...pos,
        page: s,
        r: clamp(12 + sqrt(s.mass), 14, 31) * k,
        star: true as const,
        opacity: family * brightness(scene, s),
        hue: s.hue,
        seed: s.index * 0.17,
      };
      bodies.push(o);
      markers.push({ ...o, opacity: family });
    }
  }
  if (root === topology.home)
    drawBelt(
      scene,
      markers,
      (p) => orbit({ x: p.x * 600, y: p.y * 600, z: p.z * 600 }),
      family * planetAlpha,
    );
  if (family > 0.1) {
    let drawn = 0;
    for (const edge of topology.references) {
      if (edge.createdAt > limit || (edge.mention && !options.showMentions)) continue;
      const a = spots.get(edge.from.owner),
        b = spots.get(edge.to.owner);
      if (!a || !b || a === b) continue;
      connect(
        engine,
        a,
        b,
        white ? pale : blue,
        0.4 * family * planetAlpha * brightness(scene, edge.from, edge.to),
        edge.mention,
      );
      if (++drawn >= 28) break;
    }
  }
}

function highlights(scene: Scene, { markers, disk }: Projection) {
  const { engine, options, signals, topology, white, now } = scene;
  const byPage = new Map(markers.map((m) => [m.page, m]));
  // Most pages in the overview are GPU points only. Give search hits their
  // own click target and label at the exact projected coordinate.
  if (scene.matches && disk.fade > 0.65) {
    for (const p of scene.matches) {
      if (byPage.has(p) || p.createdAt > (options.cutoffMs ?? Infinity)) continue;
      const m = { ...project(disk, p.position), r: 4, page: p, opacity: disk.fade };
      markers.push(m);
      byPage.set(p, m);
    }
  }
  const ink = white ? pale : ice;
  const warn: RGB = white ? [0.76, 0.34, 0.04] : amber;
  const point = (p: Page) =>
    byPage.get(p) ?? (disk.fade > 0.6 ? { ...project(disk, p.position), r: 3 } : byPage.get(p.owner));
  let highlighted = 0;
  for (const p of topology.pages.values()) {
    if (p.createdAt > (options.cutoffMs ?? Infinity)) continue;
    const hover = scene.hover === p;
    const pinned = p.node?.isNorthStar;
    const clarify = p.node?.clarifyCount;
    const match = scene.matches?.has(p);
    const selected = p.uid === options.selectedUid;
    const passive = !scene.matches && byPage.has(p) && (pinned || clarify);
    if (!hover && !selected && !match && !passive) continue;
    const o = point(p);
    if (!o || (!hover && !selected && o.r < 108 && highlighted++ >= 48)) continue;
    if (clarify) engine.dot(o.x + o.r + 4, o.y, o.z, 9, warn, 1);
    if (hover || match || pinned || selected || (clarify && o.r >= 108))
      circle(engine, o, o.r + 7, clarify ? warn : ink, hover || match ? 1 : 0.67, match ? 1.6 : 1);
  }
  for (const signal of signals) {
    const p = topology.pages.get(signal.uid);
    if (!p || p.createdAt > (options.cutoffMs ?? Infinity)) continue;
    const t = (now - signal.start) / 1500;
    if (t < 0 || t > 1) continue;
    const o = point(p);
    const color: RGB =
      signal.kind === "warn"
        ? warn
        : signal.kind === "heal"
          ? [0.16, 0.77, 0.55]
          : white
            ? pale
            : [0.42, 0.89, 1];
    const source = byPage.get(topology.home) ?? {
      x: (scene.w - scene.camera.cover) / 2,
      y: scene.h * 0.91,
      z: 0,
    };
    const dest = o ?? { ...source, r: 6 };
    if (signal.kind === "recall") {
      connect(engine, source, dest, color, 0.88 * (1 - t));
      const v = arc(source, dest, smooth(t * 1.55), 0.084);
      engine.dot(v.x, v.y, v.z, 12, color, 1 - t);
      engine.dot(v.x, v.y, v.z, 56, color, 0.75 * (1 - t), true);
    }
    circle(engine, dest, dest.r + 8 + 42 * t, color, (1 - t) * 0.96, 1.6);
    engine.dot(dest.x, dest.y, dest.z, 74, color, (1 - t) * 0.72, true);
  }
}

export function drawScene(scene: Scene): Projection {
  const { engine, w, h, dpr, white, time, camera } = scene;
  const markers: Marker[] = [],
    bodies: Bodies = [];
  engine.reset();
  const disk = plotDisk(scene);
  if (disk.fade > 0.001) galaxy(scene, disk, markers, bodies);
  if (camera.u > 0.045) solar(scene, disk, markers, bodies);
  const projection = { markers, disk };
  if (!scene.cinema) highlights(scene, projection);
  const slide = smooth(camera.u),
    g = scene.root.position;
  engine.render({
    w,
    h,
    dpr,
    time,
    white,
    disk,
    bodies: bodies.sort((a, b) => a.z - b.z),
    shift: [
      0.049 * sin(camera.yaw) + 0.154 * g.x * slide - camera.panX * 0.0001 + 0.016 * camera.u,
      0.046 * sin(camera.pitch) + 0.097 * g.y * slide - camera.panY * 0.00011 - 0.019 * camera.u,
    ],
  });
  return projection;
}
