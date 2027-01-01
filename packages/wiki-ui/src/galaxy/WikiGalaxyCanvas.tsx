import { useImperativeHandle, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { computeOrreryInitialPosition } from "../notesGraph";
import type { WikiGraphCameraControls } from "../components/useWikiGraphCanvas";
import type { GalaxyController } from "./galaxy-controller";
import type { GalaxyOptions, Navigation } from "./galaxy-types";
import "./galaxy.css";

type Props = GalaxyOptions & {
  controls: WikiGraphCameraControls;
  controllerRef: MutableRefObject<GalaxyController | null>;
  nav: Navigation;
  exportRef: MutableRefObject<(() => void) | null>;
};

export function WikiGalaxyCanvas({ controls, controllerRef, nav, exportRef, ...props }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const poolRef = useRef<HTMLDivElement>(null);
  const [exportStatus, setExportStatus] = useState("");
  const latest = useRef(props);
  const messageTimer = useRef(0);
  const cinema = nav.mode === "cinema";
  useLayoutEffect(() => {
    latest.current = props;
    controllerRef.current?.update(props);
  });

  // Use a fresh element for 2D after failure. Browsers bind a canvas permanently to
  // the first successful context type, even after a WebGL context is lost.
  useLayoutEffect(() => {
    const canvas = canvasRef.current!,
      pool = poolRef.current!;
    let gl: WebGL2RenderingContext | null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: true,
        stencil: false,
        powerPreference: "high-performance",
      });
    } catch {
      gl = null;
    }
    if (!gl || typeof gl.createShader !== "function") {
      latest.current.onFallback();
      return;
    }
    const context = gl;
    let active = true;
    const pending: Array<(api: GalaxyController) => void> = [];
    function run(fn: (api: GalaxyController) => void) {
      if (controllerRef.current) fn(controllerRef.current);
      else if (active) {
        pending.push(fn);
        if (pending.length > 48) pending.shift();
      }
    }
    controls.fitViewRef.current = () => run((api) => api.back());
    controls.zoomByRef.current = (factor) => run((api) => api.zoomBy(factor));
    controls.centerOnNodeRef.current = (uid) => run((api) => api.center(uid));
    controls.ensureNodeVisibleRef.current = (uid) => run((api) => api.center(uid));
    controls.triggerSonarRef.current = (uid, color) => run((api) => api.sonar(uid, color));
    controls.launchCometsRef.current = (ids) => run((api) => api.recall(ids));
    controls.startArrivalAnimRef.current = (ids) => run((api) => api.arrival(ids));
    controls.startMigrationSweepRef.current = () => run((api) => api.sweep());
    controls.skipAnimsRef.current = () => run((api) => api.skip());
    controls.getPositionsRef.current = () => {
      if (controllerRef.current) return controllerRef.current.positions();
      // A plate can be requested while the renderer chunk is still in transit.
      const { nodes } = latest.current.dataset;
      let nextPin = 0;
      const pins = nodes.filter((node) => node.ring === 0).length;
      return nodes.map((node, i) => {
        const { uid, title, isHub, isNorthStar, degree } = node;
        const point = computeOrreryInitialPosition(
          node,
          i,
          nodes.length,
          node.ring === 0 ? nextPin++ : 0,
          pins,
        );
        return { uid, title, isHub, isNorthStar, degree, ...point };
      });
    };
    void import("./galaxy-controller")
      .then(({ createGalaxy }) => {
        if (!active) return;
        const api = createGalaxy(canvas, context, pool, latest.current);
        controllerRef.current = api;
        for (const fn of pending.splice(0)) fn(api);
      })
      .catch(() => {
        if (active) latest.current.onFallback();
      });
    return () => {
      active = false;
      window.clearTimeout(messageTimer.current);
      controllerRef.current?.dispose();
      controllerRef.current = null;
      for (const ref of Object.values(controls)) ref.current = null;
    };
  }, [controllerRef]);

  useImperativeHandle(
    exportRef,
    () => () => {
      const report = (ok: boolean) => {
        setExportStatus(ok ? "已生成无字星图" : "暂时无法生成星图，请稍后再试");
        window.clearTimeout(messageTimer.current);
        messageTimer.current = window.setTimeout(() => setExportStatus(""), 3000);
      };
      if (controllerRef.current) controllerRef.current.exportImage(report);
      else report(false);
    },
    [controllerRef],
  );
  return (
    <>
      <canvas
        ref={canvasRef}
        className="wk-graph-canvas wk-galaxy-canvas"
        data-testid="knowledge-graph-canvas"
        aria-label="记忆星图"
      />
      <div ref={poolRef} className="wk-galaxy-labels" hidden={cinema || props.privacyMasked}>
        {Array.from({ length: 14 }, (_, i) => (
          <button type="button" key={i} className="wk-galaxy-label" hidden />
        ))}
      </div>
      <div
        className="wk-galaxy-panel"
        data-cinema={cinema || undefined}
        data-drawer={Boolean(props.selectedUid) || undefined}
      >
        {cinema ? (
          <button
            type="button"
            className="wk-btn wk-btn--xs"
            onClick={() => controllerRef.current?.showcase()}
          >
            退出展示
          </button>
        ) : nav.domain || nav.planet ? (
          <nav className="wk-galaxy-crumbs" aria-label="星图层级">
            <button type="button" onClick={() => controllerRef.current?.back()}>
              银河全景
            </button>
            {nav.domain && (
              <>
                <span aria-hidden="true">›</span>
                <button type="button" onClick={() => controllerRef.current?.back(true)}>
                  {props.privacyMasked ? "领域" : nav.domain}
                </button>
              </>
            )}
            {nav.planet && (
              <>
                <span aria-hidden="true">›</span>
                <span>{props.privacyMasked ? "主题" : nav.planet}</span>
              </>
            )}
          </nav>
        ) : null}
      </div>
      {exportStatus && (
        <div className="wk-galaxy-status" role="status">
          {exportStatus}
        </div>
      )}
    </>
  );
}
