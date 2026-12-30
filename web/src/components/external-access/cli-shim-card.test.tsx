// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalAccessStatus } from "@/lib/external-access-bridge";
import { CliShimCard } from "./cli-shim-card";

const CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "external-access.module.css",
);

function makeOverflowStatus(): ExternalAccessStatus {
  const baseHome =
    "C:\\Users\\Administrator\\AppData\\Local\\cn.org.hermesagent.desktop\\runtime\\hermes-home";
  const installDir = "C:\\Users\\Administrator\\AppData\\Local\\HermesCN\\bin";
  const fallbackBin =
    "C:\\Users\\Administrator\\AppData\\Local\\cn.org.hermesagent.desktop\\runtime\\bin\\hermes.exe";
  return {
    platform: "windows",
    profile: "default",
    availableProfiles: ["default"],
    hermesHome: baseHome,
    runtimeReady: true,
    runtimeVersion: "1.1.0",
    runtimeBinPath: fallbackBin,
    shim: {
      state: "not_installed",
      commandName: null,
      shimPath: `${installDir}\\hermes.cmd`,
      installDir,
      inPath: false,
      conflictPath: null,
      suggestedCommandName: "hermes",
    },
    mcp: {
      commandPath: fallbackBin,
      usingFallbackBinary: true,
      defaultReadOnly: true,
    },
    acp: {
      commandPath: fallbackBin,
      zedConfigPath: "C:\\Users\\Administrator\\AppData\\Roaming\\Zed\\settings.json",
      zedInstalled: false,
      zedConfigured: false,
    },
    localApi: {
      enabled: false,
      host: "127.0.0.1",
      port: 8642,
      baseUrl: "http://127.0.0.1:8642/v1",
      hasKey: false,
      keyMasked: null,
      reachable: false,
    },
  };
}

function mockScrollGeometry(
  el: HTMLElement,
  geometry: { clientWidth: number; scrollWidth: number; scrollLeft?: number },
) {
  Object.defineProperty(el, "clientWidth", { configurable: true, value: geometry.clientWidth });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: geometry.scrollWidth });
  let scrollLeft = geometry.scrollLeft ?? 0;
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    get: () => scrollLeft,
    set: (v: number) => {
      scrollLeft = v;
    },
  });
}

describe("CliShimCard command bar overflow cue (RC1-P2-04)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("exposes full command title tooltips on both manual PATH and example command nodes", () => {
    render(
      <CliShimCard
        status={makeOverflowStatus()}
        nativeAvailable
        onRefresh={vi.fn(async () => null)}
      />,
    );

    const manualCode = screen.getByTestId("cli-manual-path-cmd");
    const exampleCode = screen.getByTestId("cli-example-cmd");

    expect(manualCode.getAttribute("title")).toBe(manualCode.textContent);
    expect(exampleCode.getAttribute("title")).toBe(exampleCode.textContent);
    expect(exampleCode.getAttribute("title")).toContain("HERMES_HOME");
    expect(exampleCode.getAttribute("title")).toContain('chat -q "总结当前状态"');
  });

  it("tracks horizontal overflow edges and updates scroll hint thumb as user scrolls", () => {
    render(
      <CliShimCard
        status={makeOverflowStatus()}
        nativeAvailable
        onRefresh={vi.fn(async () => null)}
      />,
    );

    const bar = screen.getByTestId("cli-example-cmd-bar");
    const scroller = bar.querySelector('[role="region"]') as HTMLElement;
    expect(scroller).not.toBeNull();
    expect(scroller.hasAttribute("data-no-floating-scrollbar")).toBe(true);

    // Simulate wide Windows command overflowing container by 615px.
    mockScrollGeometry(scroller, { clientWidth: 400, scrollWidth: 1015, scrollLeft: 0 });
    fireEvent(window, new Event("resize"));

    expect(bar.getAttribute("data-overflow-x")).toBe("true");
    expect(scroller.getAttribute("data-overflow-left")).toBe("false");
    expect(scroller.getAttribute("data-overflow-right")).toBe("true");
    expect(scroller.getAttribute("tabindex")).toBe("0");

    const scrollHint = screen.getByTestId("cli-example-cmd-bar-scroll-hint");
    const thumb = scrollHint.firstElementChild as HTMLElement;
    expect(thumb).not.toBeNull();
    expect(parseFloat(thumb.style.left)).toBe(0);
    expect(parseFloat(thumb.style.width)).toBeGreaterThan(20);
    expect(parseFloat(thumb.style.width)).toBeLessThan(60);

    // Scroll halfway -> both left and right edges overflow.
    scroller.scrollLeft = 300;
    fireEvent.scroll(scroller);
    expect(scroller.getAttribute("data-overflow-left")).toBe("true");
    expect(scroller.getAttribute("data-overflow-right")).toBe("true");
    expect(bar.getAttribute("data-scrolling")).toBe("true");
    expect(parseFloat(thumb.style.left)).toBeGreaterThan(0);

    // Scroll to the right end -> right edge fade clears while left edge fade stays on.
    scroller.scrollLeft = 615;
    fireEvent.scroll(scroller);
    expect(scroller.getAttribute("data-overflow-left")).toBe("true");
    expect(scroller.getAttribute("data-overflow-right")).toBe("false");
  });

  it("defines theme-safe CSS mask-image right fade and hover/focus thin scroll cue without hardcoded colors", () => {
    const css = fs.readFileSync(CSS_PATH, "utf8");

    expect(css).toContain('-webkit-mask-image: linear-gradient(');
    expect(css).toContain('mask-image: linear-gradient(');
    expect(css).toContain('calc(100% - 24px)');
    expect(css).toContain('.cmdLeft[data-overflow-left="false"][data-overflow-right="true"]');
    expect(css).toContain('.cmdBar:hover .cmdScrollTrack');
    expect(css).toContain('.cmdBar:focus-within .cmdScrollTrack');
    expect(css).toContain('.cmdBar:focus-within { border-color: var(--h-accent-border); }');
    expect(css).toMatch(/\.cmdLeft:focus-visible\s*\{\s*outline:\s*none;\s*\}/);
    expect(css).not.toMatch(/outline\s*:\s*\d+px/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
  });
});
