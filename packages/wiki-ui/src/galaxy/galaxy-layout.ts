import { compare, gap, golden as phiStep, polar, rng, sampleUnit, stableHash, turn } from "./galaxy-math";
import {
  DAY,
  type Anchor,
  type Page,
  type System,
  type Topology,
  type Vertex,
  type Point,
} from "./galaxy-types";

const byUid = (a: Page, b: Page) => compare(a.uid, b.uid);
const massOf = (group: System[]) => group.reduce((sum, s) => sum + s.mass, 0);
const ties = (s: System, t: System) => s.affinity.get(t) ?? 0;

// Modularity gain on sparse domain edges. The four-ribbon budget only affects
// the optical grouping. Satellite domains remain independently selectable.
function communities(domains: System[]): System[][] {
  if (!domains.length) return [];
  const dominant = domains.slice().sort((a, b) => b.mass - a.mass)[0];
  if (dominant.mass > massOf(domains) * 0.61) return [[dominant]];
  const bins = new Map(
    domains.map((s) => [s, { members: [s], degree: 0, edges: new Map<System, number>() }]),
  );
  let total = 0;
  for (const [s, bin] of bins)
    for (const [t, weight] of s.affinity) {
      if (!bins.has(t)) continue;
      bin.edges.set(t, weight);
      bin.degree += weight;
      total += weight;
    }
  while (bins.size > 1 && total > 0) {
    let best = 0,
      pair: [System, System] | undefined;
    for (const [s, a] of bins)
      for (const [t, w] of a.edges) {
        if (s.index <= t.index) continue;
        const gain = w - (a.degree * bins.get(t)!.degree) / total;
        if (gain > best) {
          best = gain;
          pair = [s, t];
        }
      }
    if (!pair) break;
    const [s, t] = pair,
      a = bins.get(s)!,
      b = bins.get(t)!;
    b.members.push(...a.members);
    b.degree += a.degree;
    for (const [neighbor, w] of a.edges) {
      const opposite = bins.get(neighbor)!;
      opposite.edges.delete(s);
      if (neighbor === t) continue;
      const sum = (b.edges.get(neighbor) ?? 0) + w;
      b.edges.set(neighbor, sum);
      opposite.edges.set(t, sum);
    }
    bins.delete(s);
  }
  const groups = [...bins.values()].map((b) => b.members).sort((a, b) => massOf(b) - massOf(a));
  const minimum = massOf(domains) * 0.105;
  const strong = groups.filter((a) => massOf(a) > minimum && a.length > 1).slice(0, 4);
  if (!strong.length) return groups.slice(0, Math.min(4, Math.ceil(Math.sqrt(domains.length) / 2)));
  const armByStar = new Map<System, System[]>();
  for (const arm of strong) for (const s of arm) armByStar.set(s, arm);
  for (const g of groups)
    if (!strong.includes(g)) {
      const influence = new Map<System[], number>();
      for (const s of g)
        for (const [t, w] of s.affinity) {
          const arm = armByStar.get(t);
          if (arm) influence.set(arm, (influence.get(arm) ?? 0) + w);
        }
      const closest = [...influence].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (closest) closest.push(...g);
    }
  return strong;
}

