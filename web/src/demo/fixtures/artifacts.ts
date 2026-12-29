import type { ArtifactDetail, ArtifactFileEntry, ArtifactVersionSummary } from "@hermes/protocol";
import { DEMO_BRAND_SPEC_SVG, DEMO_LAUNCH_COVER_PNG_BASE64, DEMO_GIT_DIFFS } from "./media";

export interface DemoArtifactFileRecord {
  path: string;
  mimeType: string;
  encoding: "utf-8" | "base64";
  content: string;
}

export interface DemoArtifactRecord {
  detail: ArtifactDetail;
  filesByVersion: Record<number, DemoArtifactFileRecord[]>;
}

function fakeSha(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hex = (h >>> 0).toString(16).padStart(8, "0");
  return `${hex}${hex}${hex}${hex}${hex}${hex}${hex}${hex}`;
}

function toEntries(files: DemoArtifactFileRecord[]): ArtifactFileEntry[] {
  return files.map((file) => ({
    path: file.path,
    mime_type: file.mimeType,
    size_bytes: file.content.length,
    sha256: fakeSha(`${file.path}:${file.content.length}`),
  }));
}

function versionSummary(
  version: number,
  label: string,
  entryFile: string,
  files: DemoArtifactFileRecord[],
  createdAt: string,
): ArtifactVersionSummary {
  const sizeBytes = files.reduce((acc, item) => acc + item.content.length, 0);
  return {
    version,
    label,
    entry_file: entryFile,
    file_count: files.length,
    size_bytes: sizeBytes,
    sha256: fakeSha(`${entryFile}:v${version}:${sizeBytes}`),
    created_at: createdAt,
  };
}

