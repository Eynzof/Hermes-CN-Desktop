import { useMemo, useState } from "react";
import type { UiTurnStats } from "@/lib/ui-store";
import { formatCompactTokPerSec } from "@/hooks/use-recent-model-speeds";
import {
  buildSpeedTrendSeries,
  extractSpeedModelOptions,
  SPEED_TREND_WINDOWS,
  type SpeedBucketPoint,
  type SpeedTrendWindow,
} from "./speed-buckets";
import s from "./model-speed-trend-chart.module.css";

export interface ModelSpeedTrendChartProps {
  turnStats: readonly UiTurnStats[];
  loading?: boolean;
  /** Optional deterministic clock override for tests. */
  nowMs?: number;
}

const SVG_WIDTH = 640;
const SVG_HEIGHT = 200;
const PAD_LEFT = 44;
const PAD_RIGHT = 16;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

function niceMaxY(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 10;
  if (rawMax <= 10) return Math.ceil(rawMax / 2) * 2;
  if (rawMax <= 50) return Math.ceil(rawMax / 10) * 10;
  if (rawMax <= 200) return Math.ceil(rawMax / 20) * 20;
  return Math.ceil(rawMax / 50) * 50;
}

function pointX(index: number, totalBuckets: number): number {
  if (totalBuckets <= 1) return PAD_LEFT + PLOT_WIDTH / 2;
  return PAD_LEFT + (index / (totalBuckets - 1)) * PLOT_WIDTH;
}

function pointY(value: number, maxY: number): number {
  const clamped = Math.max(0, Math.min(value, maxY));
  return PAD_TOP + PLOT_HEIGHT - (clamped / maxY) * PLOT_HEIGHT;
}

function segmentToPath(segment: readonly SpeedBucketPoint[], totalBuckets: number, maxY: number): string {
  return segment
    .map((point, idx) => {
      const x = pointX(point.index, totalBuckets).toFixed(1);
      const y = pointY(point.medianTokPerSec ?? 0, maxY).toFixed(1);
      return `${idx === 0 ? "M" : "L"}${x} ${y}`;
    })
    .join(" ");
}

