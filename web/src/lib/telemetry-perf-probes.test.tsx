// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNativeWindowHidden } from "./app-visibility";
import {
  markWebBootStart, markBridgeAnchor, markVersionRequest, markVersionVerified, markUiStoreReady, markAppImportStart,
  markAppImported, finishStartup,
} from "./startup-perf";
import { __resetTelemetryGateForTests } from "./telemetry-gate";
import { clearPerfTelemetryState, flushPerfTelemetryBucket } from "./telemetry-perf";
import { gatewayConnectTimer, installPerfProbes, notePerfActivity, schedulePerfCheck } from "./telemetry-perf-probes";
import { PerfNavigation, perfRouteScope, useChatOpenPerf } from "./telemetry-perf-routes";
import { readGlobalV3State } from "./telemetry-store";
import { __resetUiStoreForTests } from "./ui-store";

vi.mock("web-vitals", () => ({
  onFCP: (cb: (metric: { value: number }) => void) => cb({ value: 1799 }),
  onLCP: () => { throw new Error("unsupported"); },
  onINP: (cb: (metric: { value: number }) => void) => cb({ value: 210 }),
}));

let ms = 0;
let stop: (() => void) | undefined;
const frames = new Map<number, FrameRequestCallback>();
function frame(at: number) {
  ms = at;
  const scheduled = Array.from(frames.values());
  frames.clear();
  for (const fn of scheduled) fn(at);
}
function snapshot() {
  flushPerfTelemetryBucket();
  return readGlobalV3State().perf ?? [];
}

