// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import hermesBrandMark from "@/assets/hermes-brand-mark.svg";
import hermesBrandMarkRaw from "@/assets/hermes-brand-mark.svg?raw";
import { HermesLogoMark } from "./hermes-logo-mark";

afterEach(cleanup);

describe("HermesLogoMark", () => {
  it("renders the white-background pyramid brand mark SVG with expected accessibility attributes", () => {
    const { container, rerender } = render(<HermesLogoMark size={32} title="Hermes Agent 品牌 Logo" />);
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe(hermesBrandMark);
    expect(img?.getAttribute("src")).not.toContain("hermes-default-avatar");
    expect(img?.getAttribute("width")).toBe("32");
    expect(img?.getAttribute("height")).toBe("32");
    expect(img?.getAttribute("alt")).toBe("Hermes Agent 品牌 Logo");
    expect(img?.getAttribute("aria-hidden")).toBeNull();

    rerender(<HermesLogoMark size={24} />);
    const decorative = container.querySelector("img");
    expect(decorative?.getAttribute("alt")).toBe("");
    expect(decorative?.getAttribute("aria-hidden")).toBe("true");
    expect(decorative?.getAttribute("width")).toBe("24");
  });

  it("embeds the official square white-background perspective pyramid vector artwork", () => {
    expect(hermesBrandMarkRaw).toContain('viewBox="0 0 600 600"');
    expect(hermesBrandMarkRaw).toContain('<rect width="600" height="600" fill="#FFFFFF"/>');
    expect(hermesBrandMarkRaw).toContain('<polygon points="24,408 300,24 576,408"');
    expect(hermesBrandMarkRaw).toContain('<line x1="300" y1="24" x2="156" y2="408"');
  });
});
