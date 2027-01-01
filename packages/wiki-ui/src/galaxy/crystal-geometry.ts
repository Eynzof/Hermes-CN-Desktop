import { clamp, sampleUnit, turn } from "./galaxy-math";
import type { Page } from "./galaxy-types";
import type { World } from "./galaxy-renderer";

type Vec = [number, number, number];
type ArrayF = Float32Array<ArrayBuffer>;

interface Cut {
  planes: ArrayF;
  edges: [number, number][];
  // Height of the two shoulders, apothem of the girdle.
  shoulder: number;
  apothem: number;
}

/**
 * A bipyramid, or an antiprism terminated by two pyramids. The two polygonal
 * shoulders are offset by half a facet. Each plane bounds dot(n, p) <= d.
 * Camera-space clipping, lighting and picking share these exact half-spaces.
 */
function cut(sides: number, radius: number, shoulder = 0): Cut {
  const planes: number[] = [];
  const step = turn / sides;
  const vertex = (i: number, side: number): Vec => [
    radius * Math.cos(i * step),
    shoulder * side,
    radius * Math.sin(i * step),
  ];
  const vertices: Vec[] = [
    [0, 1, 0],
    [0, -1, 0],
  ];
  const edges: [number, number][] = [];
  const pairs = new Map<number, number>();
  for (let i = 0; i < sides; i++) vertices.push(vertex(i, 1));
  if (shoulder) for (let i = 0; i < sides; i++) vertices.push(vertex(i + 0.5, -1));
  function edge(i: number, j: number) {
    const key = Math.min(i, j) * vertices.length + Math.max(i, j);
    const other = pairs.get(key);
    if (other === undefined) pairs.set(key, planes.length);
    else edges.push([other, planes.length]);
  }
  function face(i: number, j: number, k: number) {
    edge(i, j);
    edge(j, k);
    edge(k, i);
    const a = vertices[i],
      b = vertices[j],
      c = vertices[k];
    const x = b[0] - a[0],
      y = b[1] - a[1],
      z = b[2] - a[2];
    const u = c[0] - a[0],
      v = c[1] - a[1],
      w = c[2] - a[2];
    const nx = y * w - z * v,
      ny = z * u - x * w,
      nz = x * v - y * u;
    const d = nx * a[0] + ny * a[1] + nz * a[2];
    const length = Math.sign(d) * Math.hypot(nx, ny, nz);
    planes.push(nx / length, ny / length, nz / length, d / length);
  }
  for (let i = 0; i < sides; i++) {
    const a = 2 + i,
      b = 2 + ((i + 1) % sides);
    const c = a + sides,
      d = 2 + sides + ((i + sides - 1) % sides);
    face(0, a, b);
    if (shoulder) {
      face(a, b, c);
      face(a, c, d);
      face(1, c, d);
    } else face(1, a, b);
  }
  return { planes: new Float32Array(planes), edges, shoulder, apothem: radius * Math.cos(step / 2) };
}

const octahedron = cut(4, 0.852);
const hexagon = cut(6, 0.936);
const brilliant = cut(5, 0.858, 0.22);
const quartz = cut(6, 0.647, 0.403);
const large = cut(8, 0.82, 0.32);
const master = cut(6, 0.815, 0.16);
const shard = cut(4, 0.55);

function shape(facts: number) {
  if (facts < 20) return octahedron;
  if (facts < 35) return hexagon;
  if (facts < 42) return brilliant;
  if (facts < 60) return quartz;
  return large;
}

export interface Crystal extends World {
  cut: Cut;
  axes: ArrayF;
  planes: ArrayF;
  hull: ArrayF;
  facts: number;
  seed: number;
  strength: number;
  tilt: number;
  elevation: number;
  history: number;
  accent: number;
  hub: boolean;
  highlight: number;
}

// Column-major local-to-eye transform. Positive z faces the viewer, y points up.
function basis(spin: number, elevation: number, tilt: number) {
  const a = Math.cos(spin),
    b = Math.sin(spin);
  const c = Math.cos(elevation),
    d = Math.sin(elevation);
  const e = Math.cos(tilt),
    f = Math.sin(tilt);
  return new Float32Array([
    e * a - f * d * b,
    f * a + e * d * b,
    -c * b,
    -f * c,
    e * c,
    d,
    e * b + f * d * a,
    f * b - e * d * a,
    c * a,
  ]);
}