export function ModelSpeedTrendChart({
  turnStats,
  loading = false,
  nowMs,
}: ModelSpeedTrendChartProps) {
  const [windowId, setWindowId] = useState<SpeedTrendWindow>("24h");
  const [selectedModel, setSelectedModel] = useState<string>("all");
  const [hoveredBucketIndex, setHoveredBucketIndex] = useState<number | null>(null);

  const effectiveNow = nowMs ?? Date.now();
  const modelOptions = useMemo(
    () => extractSpeedModelOptions(turnStats, effectiveNow),
    [turnStats, effectiveNow],
  );
  const effectiveModelKey = useMemo(() => {
    if (selectedModel === "all") return "all";
    return modelOptions.some((option) => option.key === selectedModel) ? selectedModel : "all";
  }, [modelOptions, selectedModel]);

  const series = useMemo(
    () => buildSpeedTrendSeries(turnStats, windowId, effectiveModelKey, effectiveNow),
    [turnStats, windowId, effectiveModelKey, effectiveNow],
  );

  const maxY = niceMaxY(series.maxTokPerSec);
  const yTicks = [0, maxY / 2, maxY];
  const sampledBuckets = useMemo(
    () => series.buckets.filter((bucket) => bucket.medianTokPerSec !== null),
    [series.buckets],
  );
  const activeBucket =
    hoveredBucketIndex !== null
      ? series.buckets[hoveredBucketIndex] ?? null
      : sampledBuckets.at(-1) ?? null;

  const xTickStep = series.buckets.length <= 24 ? 4 : 7;

  return (
    <section className={s.panel} data-testid="model-speed-trend-chart">
      <div className={s.header}>
        <div className={s.titleGroup}>
          <div className={s.titleRow}>
            <h2 className={s.title}>模型输出速度趋势</h2>
            {series.overallMedianTokPerSec !== null ? (
              <span className={s.summaryPill} data-testid="speed-trend-median">
                中位 {formatCompactTokPerSec(series.overallMedianTokPerSec)} · {series.sampleCount} 次采样
              </span>
            ) : null}
          </div>
          <p className={s.subtitle}>
            按时间桶展示实测中位输出速度（tok/s）；无采样时段保持自然断开，不补零也不跨空段连线。
          </p>
        </div>
        <div className={s.controls}>
          {modelOptions.length > 0 ? (
            <select
              aria-label="筛选速度趋势模型"
              className={s.modelSelect}
              value={effectiveModelKey}
              onChange={(event) => {
                setSelectedModel(event.target.value);
                setHoveredBucketIndex(null);
              }}
            >
              <option value="all">全部模型</option>
              {modelOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
          <div className={s.segmented} role="radiogroup" aria-label="速度趋势时间窗口">
            {SPEED_TREND_WINDOWS.map((spec) => (
              <button
                key={spec.id}
                type="button"
                role="radio"
                aria-checked={windowId === spec.id}
                data-active={windowId === spec.id ? "true" : undefined}
                onClick={() => {
                  setWindowId(spec.id);
                  setHoveredBucketIndex(null);
                }}
              >
                {spec.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {sampledBuckets.length === 0 ? (
        <div className={s.empty} data-testid="speed-trend-empty">
          {loading ? "正在读取速度采样…" : `最近 ${windowId} 内暂无输出速度采样。`}
        </div>
      ) : (
        <div className={s.chartWrap}>
          <svg
            className={s.svg}
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            role="img"
            aria-label={`最近 ${windowId} 模型输出速度趋势图`}
          >
            {/* Horizontal grid lines + Y-axis labels */}
            {yTicks.map((tick) => {
              const y = pointY(tick, maxY);
              return (
                <g key={tick}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    className={s.gridLine}
                  />
                  <text
                    x={PAD_LEFT - 8}
                    y={y + 3}
                    textAnchor="end"
                    className={s.axisText}
                  >
                    {Math.round(tick)}
                  </text>
                </g>
              );
            })}

            {/* X-axis local time ticks */}
            {series.buckets.map((bucket) => {
              const showTick =
                bucket.index === 0 ||
                bucket.index === series.buckets.length - 1 ||
                bucket.index % xTickStep === 0;
              if (!showTick) return null;
              return (
                <text
                  key={bucket.index}
                  x={pointX(bucket.index, series.buckets.length)}
                  y={SVG_HEIGHT - 8}
                  textAnchor="middle"
                  className={s.axisText}
                >
                  {bucket.axisLabel}
                </text>
              );
            })}

            {/* Contiguous non-null polyline segments (gaps stay visually broken) */}
            {series.segments
              .filter((segment) => segment.length >= 2)
              .map((segment) => (
                <path
                  key={`seg-${segment[0]!.index}`}
                  d={segmentToPath(segment, series.buckets.length, maxY)}
                  className={s.linePath}
                  data-testid="speed-trend-segment"
                />
              ))}

            {/* Individual sampled bucket points (ensures isolated buckets between gaps stay visible) */}
            {sampledBuckets.map((bucket) => {
              const cx = pointX(bucket.index, series.buckets.length);
              const cy = pointY(bucket.medianTokPerSec!, maxY);
              const isActive = activeBucket?.index === bucket.index;
              return (
                <circle
                  key={`pt-${bucket.index}`}
                  cx={cx}
                  cy={cy}
                  r={isActive ? 4 : 3}
                  className={s.pointDot}
                  data-active={isActive ? "true" : undefined}
                  data-testid="speed-trend-point"
                  data-bucket-index={bucket.index}
                  tabIndex={0}
                  aria-label={`${bucket.rangeLabel}：${formatCompactTokPerSec(bucket.medianTokPerSec!)}（${bucket.sampleCount} 次采样）`}
                  onMouseEnter={() => setHoveredBucketIndex(bucket.index)}
                  onFocus={() => setHoveredBucketIndex(bucket.index)}
                />
              );
            })}
          </svg>

          {activeBucket && activeBucket.medianTokPerSec !== null ? (
            <div className={s.inspectorBar} data-testid="speed-trend-inspector">
              <span>{activeBucket.rangeLabel}</span>
              <span>
                {formatCompactTokPerSec(activeBucket.medianTokPerSec)} · {activeBucket.sampleCount} 次采样
              </span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
