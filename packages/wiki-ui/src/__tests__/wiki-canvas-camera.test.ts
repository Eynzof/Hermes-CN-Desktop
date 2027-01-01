import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SimGraphNode } from "../notesGraph";
import { applyFitView, type ObservatoryCamera } from "../components/wiki-canvas-camera";

function makeNode(uid: string, x: number, y: number, radius = 6): SimGraphNode {
  return {
    uid,
    title: uid,
    degree: 1,
    inCount: 0,
    outCount: 1,
    blockCount: 1,
    activeBlockCount: 1,
    supersededBlockCount: 0,
    clarifyCount: 0,
    isShortcut: false,
    isDaily: false,
    isNorthStar: false,
    isHub: false,
    ring: 1,
    kind: "topic",
    pinned: false,
    parentUid: null,
    createdAt: 1,
    updatedAt: 1,
    isSediment: false,
    isRecent24h: false,
    sectorId: "s1",
    sectorLabel: "S1",
    sectorAngle: 0,
    radius,
    x,
    y,
    vx: 0,
    vy: 0,
    sx: 0,
    sy: 0,
    sr: radius,
  };
}

function emptyCam(): ObservatoryCamera {
  return { x: 0, y: 0, scale: 1, targetX: null, targetY: null, targetScale: null };
}

