// @vitest-environment jsdom

import fs from "node:fs";
import path from "node:path";
import { createRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import * as Icons from "./index";
import {
  AiModelIcon,
  ChatAttachIcon,
  ChatSubsessionIcon,
  HermesIcon,
  ICON_MAP,
  ICON_NAMES,
  NavKanbanIcon,
  type IconName,
} from "./index";

const SVG_DIR = path.resolve(import.meta.dirname, "..", "svg");
const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/;

afterEach(cleanup);

function toExpectedExportName(id: IconName): string {
  return (
    id
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join("") + "Icon"
  );
}

describe("@hermes/icons", () => {
  it("exports all 156 canonical icons matching single-source SVG files", () => {
    expect(ICON_NAMES).toHaveLength(156);
    expect(Object.keys(ICON_MAP)).toHaveLength(156);

    const svgFiles = fs
      .readdirSync(SVG_DIR)
      .filter((name) => name.endsWith(".svg"))
      .map((name) => name.replace(/\.svg$/, ""))
      .sort();
    expect(svgFiles).toHaveLength(156);
    expect(svgFiles).toEqual([...ICON_NAMES].sort());

    const nonCanonicalExports = new Set([
      "HermesIcon",
      "createHermesIcon",
      "CodingAgentBrandIcon",
      "ImPlatformIcon",
      "ModelBrandIcon",
      "ModelFamilyIcon",
    ]);
    const iconExports = Object.keys(Icons).filter(
      (key) => key.endsWith("Icon") && !nonCanonicalExports.has(key),
    );
    expect(iconExports).toHaveLength(156);

    for (const name of ICON_NAMES) {
      const exportName = toExpectedExportName(name);
      expect(Icons).toHaveProperty(exportName);
      expect(ICON_MAP[name]).toBe(Icons[exportName as keyof typeof Icons]);
    }
  });

  it("keeps every single-source SVG file free of hardcoded hex colors on the 24x24 grid", () => {
    for (const name of ICON_NAMES) {
      const content = fs.readFileSync(path.join(SVG_DIR, `${name}.svg`), "utf8");
      expect(content).toContain('viewBox="0 0 24 24"');
      expect(content).toContain('stroke="currentColor"');
      expect(content).toContain('stroke-width="1.5"');
      expect(content).toContain(`data-hermes-icon="${name}"`);
      expect(HEX_COLOR_RE.test(content)).toBe(false);
      if (content.includes("h-icon-tone")) {
        expect(content).toContain("var(--h-icon-duotone-opacity, 0.11)");
      }
    }
  });

  it("renders every named icon with viewBox 24x24, currentColor, and zero hardcoded hexes", () => {
    for (const name of ICON_NAMES) {
      const Component = ICON_MAP[name];
      const { container, unmount } = render(<Component />);
      const svg = container.querySelector("svg");
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg?.getAttribute("width")).toBe("16");
      expect(svg?.getAttribute("height")).toBe("16");
      expect(svg?.getAttribute("data-hermes-icon")).toBe(name);
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(HEX_COLOR_RE.test(container.innerHTML)).toBe(false);

      const strokeGroup = svg?.querySelector('g[stroke="currentColor"]');
      expect(strokeGroup).not.toBeNull();
      expect(strokeGroup?.getAttribute("stroke-width")).toBe("1.5");
      unmount();
    }
  });

  it("supports duotone token layer by default and removes it when duotone={false}", () => {
    const { container, rerender } = render(<NavKanbanIcon />);
    const toneGroup = container.querySelector("g.h-icon-tone") as SVGGElement | null;
    expect(toneGroup).not.toBeNull();
    expect(toneGroup?.getAttribute("fill")).toBe("currentColor");
    expect(toneGroup?.style.fillOpacity).toBe("var(--h-icon-duotone-opacity, 0.11)");

    rerender(<NavKanbanIcon duotone={false} />);
    expect(container.querySelector("g.h-icon-tone")).toBeNull();
  });

  it("omits empty tone groups for stroke-only icons", () => {
    const { container } = render(<ChatAttachIcon />);
    expect(container.querySelector("g.h-icon-tone")).toBeNull();
  });

  it("forwards size, strokeWidth, className, style, aria-label, data attrs, and ref", () => {
    const ref = createRef<SVGSVGElement>();
    const { container } = render(
      <AiModelIcon
        ref={ref}
        size={24}
        strokeWidth={2}
        className="custom-icon"
        style={{ opacity: 0.8 }}
        aria-label="模型芯片"
        data-testid="model-chip"
      />,
    );
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(ref.current).toBe(svg);
    expect(svg?.getAttribute("width")).toBe("24");
    expect(svg?.getAttribute("height")).toBe("24");
    expect(svg?.getAttribute("class")).toBe("custom-icon");
    expect(svg?.style.opacity).toBe("0.8");
    expect(svg?.getAttribute("aria-label")).toBe("模型芯片");
    expect(svg?.getAttribute("aria-hidden")).toBeNull();
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("data-testid")).toBe("model-chip");

    const strokeGroup = svg?.querySelector('g[stroke="currentColor"]');
    expect(strokeGroup?.getAttribute("stroke-width")).toBe("2");
    const detailRect = strokeGroup?.querySelector('rect[x="9"]');
    expect(detailRect?.getAttribute("stroke-width")).toBe("1.8");
  });

  it("renders matching SVG markup via the dynamic HermesIcon renderer", () => {
    const { container: direct } = render(<NavKanbanIcon size={20} className="x" />);
    const { container: dynamic } = render(<HermesIcon name="nav-kanban" size={20} className="x" />);
    expect(dynamic.innerHTML).toBe(direct.innerHTML);
  });

  it("exports ChatSubsessionIcon with duotone parent/child geometry and curved connector", () => {
    const { container, rerender } = render(<ChatSubsessionIcon size={16} />);
    const svg = container.querySelector('svg[data-hermes-icon="chat-subsession"]');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");

    const toneGroup = svg?.querySelector("g.h-icon-tone");
    expect(toneGroup?.querySelectorAll("rect")).toHaveLength(2);

    const strokeGroup = svg?.querySelector('g[stroke="currentColor"]');
    expect(strokeGroup?.querySelectorAll("rect")).toHaveLength(2);
    expect(strokeGroup?.querySelector("path")?.getAttribute("d")).toContain("M6.8 11.5");

    rerender(<ChatSubsessionIcon size={16} duotone={false} />);
    expect(container.querySelector("g.h-icon-tone")).toBeNull();
  });
});