function orient(cut: Cut, spin: number, elevation: number, tilt: number) {
  const axes = basis(spin, elevation, tilt);
  const src = cut.planes;
  const planes = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    for (let j = 0; j < 3; j++)
      planes[i + j] = src[i] * axes[j] + src[i + 1] * axes[j + 3] + src[i + 2] * axes[j + 6];
    planes[i + 3] = src[i + 3];
  }
  // An edge is on the silhouette exactly when its incident faces straddle
  // the viewing direction. Eliminate z to get an inward signed distance.
  // Even when a face is parallel to the ray the projected edge stays finite.
  const hull = new Float32Array(3 * (cut.planes.length / 8 + 2));
  let size = 0;
  for (const [i, j] of cut.edges) {
    const a = planes[i + 2],
      b = planes[j + 2];
    if (a < 0 === b < 0) continue;
    const x = planes[i] * Math.abs(b) + planes[j] * Math.abs(a);
    const y = planes[i + 1] * Math.abs(b) + planes[j + 1] * Math.abs(a);
    const d = planes[i + 3] * Math.abs(b) + planes[j + 3] * Math.abs(a);
    const length = Math.hypot(x, y);
    hull[size++] = -x / length;
    hull[size++] = -y / length;
    hull[size++] = d / length;
  }
  return { axes, planes, cut, hull: hull.subarray(0, size) };
}

export function crystal(
  position: World,
  page: Page,
  facts: number,
  time: number,
  yaw: number,
  pitch: number,
  selected: boolean,
  highlight: number,
  satellite = false,
): Crystal {
  const seed = sampleUnit(page.uid);
  const hub = page.star;
  const tilt = (hub ? 0.06 : page.tilt * 0.89) + 0.17 * Math.sin(yaw);
  const elevation = (hub ? 0.16 : 0.232 + 0.1 * Math.cos(seed * turn)) + pitch * 0.77;
  const spin = (hub ? 0.27 : seed * turn) + time * (hub ? 0.046 : 0.075) - yaw;
  const form = satellite ? shard : hub ? master : shape(facts);
  const connections = Math.max(page.incoming, page.node?.degree ?? 0);
  const strength = clamp(Math.log1p(connections) / Math.log(40));
  const history = page.node?.supersededBlockCount ?? 0;
  return {
    ...position,
    ...orient(form, spin, elevation, tilt),
    seed,
    hub,
    strength,
    tilt,
    elevation,
    facts,
    history,
    highlight,
    accent: hub ? 1 : selected ? 0.58 : 0,
  };
}

export function core(o: Crystal): Crystal {
  return {
    ...o,
    ...orient(octahedron, Math.atan2(o.axes[6], o.axes[0]) + 0.73, -0.21, o.tilt),
    r: o.r * 0.44,
    hub: false,
    history: 0,
    facts: 0,
    accent: 2,
    highlight: 0,
  };
}

// The equator is a single line. Its opening follows rotation while remaining
// legible edge-on. The same radii are used by the projected pointer test.
export function equator(o: Crystal) {
  return {
    radius: o.r * (o.hub ? 1.24 : 1.05 + o.strength * 0.21),
    aspect: clamp(Math.abs(Math.sin(o.elevation)), 0.11, 0.82),
  };
}

export function insideCrystal(o: Crystal, u: number, v: number) {
  const r = o.r;
  if (Math.hypot(u, v) <= 12) return true;
  const c = Math.cos(o.tilt),
    s = Math.sin(o.tilt);
  if (o.strength > 0 && o.cut !== shard) {
    const { radius, aspect } = equator(o);
    const x = u * c + v * s,
      y = v * c - u * s;
    if (
      Math.abs(Math.hypot(x, y / aspect) - radius) <= 5 ||
      (Math.abs(Math.hypot(x * aspect, y) - radius * aspect) <= 2.5 && Math.abs(x) <= radius)
    )
      return true;
  }
  const scale = r * (o.history ? 1 + Math.min(0.11, 0.051 + 0.012 * o.history) : 1);
  const hull = o.hull;
  for (let i = 0; i < hull.length; i += 3)
    if (hull[i] * u + hull[i + 1] * v + hull[i + 2] * scale < -4) return false;
  return true;
}
