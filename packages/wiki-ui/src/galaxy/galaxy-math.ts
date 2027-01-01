import type { Point } from "./galaxy-types";
export const turn = Math.PI * 2;
export const golden = Math.PI * (3 - Math.sqrt(5));
export const clamp = (x: number, low = 0, high = 1) => Math.max(low, Math.min(high, x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export function smooth(t: number) {
  const s = clamp(t);
  return s * s * (3 - 2 * s);
}
export const polar = (r: number, angle: number, z = 0): Point => ({
  x: r * Math.cos(angle),
  y: r * Math.sin(angle),
  z,
});
export const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function stableHash(id: string) {
  let n = 2166136261;
  for (const ch of id) n = Math.imul(n ^ ch.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return (n ^ (n >>> 16)) >>> 0;
}
export const sampleUnit = (id: string) => stableHash(id) / 4294967296;
export function rng(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
