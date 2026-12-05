// Markdown rendering + budget handling for scripts/perf/bench.mjs.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export function median(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  const m = nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return Math.round(m * 10) / 10;
}

// Human labels for the metrics that matter; anything else is listed raw.
const LABELS = {
  interactiveMs: "首个可交互帧 (ms)",
  sidebarListedMs: "侧栏出现会话 (ms)",
  fcpMs: "FCP (ms)",
  domContentLoadedMs: "DOMContentLoaded (ms)",
  scriptKB: "首屏 JS (KB)",
  scriptCount: "首屏 JS 文件数",
  cssKB: "首屏 CSS (KB)",
  apiRequestsBeforeInteractive: "可交互前的 API 请求数",
  openMs: "点击到内容可见 (ms)",
  longTaskTotalMs: "长任务合计 (ms)",
  longTaskMaxMs: "最长长任务 (ms)",
  longTaskCount: "长任务个数",
  blockingTimeMs: "阻塞时间 TBT (ms)",
  loafBlockingMs: "LoAF 阻塞 (ms)",
  loafTotalMs: "长动画帧合计 (ms)",
  scrollLoafBlockingMs: "滚动时 LoAF 阻塞 (ms)",
  firstLoafBlockingMs: "首次打开 LoAF 阻塞 (ms)",
  firstDroppedFrames: "首次打开 掉帧",
  revisitLoafBlockingMs: "再次打开 LoAF 阻塞 (ms)",
  revisitDroppedFrames: "再次打开 掉帧",
  droppedFrames: "掉帧数",
  droppedFramePct: "掉帧率 (%)",
  maxFrameGapMs: "最长帧间隔 (ms)",
  loadingFlashes: "loading 闪现次数",
  domNodes: "DOM 节点数",
  scrollDroppedFrames: "滚动时掉帧",
  scrollMaxFrameGapMs: "滚动最长帧间隔 (ms)",
  scrollLongTaskTotalMs: "滚动时长任务合计 (ms)",
  firstTokenMs: "发送到首字可见 (ms)",
  streamMs: "首字到末字 (ms)",
  sendToEndMs: "发送到末字 (ms)",
  keys: "按键数",
  keyToPaintP50Ms: "按键→上屏 p50 (ms)",
  keyToPaintP95Ms: "按键→上屏 p95 (ms)",
  keyToPaintMaxMs: "按键→上屏 最大 (ms)",
  slowEvents: "≥50ms 的输入事件",
  eventMaxMs: "最慢输入事件 (ms)",
  idleKeyToPaintP95Ms: "空闲时按键→上屏 p95 (ms)",
  idleKeyToPaintMaxMs: "空闲时按键→上屏 最大 (ms)",
  firstMedianMs: "首次打开 中位 (ms)",
  firstMaxMs: "首次打开 最慢 (ms)",
  firstFlashes: "首次打开 loading 闪现",
  firstLongTaskTotalMs: "首次打开 长任务合计 (ms)",
  revisitMedianMs: "再次打开 中位 (ms)",
  revisitMaxMs: "再次打开 最慢 (ms)",
  revisitFlashes: "再次打开 loading 闪现",
  revisitLongTaskTotalMs: "再次打开 长任务合计 (ms)",
  commonFirstMs: "常规 首次 (ms)",
  commonRevisitMs: "常规 再次 (ms)",
  modelsFirstMs: "模型 首次 (ms)",
  modelsRevisitMs: "模型 再次 (ms)",
  skillsFirstMs: "技能 首次 (ms)",
  skillsRevisitMs: "技能 再次 (ms)",
  presses: "按下次数",
  pressesWithFlash: "出现 loading 的按下",
  medianMs: "按下到内容 中位 (ms)",
};

const TITLES = {
  cold_start: "冷启动 → 首个可交互帧",
  open_long_session: "打开长会话（500 条消息 / 200 次工具调用）",
  stream_2000: "流式输出 2000 字（新会话）",
  stream_2000_long: "流式输出 2000 字（在 500 条的长会话里）",
  typing_while_streaming: "流式输出时在输入框打字（新会话）",
  typing_while_streaming_long: "流式输出时在输入框打字（500 条的长会话）",
  switch_10_sessions: "连续切换 10 个会话（首次 / 再次）",
  settings_pages: "打开 常规 / 模型 / 技能 页（首次 / 再次）",
  press_once_400ms: "后端慢 400ms 时，每次按下只变一次",
};

