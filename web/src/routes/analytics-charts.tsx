import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  AnalyticsDailyPoint,
  AnalyticsModelView,
  AnalyticsPerformanceDailyPoint,
} from "@/lib/analytics";
import { formatTokens } from "@/lib/format";
import s from "./analytics.module.css";

const MODEL_COLORS = [
  "var(--h-accent)",
  "var(--sky)",
  "var(--h-ok)",
  "var(--h-warn)",
  "var(--plum)",
  "var(--h-err)",
  "var(--h-text-3)",
];
const POSITIVE_CHART_INITIAL_DIMENSION = { width: 1, height: 1 };

function formatInteger(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(Math.round(value));
}

function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name?: string | number; value?: unknown; color?: string; dataKey?: string | number }>;
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className={s.tooltip}>
      <div className={s.tooltipTitle}>{label}</div>
      {payload.map((item) => {
        const value = typeof item.value === "number" ? item.value : 0;
        const key = String(item.dataKey ?? item.name ?? "");
        return (
          <div key={`${key}-${String(item.name)}`} className={s.tooltipRow}>
            <span className={s.tooltipDot} style={{ background: item.color }} />
            <span>{item.name}</span>
            <strong>{formatTokens(value)}</strong>
          </div>
        );
      })}
    </div>
  );
}

function CacheTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name?: string | number; value?: unknown; color?: string; dataKey?: string | number }>;
  label?: string | number;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className={s.tooltip}>
      <div className={s.tooltipTitle}>{label}</div>
      {payload.map((item) => {
        const value = typeof item.value === "number" ? item.value : 0;
        const isRate = String(item.dataKey ?? "") === "cacheHitRatePercent";
        return (
          <div key={`${String(item.dataKey)}-${String(item.name)}`} className={s.tooltipRow}>
            <span className={s.tooltipDot} style={{ background: item.color }} />
            <span>{item.name}</span>
            <strong>{isRate ? `${value.toFixed(1)}%` : formatTokens(value)}</strong>
          </div>
        );
      })}
    </div>
  );
}

function ModelTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{
    payload?: { name: string; provider: string; tokens: number; share: number; apiCalls: number };
  }>;
}) {
  const item = payload?.[0]?.payload;
  if (!active || !item) return null;
  return (
    <div className={s.tooltip}>
      <div className={s.tooltipTitle}>{item.name}</div>
      <div className={s.tooltipRow}>
        <span className={s.tooltipDot} style={{ background: "var(--h-accent)" }} />
        <span>Provider</span>
        <strong>{item.provider}</strong>
      </div>
      <div className={s.tooltipRow}>
        <span className={s.tooltipDot} style={{ background: "var(--sky)" }} />
        <span>Tokens</span>
        <strong>{formatTokens(item.tokens)}</strong>
      </div>
      <div className={s.tooltipRow}>
        <span className={s.tooltipDot} style={{ background: "var(--h-warn)" }} />
        <span>API</span>
        <strong>{formatInteger(item.apiCalls)}</strong>
      </div>
      <div className={s.tooltipRow}>
        <span className={s.tooltipDot} style={{ background: "var(--h-ok)" }} />
        <span>占比</span>
        <strong>{(item.share * 100).toFixed(1)}%</strong>
      </div>
    </div>
  );
}

export function TokenTrendChart({ daily }: { daily: AnalyticsDailyPoint[] }) {
  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>Token 使用趋势</h2>
          <p>每天的输入、输出和推理 Token，折线为缓存读取量。</p>
        </div>
      </div>
      <div className={s.chartBox}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={POSITIVE_CHART_INITIAL_DIMENSION}>
          <ComposedChart data={daily} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--h-line-soft)" vertical={false} />
            <XAxis dataKey="label" stroke="var(--h-text-3)" tickLine={false} axisLine={false} minTickGap={18} />
            <YAxis stroke="var(--h-text-3)" tickLine={false} axisLine={false} tickFormatter={(v) => formatTokens(Number(v))} width={44} />
            <Tooltip content={<ChartTooltip />} />
            <Legend wrapperStyle={{ color: "var(--h-text-2)", fontSize: 11 }} />
            <Bar name="输入 Token" dataKey="inputTokens" stackId="tokens" fill="var(--h-accent)" radius={[0, 0, 3, 3]} />
            <Bar name="输出 Token" dataKey="outputTokens" stackId="tokens" fill="var(--sky)" radius={[3, 3, 0, 0]} />
            <Bar name="推理 Token" dataKey="reasoningTokens" stackId="tokens" fill="var(--plum)" radius={[3, 3, 0, 0]} />
            <Line name="缓存读取" dataKey="cacheReadTokens" type="monotone" stroke="var(--h-ok)" strokeWidth={2} dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

