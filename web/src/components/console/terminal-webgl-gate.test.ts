// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  isSoftwareWebglRenderer,
  probeWebglSupport,
  releaseWebglContexts,
  shouldEnableWebglRenderer,
} from "./terminal-webgl-gate";

function createFakeCanvas(rendererName: string | null, hasWebgl2 = true) {
  const loseContext = vi.fn();
  const gl = hasWebgl2
    ? {
        RENDERER: 0x1f01,
        getExtension: vi.fn((name: string) => {
          if (name === "WEBGL_debug_renderer_info") {
            return { UNMASKED_RENDERER_WEBGL: 0x9246 };
          }
          if (name === "WEBGL_lose_context") {
            return { loseContext };
          }
          return null;
        }),
        getParameter: vi.fn((param: number) => {
          if (param === 0x9246 || param === 0x1f01) return rendererName;
          return null;
        }),
      }
    : null;

  const canvas = {
    getContext: vi.fn((kind: string) => (kind === "webgl2" ? gl : null)),
  } as unknown as HTMLCanvasElement;

  return { canvas, loseContext, gl };
}

describe("terminal-webgl-gate (H277b)", () => {
  it("disables WebGL on macOS WKWebView so box-drawing glyphs stay crisp on DOM renderer", () => {
    expect(
      shouldEnableWebglRenderer({
        hostOS: "macos",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
      }),
    ).toBe(false);

    const probe = probeWebglSupport({
      hostOS: "macos",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
    });
    expect(probe).toEqual({ supported: false, reason: "macos-webkit-dom" });
  });

  it("enables WebGL2 on Windows hardware GPU and immediately releases the probe context", () => {
    const fake = createFakeCanvas("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0)");
    const probe = probeWebglSupport({
      hostOS: "windows",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0",
      createCanvas: () => fake.canvas,
    });
    expect(probe.supported).toBe(true);
    expect(probe.reason).toBe("enabled");
    expect(probe.renderer).toContain("RTX 4070");
    expect(fake.loseContext).toHaveBeenCalledTimes(1);
  });

  it("rejects software rasterizers (SwiftShader / llvmpipe / softpipe) and falls back to DOM", () => {
    for (const renderer of [
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))",
      "llvmpipe (LLVM 15.0.7, 256 bits)",
      "Gallium 0.4 on softpipe",
      "Microsoft Basic Render Driver",
    ]) {
      expect(isSoftwareWebglRenderer(renderer)).toBe(true);
      const fake = createFakeCanvas(renderer);
      const probe = probeWebglSupport({
        hostOS: "linux",
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0",
        createCanvas: () => fake.canvas,
      });
      expect(probe.supported).toBe(false);
      expect(probe.reason).toBe("software-rasterizer");
      expect(fake.loseContext).toHaveBeenCalledTimes(1);
    }
  });

  it("explicitly releases active WebGL contexts on canvases before dispose", () => {
    const container = document.createElement("div");
    const canvas = document.createElement("canvas");
    const loseContext = vi.fn();
    vi.spyOn(canvas, "getContext").mockImplementation(((kind: string) => {
      if (kind === "webgl2") {
        return {
          getExtension: (ext: string) => (ext === "WEBGL_lose_context" ? { loseContext } : null),
        };
      }
      return null;
    }) as typeof canvas.getContext);
    container.appendChild(canvas);

    releaseWebglContexts(container);
    expect(loseContext).toHaveBeenCalledTimes(1);
  });
});