export function layout(view: Topology) {
  const { home, domains, stage, planets, drift, systems } = view;
  const { anchors, epoch } = view.cache;
  const next = new Map<string, Anchor>();
  const total = massOf(systems) || 1;
  const groups = (view.groups = stage === "spiral" ? communities(domains) : []);
  const placed = [home];
  const locked = (s: System) => anchors.has(s.uid);
  const order = (s: System) =>
    Math.log1p(s.mass) + Math.log1p(ties(s, home)) * 1.3 + Math.log1p(s.recent) * 0.5;
  const phase = sampleUnit(home.uid + "/" + (epoch || 0)) * turn;
  let fraction = 0;
  const largest = groups.length ? massOf(groups[0]) : 1;
  const weight = groups.reduce((v, g) => v + Math.sqrt(massOf(g)), 0);
  for (const [i, g] of groups.entries()) {
    const mass = massOf(g),
      part = Math.sqrt(mass) / weight;
    const start = phase + (fraction + part * 0.5) * turn;
    fraction += part;
    const pitch = 1.62 + 0.78 * sampleUnit(g[0].uid + "pitch") + (0.36 * mass) / total;
    // Active systems near home. Within a similar band, prefer a related neighbour.
    const todo = g.slice().sort((a, b) => order(b) - order(a) || byUid(a, b));
    let last: System | undefined;
    let progress = 0;
    while (todo.length) {
      if (last && todo.length < 256)
        todo.sort(
          (a, b) => order(b) + 0.21 * ties(b, last!) - (order(a) + 0.21 * ties(a, last!)) || byUid(a, b),
        );
      const s = todo.shift()!,
        single = g.length === 1;
      const share = 0.61 / g.length + (0.39 * s.mass) / mass;
      const reach = 0.64 + 0.35 * Math.sqrt(mass / largest);
      const inside = 0.1 + 0.14 / Math.max(1, groups.length);
      const r = single ? 0.54 : inside + (reach - inside) * (progress + 0.5 * share);
      progress += share;
      const theta = start + pitch * Math.log((r + 0.1) / 0.72) + 0.135 * (sampleUnit(s.uid + "bend") - 0.5);
      s.group = i;
      s.pitch = pitch;
      s.span = single ? 0.32 : Math.max(0.074, Math.min(0.26, 0.83 * share));
      s.position = polar(r, theta, 0.032 * (sampleUnit(s.uid + "z") - 0.5));
      last = s;
    }
  }
  for (const s of domains)
    if (locked(s)) {
      const a = anchors.get(s.uid)!;
      s.position = polar(a.radius, a.angle, a.z);
      placed.push(s);
    }
  // A cached position is a boundary condition. Unassigned systems search for
  // clearance near the strongest neighbour, with golden-angle candidate sampling.
  for (const s of domains.filter((s) => !locked(s)).sort((a, b) => order(b) - order(a) || byUid(a, b))) {
    if (s.group == null) {
      let best = -Infinity;
      for (let k = 0; k < (domains.length > 400 ? 4 : 48); k++) {
        const radius = 0.39 + 0.35 * sampleUnit(s.uid + "/band/" + k);
        const p = polar(radius, phase + phiStep * k, 0.05 * (sampleUnit(s.uid) - 0.5));
        let clearance = Infinity,
          pull = 0;
        for (let j = 0; j < placed.length; j += Math.max(1, Math.floor(placed.length / 240))) {
          const t = placed[j];
          const d = gap(p, t.position);
          clearance = Math.min(clearance, d * (t === home ? 1.55 : 1));
          pull += Math.log1p(ties(s, t)) * d;
        }
        const merit =
          Math.min(0.87, clearance) - 0.065 * pull + 0.08 * Math.abs(p.x) - 0.07 * Math.abs(radius - 0.58);
        if (merit > best) {
          s.position = p;
          best = merit;
        }
      }
    }
    placed.push(s);
  }
  // Relax overlapping stars and cited neighbours in the disk before issuing anchors.
  const origin = new Map(domains.map((s) => [s, { ...s.position }]));
  for (let n = 0; n < 24; n++)
    for (const s of domains) {
      if (locked(s)) continue;
      const p = s.position,
        q = origin.get(s)!;
      let dx = (q.x - p.x) * 0.22,
        dy = (q.y - p.y) * 0.22;
      for (const t of domains.length > 400 ? [home, ...s.affinity.keys()] : placed)
        if (t !== s) {
          const d = Math.max(0.0001, gap(p, t.position)),
            avoid = t === home ? 0.163 : Math.min(0.26, 0.075 + 1.13 / domains.length);
          const force = (Math.max(0, avoid - d) * 0.48) / d - Math.log1p(ties(s, t)) * 0.0031;
          dx += (p.x - t.position.x) * force;
          dy += (p.y - t.position.y) * force;
        }
      p.x += dx;
      p.y += dy;
    }

  for (const s of domains) {
    const a = (s.anchor = anchors.get(s.uid) ?? {
      angle: Math.atan2(s.position.y, s.position.x),
      radius: Math.hypot(s.position.x, s.position.y),
      z: s.position.z,
    });
    next.set(s.uid, a);
    s.position = polar(a.radius, a.angle, a.z);
  }
  view.cache = { epoch, anchors: next };
  for (const p of planets)
    if (p.outside && !p.drift) {
      const s = p.system,
        links = [...p.outside].filter(([t]) => t !== home).sort((a, b) => b[1] - a[1] || byUid(a[0], b[0]));
      if (!links.length || s === home) continue;
      const [to, w] = links[0],
        dist = gap(s.position, to.position);
      const strength = w / (w + 7),
        inter = w >= 5 && (s.group == null || s.group !== to.group) && dist > 0.25;
      const t = inter ? Math.min(0.62, strength) : Math.min(0.32, strength * 0.58);
      const toward = {
        x: s.position.x * (1 - t) + to.position.x * t,
        y: s.position.y * (1 - t) + to.position.y * t,
        z: (s.position.z + to.position.z) * 0.5,
      };
      if (inter) {
        // Lift a bridge's barycentre off the chord. Avoid the central star and earlier bridges.
        const dx = to.position.x - s.position.x,
          dy = to.position.y - s.position.y;
        let merit = -Infinity;
        for (const amount of [-0.19, 0.19, -0.35, 0.35, -0.51, 0.51, -0.73, 0.73, -0.98, 0.98]) {
          const q = { x: toward.x - dy * amount, y: toward.y + dx * amount, z: toward.z + 0.045 };
          let margin = Infinity;
          for (const star of systems) margin = Math.min(margin, gap(star.position, q));
          for (const prior of view.bridges) margin = Math.min(margin, gap(prior.position, q) * 0.75);
          const clearance = gap(q, home.position);
          const score =
            margin -
            0.22 * Math.abs(amount) -
            3 * Math.max(0, clearance - 0.75) -
            2 * Math.max(0, 0.34 - clearance);
          if (score > merit) {
            p.position = q;
            merit = score;
          }
        }
        p.bridge = { to, weight: w };
        view.bridges.push(p);
      } else p.pull = toward;
    }
  // A low-discrepancy, slightly eccentric belt. Each index is a real unfiled page.
  drift.forEach((p, i) => {
    const a = phase + ((i + sampleUnit(p.uid + "phase") * 0.29) * turn) / drift.length;
    const r = 0.934 + (sampleUnit(p.uid + "r") - 0.5) * (drift.length > 100 ? 0.108 : 0.057);
    p.position = polar(r, a, (sampleUnit(p.uid + "z") - 0.5) * 0.026);
    p.orbit = r * 600;
    p.angle = a;
  });
  arrangeOrbits(view);
}

