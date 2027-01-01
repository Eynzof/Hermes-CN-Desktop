/// <reference path="../styles.d.ts" />
/**
 * Offline 2× Retina Privacy-Safe Memory Plate studio (`生成星图名片`).
 * - Pure frontend Canvas2D rendering (zero uploads, zero EXIF)
 * - Strictly defaults to `shape` (`仅形状`): zero text, zero titles, ±6px coordinate jitter
 * - Pre-export green/amber/red privacy audit seal + real PNG `toBlob` download
 * - Resolves Dark/Light engraving palette strictly from `--h-*` CSS custom properties
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { hashNodeUid, ORRERY_RING_RADII, type GraphDataset } from "../notesGraph";
import type { WikiJourneyDto } from "../notes";
import { formatDateYmd } from "../observatory-helpers";
import type { NodePositionSnapshot } from "./useWikiGraphCanvas";
import { readGraphThemeColors, withAlpha } from "./wiki-graph-theme";

export type PlatePrivacyMode = "shape" | "select" | "full";
export type PlateRatio = "1:1" | "3:4" | "16:9";
export type PlateTheme = "dark" | "light";

export interface WikiMemoryPlateModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly dataset: GraphDataset;
  readonly positions: readonly NodePositionSnapshot[];
  readonly journey: WikiJourneyDto | null;
  readonly onClose: () => void;
  readonly onExportGalaxy?: (() => void) | undefined;
  readonly onExported?: ((mode: PlatePrivacyMode) => void) | undefined;
}

const RATIO_DIMS: Readonly<Record<PlateRatio, readonly [number, number]>> = {
  "1:1": [960, 960],
  "3:4": [900, 1200],
  "16:9": [1440, 810],
};

export function WikiMemoryPlateModal(props: WikiMemoryPlateModalProps) {
  if (!props.open) return null;
  return <WikiMemoryPlateModalInner {...props} />;
}

function WikiMemoryPlateModalInner({
  title,
  dataset,
  positions,
  journey,
  onClose,
  onExportGalaxy,
  onExported,
}: WikiMemoryPlateModalProps) {
  const [privacy, setPrivacy] = useState<PlatePrivacyMode>("shape");
  const [ratio, setRatio] = useState<PlateRatio>("1:1");
  const [theme, setTheme] = useState<PlateTheme>("dark");
  const [fullArchiveConfirmed, setFullArchiveConfirmed] = useState(false);

  const candidateStars = useMemo(() => {
    return [...dataset.nodes]
      .filter((n) => n.isNorthStar || n.isHub || n.degree > 0)
      .sort((a, b) => (b.isNorthStar ? 100 : 0) + b.degree - ((a.isNorthStar ? 100 : 0) + a.degree))
      .slice(0, 8);
  }, [dataset.nodes]);

  const [exposedUids, setExposedUids] = useState<ReadonlySet<string>>(
    () => new Set(candidateStars.slice(0, 3).map((n) => n.uid)),
  );

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const darkProbeRef = useRef<HTMLDivElement>(null);
  const lightProbeRef = useRef<HTMLDivElement>(null);

  const totalActiveFacts = useMemo(
    () => journey?.activeBlocks ?? dataset.nodes.reduce((sum, n) => sum + n.activeBlockCount, 0),
    [dataset.nodes, journey?.activeBlocks],
  );
  const totalEvolutions = useMemo(
    () => journey?.supersededBlocks ?? dataset.nodes.reduce((sum, n) => sum + n.supersededBlockCount, 0),
    [dataset.nodes, journey?.supersededBlocks],
  );
  const companionDays = journey?.companionDays ?? 0;
  const humanDecisions = journey?.humanDecisions ?? 0;

  const renderPlate = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let g: CanvasRenderingContext2D | null = null;
    try {
      g = canvas.getContext("2d");
    } catch {
      g = null;
    }
    if (!g) return;

    const [W, H] = RATIO_DIMS[ratio];
    canvas.width = W;
    canvas.height = H;

    const probe = theme === "dark" ? darkProbeRef.current : lightProbeRef.current;
    const colors = readGraphThemeColors(probe);

    g.fillStyle = colors.bg;
    g.fillRect(0, 0, W, H);

    // Architectural plate inner hairline frame.
    g.strokeStyle = colors.pillBorder;
    g.lineWidth = 1.5;
    g.strokeRect?.(28, 28, W - 56, H - 56);

    const allowText = privacy !== "shape";

    // Subtle optical pinhole pattern inside plate.
    g.fillStyle = withAlpha(colors.ink, theme === "dark" ? 0.06 : 0.07);
    const pinholeBottom = allowText ? H - 140 : H - 40;
    for (let x = 52; x < W - 40; x += 28) {
      for (let y = 52; y < pinholeBottom; y += 28) {
        g.fillRect(x, y, 1.4, 1.4);
      }
    }

    // Header colophon (strictly skipped in zero-text "shape" mode).
    if (allowText) {
      g.fillStyle = colors.ink;
      g.font = '600 22px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
      g.textAlign = "left";
      g.textBaseline = "alphabetic";
      g.fillText(title.toUpperCase(), 54, 78);

      const plateCode = String(Math.max(1, companionDays)).padStart(3, "0");
      const firstLabel = formatDateYmd(journey?.firstAtExclMigration ?? journey?.firstAt);
      const todayLabel = formatDateYmd(Date.now());
      const spanText =
        firstLabel !== "—" ? `№ ${plateCode} · ${firstLabel} → ${todayLabel}` : `№ ${plateCode} · ${todayLabel}`;

      g.fillStyle = colors.ink3;
      g.font = '500 13px "SF Mono", Menlo, Monaco, Consolas, monospace';
      g.textAlign = "right";
      g.fillText(spanText, W - 54, 76);
    }

    // Star geometry centered in the plate frame.
    const cx = W / 2;
    const cy = allowText ? (H - 120) / 2 + 24 : H / 2;
    const pts =
      positions.length > 0
        ? positions
        : dataset.nodes.map((n, i) => {
            const a = -Math.PI / 2 + i * 2.399963229728653;
            const r = n.ring === 0 ? 108 : n.ring === 1 ? 204 : 304;
            return {
              uid: n.uid,
              title: n.title,
              x: Math.cos(a) * r,
              y: Math.sin(a) * r,
              isNorthStar: n.isNorthStar,
              isHub: n.isHub,
              degree: n.degree,
            };
          });

    let maxExtent = 340;
    for (const p of pts) {
      maxExtent = Math.max(maxExtent, Math.abs(p.x) + 40, Math.abs(p.y) + 40);
    }
    const sc = Math.min((W - 180) / (maxExtent * 2), (H - 280) / (maxExtent * 2));
    // Strict ±6px anti-fingerprint coordinate jitter in default `shape` mode.
    const jitter = privacy === "shape" ? 6 : 0;

    g.save?.();
    ORRERY_RING_RADII.forEach((radius, idx) => {
      g.beginPath();
      g.setLineDash?.(idx > 0 ? [3, 7] : []);
      g.arc(cx, cy, radius * sc, 0, Math.PI * 2);
      g.strokeStyle = idx === 0 ? colors.ringSolid : colors.ringDashed;
      g.lineWidth = 1;
      g.stroke();
    });
    g.restore?.();

    const projected = new Map<string, readonly [number, number]>();
    for (const n of pts) {
      const jx = jitter ? (hashNodeUid(`${n.uid}:px`) - 0.5) * jitter * 2 : 0;
      const jy = jitter ? (hashNodeUid(`${n.uid}:py`) - 0.5) * jitter * 2 : 0;
      projected.set(n.uid, [cx + n.x * sc + jx, cy + n.y * sc + jy]);
    }

    // Batched edges.
    g.save?.();
    g.strokeStyle = withAlpha(colors.ink, 0.16);
    g.lineWidth = 1;
    g.beginPath();
    for (const e of dataset.edges) {
      const pa = projected.get(e.source);
      const pb = projected.get(e.target);
      if (!pa || !pb) continue;
      g.moveTo(pa[0], pa[1]);
      g.lineTo(pb[0], pb[1]);
    }
    g.stroke();
    g.restore?.();

    // Origin "我" core.
    g.beginPath();
    g.arc(cx, cy, 11, 0, Math.PI * 2);
    g.fillStyle = colors.ink;
    g.fill();
    g.beginPath();
    g.arc(cx, cy, 17, 0, Math.PI * 2);
    g.strokeStyle = colors.meRing;
    g.stroke();

    // Stars & privacy-filtered titles.
    for (const n of pts) {
      const coord = projected.get(n.uid);
      if (!coord) continue;
      const [nx, ny] = coord;
      const r = n.isNorthStar ? 6.4 : n.isHub ? 5.2 : 3.4;
      g.beginPath();
      g.arc(nx, ny, r, 0, Math.PI * 2);
      g.fillStyle = n.isNorthStar ? colors.ink : colors.ink3;
      g.fill();
      if (n.isNorthStar) {
        g.beginPath();
        g.arc(nx, ny, r + 4.4, 0, Math.PI * 2);
        g.strokeStyle = colors.northStarRing;
        g.stroke();
      }
      const showLabel =
        (privacy === "select" && exposedUids.has(n.uid)) ||
        (privacy === "full" && (n.isNorthStar || n.isHub));
      if (showLabel) {
        g.font = '600 13px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
        g.fillStyle = colors.ink;
        g.textAlign = "center";
        g.fillText(n.title, nx, ny + r + 18);
      }
    }

    // Bottom Swiss architectural metrics strip (strictly omitted in zero-text "shape" mode).
    if (allowText) {
      const fy = H - 108;
      g.strokeStyle = colors.pillBorder;
      g.beginPath();
      g.moveTo(54, fy);
      g.lineTo(W - 54, fy);
      g.stroke();

      const cols: ReadonlyArray<readonly [string, string]> = [
        ["陪伴天数", `${companionDays} 天`],
        ["星节点", String(dataset.nodes.length)],
        ["记得的事", String(totalActiveFacts)],
        ["改过的想法", String(totalEvolutions)],
        ["亲自决定", `${humanDecisions} 次`],
      ];
      const colW = (W - 108) / cols.length;
      cols.forEach(([label, val], i) => {
        const bx = 54 + i * colW;
        g.textAlign = "left";
        g.font = '600 20px "SF Mono", Menlo, Monaco, Consolas, monospace';
        g.fillStyle = colors.ink;
        g.fillText(val, bx, fy + 38);
        g.font = '500 12px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
        g.fillStyle = colors.ink3;
        g.fillText(label, bx, fy + 58);
      });

      if (privacy === "full") {
        g.fillStyle = colors.err;
        g.font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
        g.textAlign = "right";
        // Place cleanly above the footer divider so it never collides with the 5th metric column on 1:1 / 3:4 / 16:9.
        g.fillText("含私人内容 · 仅限本机留存", W - 54, fy - 14);
      }
    }
  }, [
    companionDays,
    dataset.edges,
    dataset.nodes,
    exposedUids,
    humanDecisions,
    journey?.firstAt,
    journey?.firstAtExclMigration,
    positions,
    privacy,
    ratio,
    theme,
    title,
    totalActiveFacts,
    totalEvolutions,
  ]);

  useEffect(() => {
    renderPlate();
  }, [renderPlate]);

  const exposedTitles = candidateStars
    .filter((n) => exposedUids.has(n.uid))
    .map((n) => n.title);

  const toggleExposed = (uid: string) => {
    setExposedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else if (next.size < 5) next.add(uid);
      return next;
    });
  };

  const handleDownload = () => {
    if (privacy === "full" && !fullArchiveConfirmed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const filename = `memory-plate-${String(Math.max(1, companionDays)).padStart(3, "0")}-${privacy}.png`;
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        onExported?.(privacy);
      }, "image/png");
    } else {
      onExported?.(privacy);
    }
  };

  return (
    <div
      className="wk-modal-scrim"
      data-testid="memory-plate-modal"
      role="dialog"
      aria-modal="true"
      aria-label="生成星图名片"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Hidden theme probe elements to resolve --h-* tokens cleanly for dark/light engraving. */}
      <div ref={darkProbeRef} data-theme="dark-modern" className="wk-sr-only" aria-hidden="true" />
      <div ref={lightProbeRef} data-theme="light-modern" className="wk-sr-only" aria-hidden="true" />

      <div className="wk-modal-box wk-plate-modal">
        <div className="wk-modal-head">
          <div>
            <h3 className="wk-modal-title">生成星图名片</h3>
            <p className="wk-modal-sub">本地离线渲染，不上传云端，默认隐藏所有文字与隐私内容。</p>
          </div>
          <button
            type="button"
            className="wk-icon-btn"
            data-testid="plate-modal-close"
            aria-label="关闭名片弹窗"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="wk-plate-body">
          <div className="wk-plate-preview">
            <canvas
              ref={canvasRef}
              className="wk-plate-canvas"
              data-testid="memory-plate-canvas"
              width={960}
              height={960}
            />
          </div>

          <div className="wk-plate-controls">
            <div className="wk-ctrl-group">
              <div className="wk-ctrl-label">隐私保护档位（默认仅形状）</div>
              <div className="wk-seg-row" role="radiogroup" aria-label="隐私保护档位">
                <button
                  type="button"
                  role="radio"
                  aria-checked={privacy === "shape"}
                  data-testid="plate-privacy-shape"
                  data-active={privacy === "shape" ? "true" : undefined}
                  className="wk-seg-opt"
                  onClick={() => setPrivacy("shape")}
                >
                  仅形状
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={privacy === "select"}
                  data-testid="plate-privacy-select"
                  data-active={privacy === "select" ? "true" : undefined}
                  className="wk-seg-opt"
                  onClick={() => setPrivacy("select")}
                >
                  精选公开星
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={privacy === "full"}
                  data-testid="plate-privacy-full"
                  data-active={privacy === "full" ? "true" : undefined}
                  className="wk-seg-opt"
                  onClick={() => {
                    setPrivacy("full");
                    setFullArchiveConfirmed(false);
                  }}
                >
                  仅本机存档
                </button>
              </div>

              {privacy === "shape" ? (
                <div className="wk-privacy-seal wk-privacy-seal--ok" data-testid="plate-privacy-seal" data-level="ok">
                  零文字渲染：隐藏全部 {dataset.nodes.length} 个主题名称、日期、计数与本机路径，并对星位坐标做防指纹微抖动。
                </div>
              ) : privacy === "select" ? (
                <div className="wk-privacy-seal wk-privacy-seal--warn" data-testid="plate-privacy-seal" data-level="warn">
                  当前仅公开以下 {exposedTitles.length} 个标题：{exposedTitles.join("、") || "未勾选"}；其余内容全部隐去。
                </div>
              ) : (
                <div className="wk-privacy-seal wk-privacy-seal--danger" data-testid="plate-privacy-seal" data-level="danger">
                  本档位包含真实主题标题，已加印「含私人内容」角标，仅建议本机留档，勿直接公开发布。
                </div>
              )}

              {privacy === "select" && candidateStars.length > 0 ? (
                <div className="wk-expose-list" data-testid="plate-expose-list">
                  {candidateStars.map((n) => (
                    <button
                      key={n.uid}
                      type="button"
                      className="wk-filter-pill"
                      data-active={exposedUids.has(n.uid) ? "true" : undefined}
                      onClick={() => toggleExposed(n.uid)}
                    >
                      {n.title}
                    </button>
                  ))}
                </div>
              ) : null}

              {privacy === "full" ? (
                <label className="wk-confirm-check">
                  <input
                    type="checkbox"
                    data-testid="plate-full-confirm"
                    checked={fullArchiveConfirmed}
                    onChange={(e) => setFullArchiveConfirmed(e.target.checked)}
                  />
                  <span>我确认此图含真实主题名称，仅用于本机存档</span>
                </label>
              ) : null}
            </div>

            <div className="wk-ctrl-group">
              <div className="wk-ctrl-label">画幅比例</div>
              <div className="wk-seg-row">
                {(
                  [
                    ["1:1", "1:1 方图"],
                    ["3:4", "3:4 竖图"],
                    ["16:9", "16:9 宽屏"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    className="wk-seg-opt"
                    data-testid={`plate-ratio-${val}`}
                    data-active={ratio === val ? "true" : undefined}
                    onClick={() => setRatio(val)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="wk-ctrl-group">
              <div className="wk-ctrl-label">版画底色</div>
              <div className="wk-seg-row wk-seg-row--cols-2">
                <button
                  type="button"
                  className="wk-seg-opt"
                  data-testid="plate-theme-dark"
                  data-active={theme === "dark" ? "true" : undefined}
                  onClick={() => setTheme("dark")}
                >
                  深色炭黑版画
                </button>
                <button
                  type="button"
                  className="wk-seg-opt"
                  data-testid="plate-theme-light"
                  data-active={theme === "light" ? "true" : undefined}
                  onClick={() => setTheme("light")}
                >
                  浅色纸白版画
                </button>
              </div>
            </div>

            <div className="wk-plate-spacer" />

            {onExportGalaxy && (
              <button
                type="button"
                className="wk-btn wk-plate-export-btn"
                data-testid="galaxy-export"
                onClick={() => {
                  onExportGalaxy();
                  onClose();
                }}
              >
                导出当前星图（无文字）
              </button>
            )}

            <button
              type="button"
              className="wk-btn wk-btn--primary wk-plate-export-btn"
              data-testid="plate-export-btn"
              disabled={privacy === "full" && !fullArchiveConfirmed}
              onClick={handleDownload}
            >
              导出高清 PNG 名片
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
