// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PINNABLE_RAIL_SHORTCUT_IDS,
  RAIL_NAV_CORE_DEFAULT_ORDER,
  __resetRailNavOrderForTests,
  toRailShortcutItemId,
  writeRailNavConfig,
  type RailShortcutId,
} from "@/lib/rail-nav-order";
import { RAIL_SHORTCUT_DEFS } from "./rail-shortcuts";
import { WorkbenchRailNav } from "./workbench-rail-nav";

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data: { version: "1.0.9", gateway_state: "running" },
    isError: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 } }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/route-preload", () => ({
  preloadRoute: vi.fn(),
}));

interface ParsedAnimation {
  name: string;
  durationMs: number;
  delayMs: number;
  iterations: string;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseAnimationDecl(blockBody: string): ParsedAnimation | null {
  const match = blockBody.match(/\banimation\s*:\s*([^;]+);/);
  if (!match) return null;
  const raw = match[1].trim();
  const nameMatch = raw.match(/^([A-Za-z_][\w-]*)\s+/);
  if (!nameMatch) return null;
  const times = Array.from(raw.matchAll(/(\d+(?:\.\d+)?)ms\b/g)).map((m) => Number(m[1]));
  const durationMs = times[0] ?? 0;
  const delayMs = times[1] ?? 0;
  const iterMatch = raw.match(/\b(\d+|infinite)\s*$/);
  return {
    name: nameMatch[1],
    durationMs,
    delayMs,
    iterations: iterMatch?.[1] ?? "",
  };
}

function parseRuleBlocks(css: string): Array<{ selector: string; body: string }> {
  const clean = stripComments(css);
  const blocks: Array<{ selector: string; body: string }> = [];
  let pos = 0;
  while (pos < clean.length) {
    const open = clean.indexOf("{", pos);
    if (open === -1) break;
    const selector = clean.slice(pos, open).trim();
    let depth = 1;
    let i = open + 1;
    while (i < clean.length && depth > 0) {
      if (clean[i] === "{") depth += 1;
      else if (clean[i] === "}") depth -= 1;
      i += 1;
    }
    const body = clean.slice(open + 1, i - 1);
    pos = i;
    if (!selector.startsWith("@")) {
      blocks.push({ selector, body });
    }
  }
  return blocks;
}

function parseKeyframes(css: string): Map<string, string> {
  const clean = stripComments(css);
  const map = new Map<string, string>();
  const re = /@keyframes\s+([A-Za-z_][\w-]*)\s*\{/g;
  for (const match of clean.matchAll(re)) {
    const name = match[1];
    let depth = 1;
    let i = (match.index ?? 0) + match[0].length;
    const bodyStart = i;
    while (i < clean.length && depth > 0) {
      if (clean[i] === "{") depth += 1;
      else if (clean[i] === "}") depth -= 1;
      i += 1;
    }
    map.set(name, clean.slice(bodyStart, i - 1));
  }
  return map;
}

describe("rail-shortcut-motion (all 37 pinnable rail shortcuts)", () => {
  const configCss = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/app-shell/rail-shortcut-motion-config.module.css"),
    "utf8",
  );
  const advancedCss = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/app-shell/rail-shortcut-motion-advanced.module.css"),
    "utf8",
  );

  beforeEach(() => {
    __resetRailNavOrderForTests();
  });

  afterEach(() => {
    cleanup();
    __resetRailNavOrderForTests();
  });

  it("binds all 37 RailShortcutIds to unique non-generic keyframes, valid GPU-only properties, and real SVG child nodes", () => {
    expect(PINNABLE_RAIL_SHORTCUT_IDS).toHaveLength(37);
    expect(Object.keys(RAIL_SHORTCUT_DEFS).sort()).toEqual([...PINNABLE_RAIL_SHORTCUT_IDS].sort());

    const bySection = {
      config: {
        rules: parseRuleBlocks(configCss),
        keyframes: parseKeyframes(configCss),
      },
      advanced: {
        rules: parseRuleBlocks(advancedCss),
        keyframes: parseKeyframes(advancedCss),
      },
    } as const;

    const seenContainerKeyframes = new Set<string>();

    for (const id of PINNABLE_RAIL_SHORTCUT_IDS) {
      const def = RAIL_SHORTCUT_DEFS[id];
      const { rules, keyframes } = bySection[def.section];
      const attrToken = `[data-icon-anim="shortcut:${id}"][data-icon-animating="true"]`;

      // 1. Container rule exists with a unique, non-generic dedicated keyframe.
      const containerRule = rules.find((rule) =>
        rule.selector
          .split(",")
          .map((s) => s.trim())
          .some((s) => s.endsWith(attrToken)),
      );
      expect(containerRule, `missing container animation rule for shortcut:${id}`).toBeDefined();

      const containerAnim = parseAnimationDecl(containerRule!.body);
      expect(containerAnim, `missing animation declaration for shortcut:${id}`).not.toBeNull();
      expect(containerAnim!.name).not.toBe("railIconSubtleLift");
      expect(containerAnim!.name).toMatch(/^railShortcut[A-Z]/);
      expect(
        seenContainerKeyframes.has(containerAnim!.name),
        `duplicate container keyframe ${containerAnim!.name} for shortcut:${id}`,
      ).toBe(false);
      seenContainerKeyframes.add(containerAnim!.name);

      expect(containerAnim!.durationMs).toBeGreaterThanOrEqual(340);
      expect(containerAnim!.durationMs).toBeLessThanOrEqual(480);
      expect(containerAnim!.iterations).toBe("1");
      expect(
        keyframes.has(containerAnim!.name),
        `missing @keyframes ${containerAnim!.name} for shortcut:${id}`,
      ).toBe(true);

      // 2. Render the real icon SVG and confirm every sub-element selector hits a real DOM node
      //    and finishes within the container duration.
      const Icon = def.icon;
      const { container, unmount } = render(<Icon size={20} />);
      try {
        const svg = container.querySelector("svg");
        expect(svg, `icon SVG failed to render for shortcut:${id}`).not.toBeNull();

        const childRules = rules.filter((rule) =>
          rule.selector
            .split(",")
            .map((s) => s.trim())
            .some((s) => s.includes(`${attrToken} svg`)),
        );

        expect(
          childRules.length,
          `shortcut:${id} should animate dedicated internal SVG geometry`,
        ).toBeGreaterThan(0);

        for (const childRule of childRules) {
          const childAnim = parseAnimationDecl(childRule.body);
          expect(childAnim, `missing child animation in ${childRule.selector}`).not.toBeNull();
          expect(childAnim!.name).not.toBe("railIconSubtleLift");
          expect(childAnim!.iterations).toBe("1");
          expect(
            childAnim!.delayMs + childAnim!.durationMs,
            `child animation exceeds container duration for shortcut:${id} (${childAnim!.name})`,
          ).toBeLessThanOrEqual(containerAnim!.durationMs);
          expect(
            keyframes.has(childAnim!.name),
            `missing child @keyframes ${childAnim!.name} for shortcut:${id}`,
          ).toBe(true);

          const matchingSubSelectors = childRule.selector
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.includes(`${attrToken} svg`));

          for (const sel of matchingSubSelectors) {
            const svgRelative = sel.slice(sel.indexOf("svg") + "svg".length).trim();
            const scopedSelector = svgRelative.startsWith(">")
              ? `:scope ${svgRelative}`
              : svgRelative;
            const matchedNodes = svg!.querySelectorAll(scopedSelector);
            expect(
              matchedNodes.length,
              `dead SVG selector "${sel}" for shortcut:${id}`,
            ).toBeGreaterThan(0);
          }
        }
      } finally {
        unmount();
      }
    }

    // 3. Every @keyframes across both files uses strictly GPU-composited properties (transform / opacity).
    for (const [section, { keyframes }] of Object.entries(bySection)) {
      for (const [name, body] of keyframes.entries()) {
        const props = Array.from(body.matchAll(/([a-z-]+)\s*:/gi)).map((m) => m[1].toLowerCase());
        expect(props.length, `empty @keyframes ${name} in ${section}`).toBeGreaterThan(0);
        for (const prop of props) {
          expect(
            ["transform", "opacity"].includes(prop),
            `non-GPU property "${prop}" inside @keyframes ${name} (${section})`,
          ).toBe(true);
        }
      }
    }
  });

