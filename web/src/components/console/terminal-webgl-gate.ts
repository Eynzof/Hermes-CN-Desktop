import { detectHostOS, type HostOS } from "@/lib/runtime";

export type WebglGateReason =
  | "enabled"
  | "macos-webkit-dom"
  | "no-webgl2"
  | "software-rasterizer"
  | "probe-error";

export interface WebglProbeResult {
  supported: boolean;
  reason: WebglGateReason;
  renderer?: string;
}

export interface WebglProbeEnvironment {
  hostOS?: HostOS;
  userAgent?: string;
  createCanvas?: () => HTMLCanvasElement;
}

const SOFTWARE_RENDERER_PATTERN =
  /swiftshader|llvmpipe|softpipe|mesa\s+offscreen|microsoft\s+basic\s+render|angle.*swiftshader/i;

export function isSoftwareWebglRenderer(renderer: string | null | undefined): boolean {
  if (!renderer) return false;
  return SOFTWARE_RENDERER_PATTERN.test(renderer);
}

export function isAppleWebKitEngine(userAgent: string): boolean {
  const ua = userAgent.toLowerCase();
  return ua.includes("applewebkit") && !ua.includes("chrome/") && !ua.includes("chromium/") && !ua.includes("edg/");
}

/**
 * Platform rendering gate for `@xterm/addon-webgl`.
 *
 * macOS WKWebView defaults to the optimized DOM renderer because WebKit's
 * WebGL texture atlas corrupts Unicode box-drawing characters (`╔╗║╚╝`).
 * Windows WebView2 and Linux Chromium/WebKitGTK proceed to hardware probe.
 */
export function shouldEnableWebglRenderer(env: WebglProbeEnvironment = {}): boolean {
  const hostOS = env.hostOS ?? detectHostOS();
  if (hostOS === "macos") return false;
  const userAgent =
    env.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent || "" : "");
  if (userAgent && isAppleWebKitEngine(userAgent) && hostOS === "unknown") {
    return false;
  }
  return hostOS === "windows" || hostOS === "linux";
}

export function probeWebglSupport(env: WebglProbeEnvironment = {}): WebglProbeResult {
  if (!shouldEnableWebglRenderer(env)) {
    return { supported: false, reason: "macos-webkit-dom" };
  }

  try {
    const canvas =
      env.createCanvas?.() ??
      (typeof document !== "undefined" ? document.createElement("canvas") : null);
    if (!canvas) {
      return { supported: false, reason: "no-webgl2" };
    }

    const gl = canvas.getContext("webgl2", {
      failIfMajorPerformanceCaveat: true,
    }) as WebGL2RenderingContext | null;
    if (!gl) {
      return { supported: false, reason: "no-webgl2" };
    }

    let renderer = "";
    try {
      const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
      if (debugInfo) {
        const unmasked = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
        if (typeof unmasked === "string") renderer = unmasked;
      }
      if (!renderer) {
        const fallback = gl.getParameter(gl.RENDERER);
        if (typeof fallback === "string") renderer = fallback;
      }
    } finally {
      try {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
        // Ignore teardown failures on synthetic test contexts.
      }
    }

    if (isSoftwareWebglRenderer(renderer)) {
      return { supported: false, reason: "software-rasterizer", renderer };
    }

    return { supported: true, reason: "enabled", renderer: renderer || undefined };
  } catch {
    return { supported: false, reason: "probe-error" };
  }
}

/**
 * Proactively release any WebGL contexts owned by xterm canvases before
 * disposing the addon/terminal so rapid tab open/close cycles never exhaust
 * WebView2's active WebGL context ceiling.
 */
export function releaseWebglContexts(container: HTMLElement | null): void {
  if (!container) return;
  const canvases = container.querySelectorAll("canvas");
  for (const canvas of Array.from(canvases)) {
    for (const kind of ["webgl2", "webgl"] as const) {
      try {
        const gl = canvas.getContext(kind) as WebGLRenderingContext | WebGL2RenderingContext | null;
        if (gl) {
          gl.getExtension("WEBGL_lose_context")?.loseContext();
          break;
        }
      } catch {
        // Canvas may already be bound to a 2d context or detached.
      }
    }
  }
}