function arrangeOrbits(view: Topology) {
  for (const s of view.systems) {
    const used: (Point & { margin: number })[] = [];
    const topics = s.children,
      size = topics.length;
    const offset = turn * sampleUnit(s.uid + "/orbit/" + view.cache.epoch);
    for (const [i, p] of topics.entries()) {
      const rings = p.node?.supersededBlockCount ?? 0;
      p.slot = i;
      p.material = rings >= 3 ? 0 : (i + s.index + 1) % 5;
      p.tilt = (sampleUnit(p.uid) - 0.5) * 0.91;
      p.orbit = 174 + Math.pow((i + 0.3) / size, 0.85) * (size < 6 ? 276 : 342);
      let best = -Infinity;
      // Golden-angle placement stays linear for high fan-out domains.
      for (let j = 0; j < (size > 128 ? 1 : 30); j++) {
        const a = offset + (i + j) * phiStep;
        const v = polar(p.orbit, a);
        v.y *= 0.57;
        let score = Math.min(Math.hypot(v.x, v.y) * 0.86, 270);
        for (const q of used) score = Math.min(score, gap(q, v) - q.margin);
        score -= j * 1.1;
        if (score > best) {
          best = score;
          p.angle = a;
        }
      }
      if (size <= 128) {
        const v = polar(p.orbit, p.angle);
        v.y *= 0.57;
        used.push({ ...v, margin: rings >= 3 ? 87 : 0 });
      }
    }
  }
  for (const p of view.drift) p.material = 5;
}
// Every data sprite and every density deposit reads the same birth-sorted buffer.
export function catalogue(memory: Topology) {
  const { vertices: nodes, home, catalogue: data } = memory;
  const cool = [
    [0.43, 0.65, 1],
    [0.59, 0.76, 1],
    [0.78, 0.89, 1],
    [0.95, 0.96, 1],
    [0.73, 0.7, 1],
    [0.62, 0.86, 1],
    [1, 0.77, 0.52],
    [1, 0.52, 0.31],
  ];
  const warm = [
    [1, 0.55, 0.19],
    [1, 0.72, 0.42],
    [1, 0.9, 0.72],
    [1, 0.79, 0.6],
    [0.8, 0.88, 1],
  ];
  const size = Math.min(2.42, Math.pow(10000 / Math.max(1, nodes.length), 0.193));
  const project = (n: Vertex): Point => {
    const s = n.page.system,
      parent = n.page.owner;
    if (!n.fact && (n.page.star || n.page.drift || n.page.bridge)) return n.page.position;
    const random = rng(stableHash(n.uid + "/space")),
      normal = () => random() + random() + random() + random() - 2;
    const spread = random();
    if (parent.drift || parent.bridge) {
      const v = parent.position,
        a = parent.drift ? 0.009 : 0.032;
      return { x: v.x + a * normal(), y: v.y + a * normal(), z: v.z + 0.012 * normal() };
    }
    if (s === home) {
      const a = 0.022 + (0.172 + 0.048 * Number(nodes.length < 300)) * random() ** 1.45;
      return { x: normal() * a, y: normal() * a, z: normal() * a * 0.41 };
    }
    let p: Point;
    if (s.group == null) {
      const a = (0.035 + 0.15 * spread ** 1.66) * Math.min(1, Math.sqrt(s.mass / 50));
      p = {
        x: s.position.x + normal() * a,
        y: s.position.y + normal() * a,
        z: s.position.z + normal() * a * 0.48,
      };
    } else {
      const core = spread < 0.16,
        halo = spread > 0.76;
      const giant = s.mass / nodes.length > 0.57;
      const association = sampleUnit(parent.uid + "/association") - 0.5;
      const spreadR = core ? 0.022 : s.span * (halo ? 1.7 : 0.89);
      const shift = giant && !core ? association * 0.44 : 0;
      const r = Math.min(1.1, Math.max(0.062, s.anchor.radius + shift + normal() * spreadR));
      const bend = s.pitch * Math.log((r + 0.1) / (s.anchor.radius + 0.1));
      const turbulence =
        0.047 * (Math.sin(19 * r + s.group * 2.3) - Math.sin(19 * s.anchor.radius + s.group * 2.3));
      const scatter = normal() * (core ? 0.014 : halo ? 0.197 : 0.056);
      const a = s.anchor.angle + bend + turbulence + scatter;
      const fork = !core && random() < 0.23 ? 0.062 + 0.043 * Math.sin(25 * r + s.group) : 0;
      const offset = normal() * (core ? 0.014 : halo ? 0.124 : 0.044) + fork;
      p = polar(
        Math.min(1.17, Math.max(0.025, r + offset)),
        a,
        s.position.z + normal() * (halo ? 0.071 : 0.022),
      );
    }
    // Keep weakly cited topics tethered to their associated cloud.
    if (parent.pull) {
      const f = !n.fact && n.page === parent ? 1 : 0.46;
      for (const k of ["x", "y", "z"] as const) p[k] += (parent.pull[k] - p[k]) * f;
    }
    return p;
  };
  for (const [i, n] of nodes.entries()) {
    const p = project(n),
      s = n.page.system;
    const random = rng(stableHash(n.uid + "/photometry"));
    let c, d;
    if (!n.fact && n.page.star) {
      const scale = Math.sqrt(s.mass / nodes.length);
      c =
        s === home
          ? [1, 0.56, 0.159]
          : s.mass / nodes.length > 0.45
            ? [0.68, 0.86, 1]
            : [0.51 + 0.1 * random(), 0.75, 1];
      d = s === home ? -2 : -Math.min(1.47, 0.72 + scale * 1.12);
    } else if (!n.fact && n.page.drift) {
      c = [0.52, 0.78, 1];
      d = memory.drift.length > 100 ? 0.71 + random() * 0.59 : 1.62 + random() * 0.56;
    } else if (!n.fact && n.page.bridge) {
      c = [0.24, 0.98, 1];
      d = 3.8;
    } else {
      const palette = s === home || (Math.hypot(p.x, p.y) < 0.225 && random() < 0.75) ? warm : cool;
      c = palette[Math.floor(random() * palette.length)];
      d = (0.39 + 0.48 * random() + 1.46 * random() ** 5 + (n.fact ? 0 : 0.63)) * size;
    }
    if (!n.fact) n.page.position = p;
    data.set([p.x, p.y, p.z, d, ...c, 1 + Math.max(0, n.createdAt - memory.firstAt) / DAY], i * 8);
  }
}