  it("triggers and cleanly resets data-icon-animating for every one of the 37 shortcuts on hover", () => {
    const allShortcutIds: readonly RailShortcutId[] = PINNABLE_RAIL_SHORTCUT_IDS;
    writeRailNavConfig({
      order: [
        ...RAIL_NAV_CORE_DEFAULT_ORDER.slice(0, 5),
        ...allShortcutIds.map(toRailShortcutItemId),
        ...RAIL_NAV_CORE_DEFAULT_ORDER.slice(5),
      ],
      pinned: allShortcutIds,
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
      </MemoryRouter>,
    );

    for (const id of allShortcutIds) {
      const btn = container.querySelector<HTMLButtonElement>(`[data-rail-item="shortcut:${id}"]`);
      expect(btn, `missing rail button for shortcut:${id}`).not.toBeNull();
      const iconWrap = btn!.querySelector<HTMLSpanElement>(`[data-icon-anim="shortcut:${id}"]`);
      expect(iconWrap, `missing icon wrapper for shortcut:${id}`).not.toBeNull();

      fireEvent.pointerEnter(btn!, { pointerType: "mouse" });
      expect(iconWrap!.getAttribute("data-icon-animating")).toBe("true");

      // Child SVG animationend bubbling must not reset prematurely.
      const svgChild = iconWrap!.querySelector("svg > g:last-child > :first-child");
      expect(svgChild).not.toBeNull();
      fireEvent.animationEnd(svgChild!);
      expect(iconWrap!.getAttribute("data-icon-animating")).toBe("true");

      // Container animationend cleanly resets animating state.
      fireEvent.animationEnd(iconWrap!);
      expect(iconWrap!.getAttribute("data-icon-animating")).toBeNull();
    }
  });
});