describe("wiki-canvas-camera hudInsets & narrow viewport styles", () => {
  it("preserves legacy desktop centering formula when hudInsets is omitted", () => {
    const cam = emptyCam();
    const nodes = [makeNode("a", 0, -176), makeNode("b", 120, 130)];
    applyFitView(cam, nodes, 1000, 600, false, false, true);

    const expectedScale = Math.min(1.22, Math.max(0.28, Math.min((1000 - 150) / 240, (600 - 170) / 306)));
    expect(cam.scale).toBeCloseTo(expectedScale, 5);
    expect(cam.x).toBeCloseTo(500 - 60 * expectedScale, 5);
    expect(cam.y).toBeCloseTo(300 - -23 * expectedScale, 5);
  });

  it("fits 2-node and 5-node star-maps strictly inside the HUD safe band on 390x844", () => {
    const w = 390;
    const h = 760;
    const hudInsets = { top: 132, bottom: 92 };
    const safeTop = hudInsets.top + 24;
    const safeBottom = h - hudInsets.bottom - 28;

    const twoNodes = [makeNode("a", 0, -176), makeNode("b", 119, 130)];
    const fiveNodes = [
      makeNode("n0", 0, -176),
      makeNode("n1", 119, 130),
      makeNode("n2", -175, -18),
      makeNode("n3", 132, -116),
      makeNode("n4", -12, 175),
    ];

    for (const nodes of [twoNodes, fiveNodes]) {
      const cam = emptyCam();
      applyFitView(cam, nodes, w, h, false, false, true, hudInsets);
      for (const n of nodes) {
        const sy = n.y * cam.scale + cam.y;
        expect(sy).toBeGreaterThanOrEqual(safeTop);
        expect(sy).toBeLessThanOrEqual(safeBottom);
        // Normal label bottom (sr + 5 + 16) must stay above the bottom dock
        expect(sy + n.radius + 21).toBeLessThan(h - hudInsets.bottom);
      }
    }
  });

  it("tightens HUD and hides redundant legend under @container (max-width: 520px)", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/wiki-observatory.css"),
      "utf8",
    );
    const block = css.match(/@container\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(block).toContain(".wk-legend-line");
    expect(block).toContain("display: none");
    expect(block).toContain(".wk-bottom-dock");
    expect(block).toContain(".wk-hud-stats");
    expect(block).toContain(".wk-graph-toolbar");
    expect(block).toContain(".wk-cold-start-card");
    expect(block).toContain("overflow-y: auto");
    expect(block).not.toMatch(/\.wk-cold-start-card\s*\{[^}]*\btop:\s*8px;/);
    expect(block).toMatch(/\.wk-cold-start-card\s*\{[^}]*bottom:\s*88px;/);
    expect(block).toMatch(/\.wk-cold-start-card\s*\{[^}]*max-height:\s*calc\(100%\s*-\s*96px\);/);
  });

  it("fits 2-node and 5-node star-map dots and labels within real 390x844 stage dimensions (340x332)", () => {
    const w = 340;
    const h = 332;
    const hudInsets = { top: 92, bottom: 80 };
    const twoNodes = [makeNode("a", 0, -176), makeNode("b", 119, 130)];
    const fiveNodes = [
      makeNode("n0", 0, -176),
      makeNode("n1", 119, 130),
      makeNode("n2", -175, -18),
      makeNode("n3", 132, -116),
      makeNode("n4", -12, 175),
    ];

    for (const nodes of [twoNodes, fiveNodes]) {
      const cam = emptyCam();
      applyFitView(cam, nodes, w, h, false, false, true, hudInsets);
      for (const n of nodes) {
        const sy = n.y * cam.scale + cam.y;
        expect(sy - n.radius).toBeGreaterThanOrEqual(hudInsets.top);
        expect(sy + n.radius + 21).toBeLessThanOrEqual(h - hudInsets.bottom);
      }
    }
  });

  it("keeps draw() free of DOM queries and layout reads in useWikiGraphCanvas", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/useWikiGraphCanvas.ts"),
      "utf8",
    );
    const drawBlock = src.match(/const draw = \(\) => \{[\s\S]*?\n    \};/)?.[0] ?? "";
    expect(drawBlock).not.toBe("");
    expect(drawBlock).not.toContain("measureStageHudInsets");
    expect(drawBlock).not.toContain("querySelector");
    expect(drawBlock).not.toContain("getBoundingClientRect");
    expect(drawBlock).toContain("st.hudInsets");
  });

  it("centers whisper banner and cold-start card without transform or backdrop-filter", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/wiki-observatory.css"),
      "utf8",
    );
    expect(css).not.toContain("translateX(-50%)");

    const whisperBlock = css.match(/\.wk-whisper-banner\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(whisperBlock).not.toBe("");
    expect(whisperBlock).not.toContain("translateX(-50%)");
    expect(whisperBlock).not.toContain("backdrop-filter");
    expect(whisperBlock).toContain("margin-inline: auto;");
    expect(whisperBlock).toContain("left: 24px;");
    expect(whisperBlock).toContain("right: 24px;");
    expect(whisperBlock).toContain("background: var(--h-bg-elevated);");

    const shiftedBlock = css.match(/\.wk-whisper-banner--shifted\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(shiftedBlock).toContain("left: 24px;");
    expect(shiftedBlock).toContain("right: 424px;");
    expect(shiftedBlock).toContain("max-width: calc(100% - 448px);");

    const narrow720Block = css.match(/@container\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(narrow720Block).not.toContain("transform: none;");
    expect(narrow720Block).toContain("left: 12px;");
    expect(narrow720Block).toContain("right: 12px;");
    expect(narrow720Block).toContain("max-width: calc(100% - 24px);");

    const coldStartBlock = css.match(/\.wk-cold-start-card\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(coldStartBlock).not.toBe("");
    expect(coldStartBlock).not.toContain("translateX(-50%)");
    expect(coldStartBlock).not.toContain("backdrop-filter");
    expect(coldStartBlock).toContain("margin-inline: auto;");
    expect(coldStartBlock).toContain("left: 16px;");
    expect(coldStartBlock).toContain("right: 16px;");
    expect(coldStartBlock).toContain("background: var(--h-bg-pane);");

    const narrow520Block = css.match(/@container\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(narrow520Block).toMatch(/\.wk-cold-start-card\s*\{[^}]*left:\s*8px;/);
    expect(narrow520Block).toMatch(/\.wk-cold-start-card\s*\{[^}]*right:\s*8px;/);
  });

  it("unifies observatory bar right action button height and min-width", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/styles/wiki-observatory.css"),
      "utf8",
    );
    const barBtnBlock = css.match(/\.wk-obs-bar-right\s+\.wk-btn\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(barBtnBlock).not.toBe("");
    expect(barBtnBlock).toContain("height: var(--h-button-height-sm);");
    expect(barBtnBlock).toContain("min-width: 72px;");
    expect(barBtnBlock).toContain("padding: 0 8px;");
    expect(barBtnBlock).toContain("font-size: var(--h-font-size-xs);");
  });
});