const fmt = (v) => (v == null ? "—" : typeof v === "number" ? String(Math.round(v * 10) / 10) : String(v));

export function renderMarkdown(result, baseline = null) {
  const { meta, scenarios } = result;
  const lines = [
    `# Desktop 流畅度基准 · ${meta.label}`,
    "",
    `- commit \`${meta.commit.slice(0, 12)}\`（${meta.branch}），${meta.date}`,
    `- ${meta.host} · ${meta.cpu} × ${meta.cpuCount} · load ${meta.loadavg.join(" / ")} · Chromium ${meta.chromium}`,
    `- 每个场景 ${meta.runs} 次取中位数（冷启动至少 5 次）；CPU 降速 ${meta.cpuThrottle ?? 1}×；视口 ${meta.viewport.width}×${meta.viewport.height}`,
    `- 入口 JS+CSS：${meta.bundle.entryKB} KB（${meta.bundle.entryFiles.length} 个文件）`,
    ...(meta.note ? [`- ${meta.note}`] : []),
    ...(meta.navFallbacks?.length
      ? [`- **注意**：侧栏里找不到 ${meta.navFallbacks.length} 个会话，改用 URL 跳转（不是真实点击）：${meta.navFallbacks.join("、")}`]
      : []),
    "",
  ];
  for (const [name, data] of Object.entries(scenarios)) {
    lines.push(`## ${TITLES[name] ?? name}`, "");
    const failed = data.runs.filter((r) => r.error);
    if (failed.length) lines.push(`> ${failed.length}/${data.runs.length} 次失败：${failed[0].error}`, "");
    const base = baseline?.scenarios?.[name]?.median;
    lines.push(base ? "| 指标 | 基线 | 本次 | 变化 |" : "| 指标 | 中位数 | 各次 |");
    lines.push(base ? "|---|---:|---:|---:|" : "|---|---:|---|");
    for (const [k, v] of Object.entries(data.median)) {
      const label = LABELS[k] ?? k;
      if (base) {
        const b = base[k];
        const delta = typeof b === "number" && typeof v === "number" && b !== 0 ? `${v - b > 0 ? "+" : ""}${Math.round(((v - b) / b) * 100)}%` : "—";
        lines.push(`| ${label} | ${fmt(b)} | ${fmt(v)} | ${delta} |`);
      } else {
        const each = data.runs.filter((r) => !r.error).map((r) => fmt(r[k])).join(" / ");
        lines.push(`| ${label} | ${fmt(v)} | ${each} |`);
      }
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

// budgets.json:
//   { "tolerancePct": 20, "toleranceAbs": { "<metric>": ms }, "budgets": { "<scenario>.<metric>": max } }
// A metric fails when median > max * (1 + tolerancePct%) + toleranceAbs[metric].
// The tolerance absorbs machine noise; `max` itself only ever moves down
// (tightenBudgets).
function loadBudgets(path) {
  if (!existsSync(path)) return { tolerancePct: 15, toleranceAbs: {}, budgets: {} };
  return JSON.parse(readFileSync(path, "utf8"));
}

function metricValue(result, key) {
  const [scenario, metric] = key.split(".");
  return result.scenarios?.[scenario]?.median?.[metric];
}

export function checkBudgets(path, result) {
  const cfg = loadBudgets(path);
  const failures = [];
  for (const [key, max] of Object.entries(cfg.budgets)) {
    const v = metricValue(result, key);
    if (v == null) continue; // scenario not run
    const abs = cfg.toleranceAbs?.[key.split(".")[1]] ?? 0;
    const limit = max * (1 + (cfg.tolerancePct ?? 15) / 100) + abs;
    if (v > limit) failures.push(`${key} = ${v}（预算 ${max}，容差上限 ${Math.round(limit * 10) / 10}）`);
  }
  return failures;
}

// Budgets only go down: a metric's budget becomes the measured median when
// the run beats it; a slower run never raises it.
export function tightenBudgets(path, result) {
  const cfg = loadBudgets(path);
  const changed = [];
  for (const [key, max] of Object.entries(cfg.budgets)) {
    const v = metricValue(result, key);
    if (v == null || v >= max) continue;
    cfg.budgets[key] = Math.round(v * 10) / 10;
    changed.push(`${key} ${max}→${cfg.budgets[key]}`);
  }
  if (changed.length) writeFileSync(path, `${JSON.stringify(cfg, null, 2)}\n`);
  return changed;
}
