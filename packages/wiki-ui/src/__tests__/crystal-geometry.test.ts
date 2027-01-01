import { describe, expect, it } from "vitest";
import { core, crystal, equator, insideCrystal } from "../galaxy/crystal-geometry";
import { buildTopology } from "../galaxy/galaxy-topology";
import { adaptGalaxy } from "../galaxy/galaxy-types";
import { indexNotesGraph, type NotePageDto } from "../notes";

function samplePage(uid: string, kind = "topic"): ReturnType<typeof buildTopology>["planets"][number] {
  const pages: NotePageDto[] = [
    { uid: "hub", title: "总览", kind: "hub", createdAt: 10, updatedAt: 10, shortcut: null },
    { uid, title: "主题", kind, parentUid: "hub", createdAt: 20, updatedAt: 20, shortcut: null },
  ];
  const topo = buildTopology(adaptGalaxy({ indexed: indexNotesGraph({ pages, blocks: [] }) }));
  return topo.pages.get(uid)!;
}

describe("optical crystal geometry", () => {
  it.each([
    [0, 8],
    [19, 8],
    [20, 12],
    [35, 20],
    [42, 24],
    [60, 32],
  ])("selects the expected polyhedron face count for %i active facts", (facts, faces) => {
    const page = samplePage("p");
    const body = crystal({ x: 0, y: 0, z: 0, r: 80, opacity: 1 }, page, facts, 0, 0, 0, false, 0);
    expect(body.cut.planes.length / 4).toBe(faces);
    expect(body.planes.every(Number.isFinite)).toBe(true);
    expect(body.hull.every(Number.isFinite)).toBe(true);
    expect(body.hull.length).toBeGreaterThanOrEqual(9);
  });

  it("derives the nested champagne hub core and smaller satellite shards", () => {
    const page = samplePage("p");
    const hubBody = crystal(
      { x: 10, y: 20, z: 0, r: 100, opacity: 1 },
      { ...page, star: true },
      40,
      1.2,
      0.3,
      -0.1,
      true,
      0,
    );
    const inner = core(hubBody);
    expect(hubBody.hub).toBe(true);
    expect(hubBody.accent).toBe(1);
    expect(inner.cut.planes.length / 4).toBe(8);
    expect(inner.r).toBeCloseTo(44);
    expect(inner.accent).toBe(2);
    expect(inner.facts).toBe(0);

    const shardBody = crystal({ x: 0, y: 0, z: 0, r: 30, opacity: 1 }, page, 50, 0, 0, 0, false, 0, true);
    expect(shardBody.cut.planes.length / 4).toBe(8);
    expect(insideCrystal(shardBody, 0, 0)).toBe(true);
    expect(insideCrystal(shardBody, 90, 90)).toBe(false);
  });

  it("hits interior and equator coordinates accurately while rejecting far exterior points", () => {
    const page = { ...samplePage("p"), incoming: 12, tilt: 0.25 };
    const body = crystal({ x: 0, y: 0, z: 0, r: 90, opacity: 1 }, page, 39, 0.5, 0.2, 0.1, false, 0);
    const { radius } = equator(body);
    expect(insideCrystal(body, 0, 0)).toBe(true);
    expect(insideCrystal(body, radius * Math.cos(body.tilt), radius * Math.sin(body.tilt))).toBe(true);
    expect(insideCrystal(body, radius * 1.9, radius * 1.9)).toBe(false);
  });
});