const EXPORT_PREVIEW_HTML_V1 = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>快捷键与对话导出预览 v1</title>
<style>
  :root { --bg:#f5f6f8; --card:#ffffff; --fg:#17191d; --muted:#5c6472; --line:#e2e6ed; --accent:#2563eb; }
  [data-theme="dark"] { --bg:#14161b; --card:#1c2028; --fg:#eef1f6; --muted:#97a2b6; --line:#2c3342; --accent:#3b82f6; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--fg); font:14px/1.6 system-ui,-apple-system,sans-serif; }
  .card { max-width:560px; margin:0 auto; padding:20px; border:1px solid var(--line); border-radius:12px; background:var(--card); }
  .head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:16px; }
  .kbd { display:inline-block; padding:4px 8px; border:1px solid var(--line); border-radius:6px; font:600 12px/1 ui-monospace,monospace; color:var(--muted); }
  .row { display:flex; align-items:center; justify-content:space-between; padding:12px 0; border-top:1px solid var(--line); }
  .btn { margin-top:16px; width:100%; height:40px; border:0; border-radius:8px; background:var(--accent); color:#fff; font-weight:600; cursor:pointer; }
  .hint { margin-top:12px; font-size:12px; color:var(--muted); }
</style>
</head>
<body>
  <div class="card">
    <div class="head"><strong>导出当前对话（v1 草案）</strong><span class="kbd">⌘⇧E</span></div>
    <div class="row"><span>导出格式</span><span>Markdown (.md)</span></div>
    <div class="row"><span>附带工具调用摘要</span><input type="checkbox" checked /></div>
    <button class="btn" onclick="document.getElementById('out').textContent='已生成 Markdown 预览（未写入磁盘）'">生成导出预览</button>
    <div id="out" class="hint">快捷键：macOS 按 ⌘⇧E，Windows 按 Ctrl+Shift+E。</div>
  </div>
  <script>
    window.addEventListener("message", function (e) {
      if (e.data && e.data.type === "hermes:theme") document.documentElement.dataset.theme = e.data.mode;
    });
  </script>
</body>
</html>`;

const EXPORT_PREVIEW_HTML_V2 = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>快捷键与对话导出预览 v2（含路径脱敏）</title>
<style>
  :root { --bg:#f5f6f8; --card:#ffffff; --soft:#f0f3f7; --fg:#17191d; --muted:#5c6472; --line:#dfe4ec; --accent:#181a1f; --accent-fg:#ffffff; --ok:#15803d; }
  [data-theme="dark"] { --bg:#13161b; --card:#1b1f27; --soft:#232935; --fg:#eef1f6; --muted:#9aa5b8; --line:#2e3645; --accent:#eef1f6; --accent-fg:#13161b; --ok:#4ade80; }
  * { box-sizing:border-box; }
  body { margin:0; padding:20px; background:var(--bg); color:var(--fg); font:14px/1.6 system-ui,-apple-system,sans-serif; }
  .wrap { max-width:600px; margin:0 auto; display:grid; gap:16px; }
  .card { padding:20px; border:1px solid var(--line); border-radius:12px; background:var(--card); }
  .head { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px; }
  .badge { padding:4px 8px; border-radius:6px; background:var(--soft); font:600 12px/1 ui-monospace,monospace; color:var(--muted); }
  .opt { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 0; border-top:1px solid var(--line); cursor:pointer; }
  .opt small { display:block; color:var(--muted); font-size:12px; }
  .preview { padding:12px; border-radius:8px; background:var(--soft); font:12px/1.6 ui-monospace,monospace; white-space:pre-wrap; overflow:auto; }
  .actions { display:flex; gap:8px; margin-top:16px; }
  button { height:36px; padding:0 16px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--fg); font-weight:600; cursor:pointer; }
  button.primary { background:var(--accent); color:var(--accent-fg); border-color:transparent; }
  .status { margin-top:8px; font-size:12px; color:var(--ok); min-height:20px; }
</style>
</head>
<body>
  <div class="wrap">
    <section class="card">
      <div class="head">
        <div><strong>对话导出面板 · Hermes 中文社区桌面版</strong></div>
        <span class="badge">⌘⇧E / Ctrl+Shift+E</span>
      </div>
      <label class="opt">
        <span><strong>附带工具调用摘要</strong><small>保留读文件、单测和 Diff 步骤，便于技术复盘</small></span>
        <input id="optTools" type="checkbox" checked />
      </label>
      <label class="opt">
        <span><strong>脱敏导出（隐藏本地路径）</strong><small>自动将本机绝对路径替换为 &lt;local-path&gt; 后再外发</small></span>
        <input id="optRedact" type="checkbox" checked />
      </label>
      <div class="actions">
        <button class="primary" id="copyBtn" type="button">模拟复制 Markdown</button>
        <button id="toggleThemeBtn" type="button">预览浅/深色切换</button>
      </div>
      <div id="status" class="status"></div>
    </section>
    <section class="card">
      <div class="head"><strong>实时生成内容预览</strong><span class="badge">session-export.md</span></div>
      <pre id="preview" class="preview"></pre>
    </section>
  </div>
  <script>
    var toolsEl = document.getElementById("optTools");
    var redactEl = document.getElementById("optRedact");
    var previewEl = document.getElementById("preview");
    var statusEl = document.getElementById("status");
    function render() {
      var pathText = redactEl.checked ? "<local-path>/web/src/lib/session-export.ts" : "/Users/enzo/Hermes-CN-Desktop/web/src/lib/session-export.ts";
      var lines = [
        "---",
        "title: 桌面端新增快捷键面板与对话导出优化",
        "redacted_paths: " + String(redactEl.checked),
        "---",
        "",
        "## Hermes",
        "已修改 " + pathText + " 并完成 12 条单元测试验证。"
      ];
      if (toolsEl.checked) lines.push("", "> 调用工具：read_file、patch、terminal、publish_artifact");
      previewEl.textContent = lines.join("\\n");
    }
    toolsEl.addEventListener("change", render);
    redactEl.addEventListener("change", render);
    document.getElementById("copyBtn").addEventListener("click", function () {
      statusEl.textContent = "已生成脱敏 Markdown 预览（演示模式仅在内存中运行）";
    });
    document.getElementById("toggleThemeBtn").addEventListener("click", function () {
      var cur = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = cur;
    });
    window.addEventListener("message", function (e) {
      if (e.data && e.data.type === "hermes:theme") document.documentElement.dataset.theme = e.data.mode;
    });
    render();
  </script>
</body>
</html>`;

const WEEKLY_OPS_DASHBOARD_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>本周办公与运营周报看板</title>
<style>
  :root { --bg:#f6f7f9; --card:#ffffff; --fg:#181b20; --muted:#616a78; --line:#e2e6ee; --accent:#2563eb; --ok:#16a34a; --warn:#d97706; }
  [data-theme="dark"] { --bg:#12151a; --card:#1a1f28; --fg:#edf0f5; --muted:#97a3b6; --line:#2b3343; --accent:#60a5fa; --ok:#4ade80; --warn:#fbbf24; }
  * { box-sizing:border-box; }
  body { margin:0; padding:20px; background:var(--bg); color:var(--fg); font:14px/1.6 system-ui,-apple-system,sans-serif; }
  .wrap { max-width:680px; margin:0 auto; display:grid; gap:16px; }
  .kpis { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
  .card { padding:16px; border:1px solid var(--line); border-radius:12px; background:var(--card); }
  .kpiLabel { font-size:12px; color:var(--muted); }
  .kpiVal { margin-top:4px; font-size:24px; font-weight:700; }
  .kpiDelta { margin-top:4px; font-size:12px; color:var(--ok); }
  .tabs { display:flex; gap:8px; margin-bottom:12px; }
  .tab { height:32px; padding:0 12px; border:1px solid var(--line); border-radius:8px; background:transparent; color:var(--muted); cursor:pointer; font-weight:600; }
  .tab[data-active="true"] { background:var(--accent); border-color:transparent; color:#fff; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:8px; border-top:1px solid var(--line); }
  th { color:var(--muted); font-weight:600; border-top:0; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="kpis">
      <div class="card"><div class="kpiLabel">本周待办完成率</div><div class="kpiVal">86%</div><div class="kpiDelta">已完成 18 / 21 项</div></div>
      <div class="card"><div class="kpiLabel">社群工单平均响应</div><div class="kpiVal">14 分钟</div><div class="kpiDelta">较上周快 28%</div></div>
      <div class="card"><div class="kpiLabel">宣发素材就绪度</div><div class="kpiVal">3 / 3</div><div class="kpiDelta">文案 + 封面 + FAQ</div></div>
    </div>
    <section class="card">
      <div class="tabs">
        <button class="tab" data-active="true" id="tabChart" type="button">每日工单与文档趋势</button>
        <button class="tab" data-active="false" id="tabActions" type="button">会议行动项分工</button>
      </div>
      <div id="viewChart">
        <svg viewBox="0 0 600 180" width="100%" height="180" role="img" aria-label="本周每日处理量柱状图">
          <line x1="36" y1="148" x2="576" y2="148" stroke="currentColor" stroke-opacity="0.2" />
          <rect x="64" y="88" width="44" height="60" rx="4" fill="#3b82f6" />
          <rect x="172" y="64" width="44" height="84" rx="4" fill="#3b82f6" />
          <rect x="280" y="52" width="44" height="96" rx="4" fill="#22c55e" />
          <rect x="388" y="40" width="44" height="108" rx="4" fill="#22c55e" />
          <rect x="496" y="72" width="44" height="76" rx="4" fill="#f59e0b" />
          <text x="86" y="168" text-anchor="middle" fill="currentColor" font-size="12">周一</text>
          <text x="194" y="168" text-anchor="middle" fill="currentColor" font-size="12">周二</text>
          <text x="302" y="168" text-anchor="middle" fill="currentColor" font-size="12">周三</text>
          <text x="410" y="168" text-anchor="middle" fill="currentColor" font-size="12">周四</text>
          <text x="518" y="168" text-anchor="middle" fill="currentColor" font-size="12">周五</text>
        </svg>
      </div>
      <div id="viewActions" hidden>
        <table>
          <thead><tr><th>事项</th><th>负责角色</th><th>截止时间</th><th>状态</th></tr></thead>
          <tbody>
            <tr><td>v1.0.10 发版三版本宣发文案定稿</td><td>文案与周报专员</td><td>周三 18:00</td><td>已完成</td></tr>
            <tr><td>16:9 活动封面图与版式规范交付</td><td>视觉配图顾问</td><td>周四 12:00</td><td>进行中</td></tr>
            <tr><td>快捷键导出与脱敏开关单测回归</td><td>桌面端研发搭档</td><td>周四 18:00</td><td>待审查</td></tr>
            <tr><td>确认周五灰度发布时间窗口</td><td>产品 / 运营</td><td>周五 10:00</td><td>待确认</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
  <script>
    var tabChart = document.getElementById("tabChart");
    var tabActions = document.getElementById("tabActions");
    var viewChart = document.getElementById("viewChart");
    var viewActions = document.getElementById("viewActions");
    function setTab(which) {
      var isChart = which === "chart";
      tabChart.dataset.active = String(isChart);
      tabActions.dataset.active = String(!isChart);
      viewChart.hidden = !isChart;
      viewActions.hidden = isChart;
    }
    tabChart.addEventListener("click", function () { setTab("chart"); });
    tabActions.addEventListener("click", function () { setTab("actions"); });
    window.addEventListener("message", function (e) {
      if (e.data && e.data.type === "hermes:theme") document.documentElement.dataset.theme = e.data.mode;
    });
  </script>
</body>
</html>`;

const RELEASE_COPY_MARKDOWN = `# Hermes 中文社区桌面版 v1.0.10 宣发文案（三版本）

> 已按你的写作习惯调整：平实克制、短句说人话、不堆空泛形容词，可直接复制使用。

---

## 版本一：官方公众号通告版

**标题**：Hermes 中文社区桌面版 v1.0.10 更新：新增离线演示模式，打开即逛全功能

这次更新重点解决两件用户反馈最多的小事：

1. **免配置离线演示模式**：还没申请 API Key，或者只是想先看看多智能体群聊、看板和产物预览长什么样？点一下「先逛逛演示模式」，30 秒就能完整体验研发、周报整理、配图审校等真实案例。所有内容都在内存里模拟，退出后不留任何痕迹。
2. **对话一键脱敏导出（⌘⇧E）**：整理技术复盘或把讨论发给同事前，现在可以直接导出带工具步骤摘要的 Markdown，并自动隐藏本机目录路径。
3. **日常办公与读图配图体验优化**：周报汇总、会议纪要转看板、海报版式诊断和封面配图生成均已在现网稳定支持。

**升级方式**：打开桌面端「软件更新」即可一键升级，配置文件与历史对话自动保留。

---

## 版本二：朋友圈 / 即刻短文案

Hermes 中文社区桌面版发了个小版本（v1.0.10）。
新加了「离线演示模式」：不用配 API Key，点开就能直接试对话、交互产物预览、看板和多智能体群聊，退出不污染真实数据。
另外顺手把对话 Markdown 导出加上了路径脱敏和快捷键 ⌘⇧E，发技术记录给同事省事不少。

---

## 版本三：社群答疑 FAQ

- **Q：演示模式会动到我原来的配置或消耗 Token 吗？**
  A：不会。演示模式完全离线在内存里运行，不发起真实网络请求，也不会写入本地配置目录，点击顶部「退出演示」即恢复原状。
- **Q：现在支持图片理解和生图吗？能生成视频吗？**
  A：图片理解和图片生成现网都已支持得比较成熟；视频生成目前能力还不完整，所以产品里没有硬塞或虚构，后续稳定再上线。
- **Q：演示模式里改坏了示例看板或记忆怎么办？**
  A：点击顶部横幅的「重置演示」按钮，一秒恢复初始示例数据。
`;

const MEETING_SLIDES_MD = `# 周一例会纪要与本周排期

日常办公 · 运营与研发周同步

---

## 本周三件优先级最高的事

- **桌面端功能**：补齐 \`⌘⇧E\` 导出快捷键与脱敏开关单测，周四进入待审查。
- **宣发素材**：完成 v1.0.10 三版本文案（公众号 / 朋友圈 / 社群 FAQ）和 16:9 封面配图。
- **例行节奏**：每日 08:30 行业简报、周五 17:00 自动汇总周报草稿并投递飞书群。

Note: 本页适合在早会 2 分钟内快速对齐目标。

---

## 研发与办公协同进展

| 模块 | 当前状态 | 负责智能体 |
| --- | --- | --- |
| 导出快捷键与路径脱敏 | 待审查（12/12 单测通过） | 桌面端研发搭档 |
| 三版本发版宣发文案 | 已完成 | 文案与周报专员 |
| 海报诊断与 16:9 封面图 | 生成中 | 视觉配图顾问 |

---

## 需要人工拍板的唯一卡点

- **灰度发布时间窗口**：建议定在周五 15:00，避开晚高峰，留足 2 小时观察反馈。
- 已在看板标注为「受阻 · 待确认」，拍板后自动流转到发布列。

---

## 下一步行动

1. 在「产物库」审阅周报看板与三版本宣发文案。
2. 在「看板」拖动或评论待确认卡片。
3. 周五 17:00 由定时任务自动汇总本周周报草稿到飞书。
`;

export function createDemoArtifacts(nowMs: number): DemoArtifactRecord[] {
  const iso = (offsetMin: number) => new Date(nowMs - offsetMin * 60_000).toISOString();

  const previewV1Files: DemoArtifactFileRecord[] = [
    { path: "index.html", mimeType: "text/html", encoding: "utf-8", content: EXPORT_PREVIEW_HTML_V1 },
  ];
  const previewV2Files: DemoArtifactFileRecord[] = [
    { path: "index.html", mimeType: "text/html", encoding: "utf-8", content: EXPORT_PREVIEW_HTML_V2 },
  ];

  const diffFiles: DemoArtifactFileRecord[] = [
    {
      path: "session-export.diff",
      mimeType: "text/plain",
      encoding: "utf-8",
      content: `${DEMO_GIT_DIFFS["web/src/lib/session-export.ts"]}\n\n${DEMO_GIT_DIFFS["web/src/components/chat/export-shortcut.ts"]}`,
    },
  ];

  const copyFiles: DemoArtifactFileRecord[] = [
    { path: "doc.md", mimeType: "text/markdown", encoding: "utf-8", content: RELEASE_COPY_MARKDOWN },
  ];

  const dashboardFiles: DemoArtifactFileRecord[] = [
    { path: "index.html", mimeType: "text/html", encoding: "utf-8", content: WEEKLY_OPS_DASHBOARD_HTML },
  ];

  const slidesFiles: DemoArtifactFileRecord[] = [
    { path: "slides.md", mimeType: "text/markdown", encoding: "utf-8", content: MEETING_SLIDES_MD },
  ];

  const coverFiles: DemoArtifactFileRecord[] = [
    {
      path: "launch-cover-v1010.png",
      mimeType: "image/png",
      encoding: "base64",
      content: DEMO_LAUNCH_COVER_PNG_BASE64,
    },
  ];

  const brandSpecFiles: DemoArtifactFileRecord[] = [
    { path: "graphic.svg", mimeType: "image/svg+xml", encoding: "utf-8", content: DEMO_BRAND_SPEC_SVG },
  ];

  return [
    {
      detail: {
        slug: "desktop-export-preview",
        title: "桌面端快捷键与脱敏导出交互预览",
        kind: "page",
        source: "published",
        icon: null,
        summary: "可交互预览 ⌘⇧E 对话导出面板，支持切换工具摘要、本地路径脱敏与浅/深色主题。",
        project: "Hermes-CN-Desktop",
        session_id: "demo-dev-feature",
        session_title: "桌面端新增快捷键面板与对话导出优化",
        profile: "default",
        entry_file: "index.html",
        file_path: null,
        url: null,
        language: "html",
        current_version: 2,
        version_count: 2,
        size_bytes: EXPORT_PREVIEW_HTML_V2.length,
        file_count: 1,
        created_at: iso(110),
        updated_at: iso(25),
        versions: [
          versionSummary(2, "新增本地路径脱敏开关与实时 Markdown 预览", "index.html", previewV2Files, iso(25)),
          versionSummary(1, "初版 ⌘⇧E 快捷键导出面板草案", "index.html", previewV1Files, iso(110)),
        ],
        current_files: toEntries(previewV2Files),
      },
      filesByVersion: { 1: previewV1Files, 2: previewV2Files },
    },
    {
      detail: {
        slug: "shortcut-export-diff",
        title: "session-export 与快捷键注册补丁",
        kind: "code",
        source: "published",
        icon: null,
        summary: "新增 Mod+Shift+E 全局快捷键与本地绝对路径脱敏函数的完整 Diff。",
        project: "Hermes-CN-Desktop",
        session_id: "demo-dev-feature",
        session_title: "桌面端新增快捷键面板与对话导出优化",
        profile: "default",
        entry_file: "session-export.diff",
        file_path: null,
        url: null,
        language: "diff",
        current_version: 1,
        version_count: 1,
        size_bytes: diffFiles[0]!.content.length,
        file_count: 1,
        created_at: iso(24),
        updated_at: iso(24),
        versions: [versionSummary(1, "导出脱敏与快捷键 Diff", "session-export.diff", diffFiles, iso(24))],
        current_files: toEntries(diffFiles),
      },
      filesByVersion: { 1: diffFiles },
    },
    {
      detail: {
        slug: "release-copy-pack",
        title: "v1.0.10 发版宣发文案（三版本）",
        kind: "markdown",
        source: "published",
        icon: null,
        summary: "包含官方公众号通告版、朋友圈短文案与社群答疑 FAQ，开箱即复制。",
        project: "日常办公与运营",
        session_id: "demo-office-copy",
        session_title: "v1.0.10 发版宣发文案三版本润色",
        profile: "default",
        entry_file: "doc.md",
        file_path: null,
        url: null,
        language: "markdown",
        current_version: 1,
        version_count: 1,
        size_bytes: RELEASE_COPY_MARKDOWN.length,
        file_count: 1,
        created_at: iso(95),
        updated_at: iso(95),
        versions: [versionSummary(1, "三版本定稿", "doc.md", copyFiles, iso(95))],
        current_files: toEntries(copyFiles),
      },
      filesByVersion: { 1: copyFiles },
    },
    {
      detail: {
        slug: "weekly-ops-dashboard",
        title: "本周运营与办公周报数据看板",
        kind: "page",
        source: "published",
        icon: null,
        summary: "纯离线交互式周报看板，支持切换每日工单趋势图与会议行动项分工表。",
        project: "日常办公与运营",
        session_id: "demo-office-meeting",
        session_title: "周一例会纪要整理、周报看板与待办拆解",
        profile: "default",
        entry_file: "index.html",
        file_path: null,
        url: null,
        language: "html",
        current_version: 1,
        version_count: 1,
        size_bytes: WEEKLY_OPS_DASHBOARD_HTML.length,
        file_count: 1,
        created_at: iso(160),
        updated_at: iso(160),
        versions: [versionSummary(1, "周一例会同步看板", "index.html", dashboardFiles, iso(160))],
        current_files: toEntries(dashboardFiles),
      },
      filesByVersion: { 1: dashboardFiles },
    },
    {
      detail: {
        slug: "ops-meeting-minutes",
        title: "周一例会纪要与排期幻灯片",
        kind: "slides",
        source: "published",
        icon: null,
        summary: "5 页结构化例会汇报幻灯片，含演讲备注与看板阻塞事项清单。",
        project: "日常办公与运营",
        session_id: "demo-office-meeting",
        session_title: "周一例会纪要整理、周报看板与待办拆解",
        profile: "default",
        entry_file: "slides.md",
        file_path: null,
        url: null,
        language: "markdown",
        current_version: 1,
        version_count: 1,
        size_bytes: MEETING_SLIDES_MD.length,
        file_count: 1,
        created_at: iso(155),
        updated_at: iso(155),
        versions: [versionSummary(1, "5 页例会汇报稿", "slides.md", slidesFiles, iso(155))],
        current_files: toEntries(slidesFiles),
      },
      filesByVersion: { 1: slidesFiles },
    },
    {
      detail: {
        slug: "launch-cover-poster",
        title: "v1.0.10 发版宣传封面配图（16:9）",
        kind: "image",
        source: "published",
        icon: null,
        summary: "依据高对比暗色版式规范生成的 16:9 宣传封面配图，支持缩放与原图预览。",
        project: "视觉与创意配图",
        session_id: "demo-visual-cover",
        session_title: "活动海报版式诊断与新版本封面配图生成",
        profile: "default",
        entry_file: "launch-cover-v1010.png",
        file_path: null,
        url: null,
        language: null,
        current_version: 1,
        version_count: 1,
        size_bytes: DEMO_LAUNCH_COVER_PNG_BASE64.length,
        file_count: 1,
        created_at: iso(70),
        updated_at: iso(70),
        versions: [versionSummary(1, "高对比 16:9 封面图", "launch-cover-v1010.png", coverFiles, iso(70))],
        current_files: toEntries(coverFiles),
      },
      filesByVersion: { 1: coverFiles },
    },
    {
      detail: {
        slug: "brand-visual-spec",
        title: "16:9 宣传海报安全区与对比度版式图",
        kind: "svg",
        source: "published",
        icon: null,
        summary: "纯矢量版式规范图，标注主标题层级、卖点标签数量与二维码安全留白。",
        project: "视觉与创意配图",
        session_id: "demo-visual-cover",
        session_title: "活动海报版式诊断与新版本封面配图生成",
        profile: "default",
        entry_file: "graphic.svg",
        file_path: null,
        url: null,
        language: "xml",
        current_version: 1,
        version_count: 1,
        size_bytes: DEMO_BRAND_SPEC_SVG.length,
        file_count: 1,
        created_at: iso(68),
        updated_at: iso(68),
        versions: [versionSummary(1, "16:9 版式安全区规范", "graphic.svg", brandSpecFiles, iso(68))],
        current_files: toEntries(brandSpecFiles),
      },
      filesByVersion: { 1: brandSpecFiles },
    },
  ];
}