export function ModelTokenChart({ models }: { models: AnalyticsModelView[] }) {
  const data = models.slice(0, 7).map((model, index) => ({
    id: model.id,
    name: model.model,
    provider: model.provider,
    value: model.totalTokens,
    tokens: model.totalTokens,
    share: model.share,
    apiCalls: model.apiCalls,
    color: MODEL_COLORS[index % MODEL_COLORS.length],
  }));

  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>模型 Token 占比</h2>
          <p>各模型的 Token 用量占比，看看用量主要花在哪里。</p>
        </div>
      </div>
      {data.length === 0 ? (
        <div className={s.emptyPanel}>还没有模型用量。</div>
      ) : (
        <div className={s.modelChartLayout}>
          <div className={s.pieBox}>
            <ResponsiveContainer width="100%" height="100%" initialDimension={POSITIVE_CHART_INITIAL_DIMENSION}>
              <PieChart>
                <Pie data={data} dataKey="value" nameKey="name" innerRadius={54} outerRadius={82} paddingAngle={2}>
                  {data.map((entry) => <Cell key={entry.id} fill={entry.color} />)}
                </Pie>
                <Tooltip content={<ModelTooltip />} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className={s.modelLegend}>
            {data.map((item) => (
              <div key={item.id} className={s.modelLegendRow}>
                <span className={s.legendDot} style={{ background: item.color }} />
                <span className={s.legendName} title={`${item.provider} · ${item.name}`}>{item.name}</span>
                <span className={s.legendValue}>{(item.share * 100).toFixed(1)}%</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function CachePerformanceChart({ daily }: { daily: AnalyticsPerformanceDailyPoint[] }) {
  const data = daily.map((day) => ({
    ...day,
    cacheHitRatePercent: day.cacheHitRate == null ? null : day.cacheHitRate * 100,
  }));
  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>缓存趋势</h2>
          <p>柱形为缓存读写的 Token 数，折线为缓存命中率。</p>
        </div>
      </div>
      <div className={s.chartBox}>
        <ResponsiveContainer width="100%" height="100%" initialDimension={POSITIVE_CHART_INITIAL_DIMENSION}>
          <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--h-line-soft)" vertical={false} />
            <XAxis dataKey="label" stroke="var(--h-text-3)" tickLine={false} axisLine={false} minTickGap={18} />
            <YAxis yAxisId="tokens" stroke="var(--h-text-3)" tickLine={false} axisLine={false} tickFormatter={(v) => formatTokens(Number(v))} width={44} />
            <YAxis yAxisId="rate" orientation="right" domain={[0, 100]} stroke="var(--h-text-3)" tickLine={false} axisLine={false} tickFormatter={(v) => `${Number(v).toFixed(0)}%`} width={44} />
            <Tooltip content={<CacheTooltip />} />
            <Legend wrapperStyle={{ color: "var(--h-text-2)", fontSize: 11 }} />
            <Bar yAxisId="tokens" name="缓存读取" dataKey="cacheReadTokens" fill="var(--h-ok)" radius={[3, 3, 0, 0]} />
            <Bar yAxisId="tokens" name="缓存写入" dataKey="cacheWriteTokens" fill="var(--h-warn)" radius={[3, 3, 0, 0]} />
            <Line yAxisId="rate" name="命中率" dataKey="cacheHitRatePercent" type="monotone" stroke="var(--sky)" strokeWidth={2} dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
