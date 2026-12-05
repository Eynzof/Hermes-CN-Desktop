# Desktop 流畅度基准（`pnpm perf:bench`）

用无头 Chromium 打开**生产构建**的 web/dist，背后接真实的 Core（dashboard + gateway，种子化的
state.db）和 `e2e/fake-model` 的确定性流式模型，测量 still.fail 研究（`design-refs/stillfail-study.zh.md`
§6）里关心的几件事：冷启动多久能用、长会话打开和流式时卡不卡、切会话/切页面会不会闪 loading、
后端慢的时候每次按下是不是只变一次。

```
headless Chromium (Playwright, 4× CPU 降速)
  -> scripts/perf/lib/serve.mjs   web/dist 静态文件 + /api 代理 + /api/ws 透传（可注入延迟）
  -> Core dashboard               真实 REST + gateway，scripts/perf/seed.py 种子数据
  -> e2e/fake-model               确定性流式模型（`perf-stream:<字数>[:<间隔ms>][:<标记>]`）
```

## 跑法

前提和 e2e 一样：Core 仓库在 `../Hermes-CN-Core`（或 `HERMES_CORE_DIR` 指过去），里面有
`.venv`；`e2e/` 装好依赖和 Playwright 的 Chromium（`corepack pnpm --dir e2e install`，
`corepack pnpm --dir e2e exec playwright install chromium`）。

```bash
corepack pnpm perf:bench                                  # 全部场景，每个 3 次取中位数
corepack pnpm perf:bench -- --scenarios switch_10_sessions,settings_pages
corepack pnpm perf:bench -- --skip-build --label my-change
corepack pnpm perf:bench -- --check                       # 对照 budgets.json，回退则退出码 1
```

| 参数 | 说明 |
|---|---|
| `--runs <n>` | 每个场景重复次数，默认 3（冷启动至少 5）。取中位数 |
| `--scenarios <a,b>` | 只跑部分场景 |
| `--skip-build` | 直接用现有 web/dist |
| `--label <名字>` | 结果里的标签，默认 git 短 sha |
| `--out <目录>` | 结果目录，默认 `scripts/perf/results/`（已 gitignore） |
| `--check` | 中位数对照 `budgets.json`，超出容差即失败 |
| `--update-budgets` | 本次更好的指标把预算调低（永不调高） |
| `--cpu-throttle <n>` | CDP CPU 降速倍数，默认 4；1 为不降速 |
| `--headed` | 显示浏览器，仅调试用 |

端口刻意避开开发机上常驻的服务：fake model `18199`、Core dashboard `19220`、web `19545`
（`PERF_FAKE_MODEL_PORT` / `PERF_DASHBOARD_PORT` / `PERF_WEB_PORT` 可改）。每次运行会在
`e2e/.runtime/hermes-home` 重新种子数据，不碰本机真实的 Hermes。

结果写到 `results/<时间>-<标签>.json/.md`，同时覆盖 `results/latest.json/.md`。
`baseline.json` / `BASELINE.md` 是 `release/v0.9.0-stable` 的基线（见下）。

## 场景

| 场景 | 做什么 |
|---|---|
| `cold_start` | 打开首页，到输入框可见、可用、且没有 loading 为止 |
| `open_long_session` | 从侧栏点开 500 条消息 / 200 次工具调用的会话，再滚轮滚 24 下 |
| `stream_2000` | 新会话里流式输出 2000 字（4 字一块，8ms 一块，Markdown 正文） |
| `stream_2000_long` | 同上，但在 500 条的长会话里 |
| `typing_while_streaming` | 先空闲时打 60 个字符，再在 8000 字流式期间打 60 个字符 |
| `typing_while_streaming_long` | 同上，在长会话里 |
| `switch_10_sessions` | 从侧栏依次点开 10 个会话（首次），再点一遍（再次） |
| `settings_pages` | 依次打开 常规 / 模型 / 技能 页（首次），再来一遍（再次） |
| `press_once_400ms` | 所有 API 响应慢 400ms，点 3 个会话各两次 + 3 个设置页，统计出现 loading 的按下 |

会话都通过侧栏真实点击打开（hover 100ms 再点）；种子会话预先置顶，保证都在侧栏里。

## 指标定义

所有时间以 `performance.now()` 计，"可见" 指目标文本所在元素 `checkVisibility()` 为真之后的那一帧。

| 指标 | 定义 |
|---|---|
| 首个可交互帧 | 输入框可见、未禁用、页面上没有 loading 指示的第一帧 |
| 点击到内容可见 | `pointerdown` → 目标会话最后一条消息的标记文本可见且 loading 已消失 |
| 长任务 | `longtask` 条目（>50ms 的主线程任务）时长合计 |
| 阻塞时间 TBT | 每个长任务超出 50ms 的部分之和 |
| LoAF 阻塞 | `long-animation-frame` 条目的 `blockingDuration` 之和（含渲染/布局） |
| 掉帧 | rAF 时间戳相邻间隔按 16.7ms 折算，多出来的帧数之和；掉帧率 = 掉帧 /（实际帧 + 掉帧） |
| 按键→上屏 | `keydown` 到其后第一次绘制（rAF + MessageChannel）的时间，取 p50/p95/最大 |
| ≥50ms 的输入事件 | Event Timing 里 key/input/pointer/click 类事件 duration ≥ 50ms 的个数 |
| loading 闪现 | 窗口内出现过的 loading 片段数：`[data-route-loading]`、`[role=status][aria-busy=true]`、`[data-skeleton]`，或"加载中/正在加载"文字（侧栏与 `[data-perf-ignore-loading]` 除外） |
| 首屏 JS / CSS | 首个可交互帧之前开始加载的脚本/样式，个数与解压后体积（resource timing `decodedBodySize`） |

**为什么默认 4× 降速**：M 系列 Mac 比用户常见的中端 Windows 笔记本快好几倍，React 19 的时间切片
又会把渲染拆成 <50ms 的小块；不降速时长任务基本都是 0，回退看不出来。

**机器负载**：结果里记录了 loadavg。共享机器上数字抖动大时，多跑几次（`--runs 5`）看中位数。

## 预算（`budgets.json`）

```json
{ "tolerancePct": 20, "toleranceAbs": { "<指标名>": 50 }, "budgets": { "<场景>.<指标>": 482 } }
```

- `--check` 时，某指标中位数 > `预算 × (1 + tolerancePct%) + toleranceAbs[指标名]` 即判为回退。
  容差只吸收机器噪声，预算本身取自基线中位数。
- **预算只降不升**：`--update-budgets` 只会把被本次结果打败的预算调低到本次中位数。
  某个改动确实需要放宽预算时，要在 PR 里单独说明原因并手改 `budgets.json`。
- 没跑的场景不检查，所以 `--scenarios` 也能配合 `--check` 用。

## 基线

`baseline.json` / `BASELINE.md`：`release/v0.9.0-stable` @ `2370d1d3`，Mac Studio（M5 Max），4× 降速，
每场景 3 次中位数（冷启动 5 次）。对比自己的改动：

```bash
corepack pnpm perf:bench -- --label my-change
node scripts/perf/compare.mjs scripts/perf/baseline.json scripts/perf/results/latest.json
```
