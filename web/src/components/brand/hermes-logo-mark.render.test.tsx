// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import hermesBrandMarkRaw from "@/assets/hermes-brand-mark.svg?raw";
import { HermesLogoMark } from "./hermes-logo-mark";

const semanticTokensCss = readFileSync(
  resolve(__dirname, "../../../../packages/shared-ui/src/tokens/semantic.css"),
  "utf8",
);
const logoMarkCss = readFileSync(
  resolve(__dirname, "./hermes-logo-mark.module.css"),
  "utf8",
);
const logoMarkSource = readFileSync(
  resolve(__dirname, "./hermes-logo-mark.tsx"),
  "utf8",
);
const guideSource = readFileSync(
  resolve(__dirname, "../../routes/guide.tsx"),
  "utf8",
);
const callerCssFiles = [
  "../app-shell/app-top-bar.module.css",
  "../sidebar/sidebar.module.css",
  "../../routes/guide.module.css",
  "../../routes/offline-shell.module.css",
] as const;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.head.innerHTML = "";
});

describe("HermesLogoMark", () => {
  it("renders a transparent inline SVG pyramid using currentColor with expected accessibility attributes", () => {
    const { container, rerender } = render(
      <HermesLogoMark size={32} title="Hermes Agent 品牌 Logo" />,
    );
    expect(container.querySelector("img")).toBeNull();

    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("viewBox")).toBe("0 0 600 600");
    expect(svg?.getAttribute("width")).toBe("32");
    expect(svg?.getAttribute("height")).toBe("32");
    expect(svg?.getAttribute("fill")).toBe("none");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Hermes Agent 品牌 Logo");
    expect(svg?.getAttribute("aria-hidden")).toBeNull();
    expect(svg?.style.background).toBe("transparent");

    // Must never embed a solid white rectangle background or avatar background token.
    expect(svg?.querySelector("rect")).toBeNull();
    expect(svg?.outerHTML).not.toContain("#FFFFFF");
    expect(svg?.outerHTML).not.toContain("var(--h-color-bg-avatar)");

    const strokeGroup = svg?.querySelector("g[stroke='currentColor']");
    expect(strokeGroup).not.toBeNull();
    expect(strokeGroup?.getAttribute("fill")).toBe("none");
    expect(svg?.querySelectorAll("polyline")).toHaveLength(11);
    expect(svg?.querySelector("line")?.getAttribute("x1")).toBe("300");
    expect(svg?.querySelector("polygon")?.getAttribute("points")).toBe("24,408 300,24 576,408");

    rerender(<HermesLogoMark size={24} />);
    const decorative = container.querySelector("svg");
    expect(decorative?.getAttribute("role")).toBeNull();
    expect(decorative?.getAttribute("aria-label")).toBeNull();
    expect(decorative?.getAttribute("aria-hidden")).toBe("true");
    expect(decorative?.getAttribute("width")).toBe("24");
  });

  it("renders white strokes for dark tone and deep ink strokes for light tone", () => {
    const { container, rerender } = render(<HermesLogoMark size={32} tone="dark" />);
    const darkSvg = container.querySelector("svg");
    expect(darkSvg?.getAttribute("data-tone")).toBe("dark");
    expect(darkSvg?.style.color).toBe("rgb(255, 255, 255)");
    expect(darkSvg?.style.background).toBe("transparent");

    rerender(<HermesLogoMark size={32} tone="light" />);
    const lightSvg = container.querySelector("svg");
    expect(lightSvg?.getAttribute("data-tone")).toBe("light");
    expect(lightSvg?.style.color).toBe("rgb(17, 17, 17)");
    expect(lightSvg?.style.background).toBe("transparent");

    rerender(<HermesLogoMark size={32} />);
    const autoSvg = container.querySelector("svg");
    expect(autoSvg?.getAttribute("data-tone")).toBeNull();
    expect(autoSvg?.style.color).toBe("");
  });

  it("switches stroke foreground automatically between light and dark themes via CSS rules and semantic tokens", () => {
    expect(semanticTokensCss).toContain("--h-color-brand-mark: #111111;");
    expect(semanticTokensCss).toContain("--h-color-brand-mark: #ffffff;");
    expect(logoMarkCss).toContain("background: transparent;");
    expect(logoMarkCss).toContain("border: 0;");
    expect(logoMarkCss).toContain(':global([data-theme="dark"]) .mark');
    expect(logoMarkCss).toContain(':global([data-theme="dark-modern"]) .mark');
    expect(logoMarkCss).toContain(':global([data-theme="dracula"]) .mark');
    expect(logoMarkCss).toContain(':global([data-theme="catppuccin-mocha"]) .mark');

    // Verify selector matching directly in jsdom with resolved token values.
    const styleEl = document.createElement("style");
    styleEl.textContent = logoMarkCss
      .replace(/:global\(([^)]+)\)/g, "$1")
      .replace(/var\(--h-color-brand-mark,\s*([^)]+)\)/g, "$1")
      .replace(/\.mark/g, ".hermes-mark-test");
    document.head.appendChild(styleEl);

    const { container } = render(<HermesLogoMark size={32} className="hermes-mark-test" />);
    const svg = container.querySelector("svg")!;

    document.documentElement.setAttribute("data-theme", "light-modern");
    expect(getComputedStyle(svg).color).toBe("rgb(17, 17, 17)");

    for (const darkTheme of ["dark", "dark-modern", "dracula", "catppuccin-mocha"]) {
      document.documentElement.setAttribute("data-theme", darkTheme);
      expect(getComputedStyle(svg).color).toBe("rgb(255, 255, 255)");
    }
  });

  it("keeps white-background SVG asset for favicon while in-app components and brandMark styles stay transparent", () => {
    expect(hermesBrandMarkRaw).toContain('viewBox="0 0 600 600"');
    expect(hermesBrandMarkRaw).toContain('<rect width="600" height="600" fill="#FFFFFF"/>');
    expect(hermesBrandMarkRaw).toContain('<polygon points="24,408 300,24 576,408"');
    expect(hermesBrandMarkRaw).toContain('<line x1="300" y1="24" x2="156" y2="408"');

    expect(logoMarkSource).not.toContain("hermes-brand-mark.svg");
    expect(logoMarkSource).not.toContain("--h-color-bg-avatar");
    expect(guideSource).not.toContain('? "dark"\n              : "light"');

    for (const relativePath of callerCssFiles) {
      const css = readFileSync(resolve(__dirname, relativePath), "utf8");
      const brandMarkBlock = css.match(/\.brandMark\s*\{[^}]*\}/)?.[0] ?? "";
      expect(brandMarkBlock).not.toMatch(/background\s*:/i);
      expect(brandMarkBlock).not.toMatch(/border\s*:/i);
    }
  });
});