beforeEach(() => {
  __resetUiStoreForTests();
  __resetTelemetryGateForTests();
  clearPerfTelemetryState();
  setNativeWindowHidden(false);
  ms = 0;
  let id = 0;
  vi.useFakeTimers();
  vi.stubGlobal("PerformanceObserver", undefined);
  vi.spyOn(performance, "now").mockImplementation(() => ms);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  cleanup();
  document.getElementById("root")?.remove();
  clearPerfTelemetryState();
  setNativeWindowHidden(false);
  frames.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("desktop startup alignment", () => {
  it.each(["cold_after_update", "upgrade_install", "warm_attach", "failed"] as const)(
    "aligns late reads without adding the session lifetime twice (%s)", scope => {
      const record = vi.fn();
      markWebBootStart();
      ms = 50;
      markBridgeAnchor({
        phase: "ready", message: "private", elapsedMs: 800, anchorNowMs: 1200,
        rustEnvMs: 400, rustCoreMs: 400, rustInstallMs: scope === "upgrade_install" ? 99 : 0,
        firstLaunchAfterUpdate: true,
        launchKind: scope === "failed" || scope === "cold_after_update" ? "cold_start" : scope,
      }, true);
      ms = 100;
      markVersionRequest(50);
      markVersionVerified(scope === "failed");
      ms = 120;
      markUiStoreReady();
      ms = 130;
      markAppImportStart();
      ms = 190;
      markAppImported();
      ms = 300;
      finishStartup(record);
      finishStartup(record);
      expect(record).toHaveBeenCalledTimes(scope === "upgrade_install" ? 7 : 6);
      expect(record).toHaveBeenCalledWith("api_latency_ms", "api_version", 50);
      expect(record).toHaveBeenCalledWith("startup_total_ms", scope, 1450);
      expect(record).toHaveBeenCalledWith("startup_bridge_gate_ms", scope, 470);
      expect(record).toHaveBeenCalledWith("startup_web_screen_ms", scope, 170);
      expect(JSON.stringify(record.mock.calls)).not.toContain("private");
    },
  );

  it("does not count the recovered renderer of the same native process", () => {
    const record = vi.fn();
    markWebBootStart();
    markBridgeAnchor({ phase: "ready", message: "", launchKind: "cold_start", anchorNowMs: 60000, elapsedMs: 1000 }, false);
    finishStartup(record);
    expect(record).not.toHaveBeenCalled();
  });
});

describe("interaction bursts and optional observers", () => {
  it("does no idle work, skips the first frame after restore, and stops after inactivity", () => {
    stop = installPerfProbes();
    expect(frames.size).toBe(0);
    window.dispatchEvent(new Event("wheel"));
    notePerfActivity();
    expect(frames.size).toBe(1);
    frame(10);
    frame(26.9);
    frame(76.9);
    setNativeWindowHidden(true);
    notePerfActivity();
    expect(frames.size).toBe(0);
    setNativeWindowHidden(false);
    ms = 9000;
    window.dispatchEvent(new Event("keydown"));
    frame(9001);
    frame(9034);
    frame(11000);
    expect(frames.size).toBe(0);
    expect(snapshot()).toEqual([{ m: "frame_jank_ms", s: "active", n: 3, sum: 100, b: [[1, 1], [2, 1], [3, 1]] }]);
  });

  it("gates five-minute footprint sampling by native visibility", async () => {
    const webMemoryStatus = vi.fn(async () => ({ footprint: 256.6 * 1048576 }));
    vi.stubGlobal("hermesDesktop", { webMemoryStatus });
    stop = installPerfProbes();
    setNativeWindowHidden(true);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(webMemoryStatus).not.toHaveBeenCalled();
    setNativeWindowHidden(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(snapshot()).toContainEqual({ m: "webview_mem_mb", s: "main", n: 1, sum: 257, b: [[2, 1]] });
  });

  it("isolates unsupported web vitals", async () => {
    vi.stubGlobal("PerformanceObserver", class {});
    stop = installPerfProbes();
    await vi.dynamicImportSettled();
    expect(snapshot().map(x => x.m)).toEqual(["web_vital_fcp_ms", "web_vital_inp_ms"]);
  });

  it("times each open only after a dial and lets the initial check be cancelled or run at zero jitter", () => {
    const timeConnect = gatewayConnectTimer();
    timeConnect("open");
    timeConnect("connecting");
    ms = 568;
    timeConnect("open");
    timeConnect("open");
    expect(snapshot()).toEqual([{ m: "api_latency_ms", s: "api_ws_connect", sum: 568, n: 1, b: [[8, 1]] }]);
    const check = vi.fn();
    schedulePerfCheck(check, 100)();
    schedulePerfCheck(check, 0);
    vi.advanceTimersByTime(100);
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe("route paint and message readiness", () => {
  it("only emits fixed route scopes", () => {
    expect(perfRouteScope("/tasks/private")).toBe("detail");
    expect(perfRouteScope("/plugins")).toBe("plugins");
    expect(perfRouteScope("/im/setup")).toBe("im_onboarding");
    expect(perfRouteScope("/projects/private")).toBe("projects");
    expect(perfRouteScope("/unknown/private")).toBe("other");
  });

  it("excludes Suspense fallbacks and records first and switched chats exactly once", async () => {
    stop = installPerfProbes();
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    let navigate!: ReturnType<typeof useNavigate>;
    function Screen({ ready }: { ready: boolean }) {
      navigate = useNavigate();
      useChatOpenPerf(ready);
      return ready ? <section /> : <div data-route-loading="true" />;
    }
    const tree = (ready: boolean) => (
      <MemoryRouter initialEntries={["/tasks/first"]}>
        <PerfNavigation><Screen ready={ready} /></PerfNavigation>
      </MemoryRouter>
    );
    const view = render(tree(false), { container: root });
    frame(100);
    expect(snapshot()).toEqual([]);
    await act(async () => view.rerender(tree(true)));
    frame(150);
    await act(async () => navigate("/tasks/second"));
    frame(205);
    frame(221);
    const metrics = snapshot();
    expect(metrics.find(m => m.m === "route_load_ms")).toMatchObject({ s: "detail", n: 2, sum: 205 });
    expect(metrics.filter(m => m.m === "chat_open_ms")).toEqual([
      { m: "chat_open_ms", s: "first_open", n: 1, sum: 150, b: [[5, 1]] },
      { m: "chat_open_ms", s: "switch", n: 1, sum: 55, b: [[3, 1]] },
    ]);
  });
});
