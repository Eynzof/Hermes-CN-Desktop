// 开发和测试用的事件样本。事件顺序、工具名、参数和结果的形状照真实 Hermes 会话
// （state.db 的 tool_calls / role=tool / reasoning）整理；内容全部是虚构的，
// 不含任何真实路径、命令输出或对话。

import type { ActivityEvent } from "../types";

/** 2026-12-04 13:20:00（UTC+8）。 */
export const T0 = Date.UTC(2026, 11, 4, 5, 20, 0);
const at = (seconds: number) => T0 + Math.round(seconds * 1000);

const json = (value: unknown) => JSON.stringify(value);

/**
 * 两个回合：修构建（读文件、改文件、跑命令、待办），25 分钟后再问一个调研问题
 * （网页、子 agent、向用户提问）。
 */
export const codingSession: ActivityEvent[] = [
  { kind: "user", id: "u1", at: at(0), text: "帮我把 docs 站点的构建修好，pnpm build 一直报错。修完跑一遍检查。" },
  { kind: "reasoning", id: "r1", at: at(2), text: "先跑一次构建，看完整的报错。" },
  {
    kind: "tool",
    id: "t1",
    at: at(3),
    name: "terminal",
    args: json({ command: "cd ~/work/docs-site && pnpm build 2>&1 | tail -20", timeout: 300 }),
    status: "error",
    durationMs: 8300,
    result: json({
      output:
        "> docs-site@1.4.0 build\n> vite build\n\nsrc/theme/index.ts:1:15 - error TS2307: Cannot find module './colors' or its corresponding type declarations.\n\n1 export * from './colors'\n                ~~~~~~~~~~\n\nFound 1 error.",
      exit_code: 1,
      error: null,
      elapsed_seconds: 8.2,
    }),
  },
  { kind: "reasoning", id: "r2", at: at(12), text: "**缺了 theme/colors 模块**，看看 theme 目录里现在有什么。" },
  {
    kind: "tool",
    id: "t2",
    at: at(13),
    name: "search_files",
    args: json({ pattern: "colors*", path: "src/theme", target: "files" }),
    status: "ok",
    durationMs: 300,
    result: json({ total_count: 2, files: ["src/theme/colors.legacy.ts", "src/theme/index.ts"] }),
  },
  {
    kind: "tool",
    id: "t3",
    at: at(14),
    name: "read_file",
    args: json({ path: "src/theme/index.ts", offset: 1, limit: 40 }),
    status: "ok",
    durationMs: 120,
    result: json({
      content: "1|export * from './colors'\n2|export * from './spacing'\n3|export * from './type-scale'\n",
      total_lines: 3,
      file_size: 82,
      truncated: false,
    }),
  },
  {
    kind: "tool",
    id: "t4",
    at: at(15),
    name: "read_file",
    args: json({ path: "src/theme/colors.legacy.ts" }),
    status: "ok",
    durationMs: 110,
    result: json({
      content: "1|export const ink = '#1F2023'\n2|export const line = '#E9E9EA19'\n3|export const accent = '#E97342'\n",
      total_lines: 3,
      file_size: 104,
      truncated: false,
    }),
  },
  {
    kind: "tool",
    id: "t4b",
    at: at(16),
    name: "read_file",
    args: json({ path: "package.json" }),
    status: "ok",
    durationMs: 90,
    result: json({ content: '1|{\n2|  "name": "docs-site",\n3|  "version": "1.4.0"\n4|}\n', total_lines: 4, file_size: 48, truncated: false }),
  },
  {
    kind: "assistant_text",
    id: "a1",
    at: at(18),
    final: false,
    text: "colors 模块被改名成了 colors.legacy.ts，入口还在导出旧名字。我把导出改回来。",
  },
  {
    kind: "tool",
    id: "t5",
    at: at(19),
    name: "patch",
    args: json({
      path: "src/theme/index.ts",
      old_string: "export * from './colors'",
      new_string: "export * from './colors.legacy'",
      replace_all: false,
    }),
    status: "ok",
    durationMs: 800,
    result: json({
      success: true,
      diff:
        "--- a/src/theme/index.ts\n+++ b/src/theme/index.ts\n@@ -1,3 +1,3 @@\n-export * from './colors'\n+export * from './colors.legacy'\n export * from './spacing'\n export * from './type-scale'\n",
      files_modified: ["src/theme/index.ts"],
    }),
  },
  {
    kind: "tool",
    id: "t6",
    at: at(21),
    name: "write_file",
    args: json({
      path: "src/theme/README.md",
      content: "# Theme\n\n颜色定义在 `colors.legacy.ts`，入口 `index.ts` 统一导出。\n改名时记得同步入口。\n",
    }),
    status: "ok",
    durationMs: 60,
    result: json({ bytes_written: 132, dirs_created: false, verified: true }),
  },
  {
    kind: "tool",
    id: "t7",
    at: at(22),
    name: "terminal",
    args: json({ command: "pnpm build", workdir: "~/work/docs-site", timeout: 300 }),
    status: "ok",
    durationMs: 12600,
    result: json({
      output: "> docs-site@1.4.0 build\n> vite build\n\n\u001b[32m✓\u001b[39m 214 modules transformed.\n\u001b[32m✓ built in 12.4s\u001b[39m",
      exit_code: 0,
      error: null,
      elapsed_seconds: 12.6,
    }),
  },
  {
    kind: "tool",
    id: "t8",
    at: at(36),
    name: "todo",
    args: json({
      todos: [
        { id: "1", content: "修复 theme 入口导出", status: "completed" },
        { id: "2", content: "跑 pnpm check", status: "in_progress" },
        { id: "3", content: "补一段 theme 说明", status: "completed" },
      ],
      merge: false,
    }),
    status: "ok",
    durationMs: 20,
    result: json({ todos: 3, completed: 2 }),
  },
  {
    kind: "tool",
    id: "t9",
    at: at(37),
    name: "terminal",
    args: json({ command: "pnpm check", workdir: "~/work/docs-site", timeout: 600 }),
    status: "ok",
    durationMs: 21000,
    result: json({
      output: " ✓ src/theme/index.test.ts (6)\n ✓ src/nav/sidebar.test.ts (21)\n ✓ src/search/index.test.ts (56)\n\n Test Files  3 passed (3)\n      Tests  83 passed (83)",
      exit_code: 0,
      error: null,
      elapsed_seconds: 21,
    }),
  },
  { kind: "reasoning", id: "r3", at: at(59), text: "构建和检查都过了，整理结论。" },
  {
    kind: "assistant_text",
    id: "a2",
    at: at(61),
    final: true,
    text:
      "修好了。\n\n- **原因**：`src/theme/colors.ts` 被改名成 `colors.legacy.ts`，入口 `index.ts` 还在导出旧名字。\n- **修改**：入口改为导出 `./colors.legacy`；另外补了一段 `src/theme/README.md`。\n- **验证**：`pnpm build` 通过（12.4 秒），`pnpm check` 83/83 通过。",
  },
  { kind: "state", id: "s1", at: at(62), state: "done" },

  // —— 25 分钟后 ——
  { kind: "user", id: "u2", at: at(1562), text: "顺便查一下 Vite 6 有没有会影响我们的破坏性变更？" },
  { kind: "reasoning", id: "r4", at: at(1564), text: "先搜迁移指南，再让子 agent 对照我们的配置逐条检查。" },
  {
    kind: "tool",
    id: "t10",
    at: at(1565),
    name: "web_search",
    args: json({ query: "Vite 6 migration guide breaking changes", limit: 5 }),
    status: "ok",
    durationMs: 1900,
    result:
      '<untrusted_tool_output source="web_search">\n1. Migration from v5 — vite.dev/guide/migration\n2. Vite 6.0 is out! — vite.dev/blog/announcing-vite6\n</untrusted_tool_output>',
  },
  {
    kind: "tool",
    id: "t11",
    at: at(1567),
    name: "web_extract",
    args: json({ urls: ["https://vite.dev/guide/migration"] }),
    status: "ok",
    durationMs: 3200,
    result:
      '<untrusted_tool_output source="web_extract">\n# Migration from v5\n\n## Environment API\n...\n## resolve.conditions default changed\n...\n</untrusted_tool_output>',
  },
  {
    kind: "tool",
    id: "t12",
    at: at(1571),
    name: "delegate_task",
    args: json({
      goal: "对照 Vite 6 迁移指南检查 docs-site 的 vite.config.ts 和插件",
      context: "只读检查，不要改文件。列出受影响的配置项。",
      toolsets: ["file", "terminal"],
    }),
    status: "ok",
    durationMs: 41000,
    result: json({ summary: "受影响 1 项：resolve.conditions 默认值变化；其余插件兼容。" }),
  },
  {
    kind: "tool",
    id: "t12a",
    at: at(1574),
    name: "read_file",
    args: json({ path: "vite.config.ts" }),
    status: "ok",
    durationMs: 100,
    parentId: "t12",
    result: json({ content: "1|import { defineConfig } from 'vite'\n2|export default defineConfig({})\n", total_lines: 2 }),
  },
  {
    kind: "tool",
    id: "t12b",
    at: at(1580),
    name: "terminal",
    args: json({ command: "pnpm ls vite @vitejs/plugin-react" }),
    status: "ok",
    durationMs: 2100,
    parentId: "t12",
    result: json({ output: "vite 5.4.11\n@vitejs/plugin-react 4.3.4", exit_code: 0 }),
  },
  {
    kind: "assistant_text",
    id: "a3",
    at: at(1613),
    final: false,
    text: "只有 resolve.conditions 的默认值变化会影响我们，升级前要先确认一下。",
  },
  {
    kind: "tool",
    id: "t13",
    at: at(1614),
    name: "clarify",
    args: json({ questions: [{ question: "要不要现在就升级到 Vite 6？", choices: ["现在升级", "先不升级"] }] }),
    status: "ok",
    durationMs: 48000,
    result: json({ responses: [{ question: "要不要现在就升级到 Vite 6？", answer: "先不升级" }], outcome: "answered" }),
  },
  { kind: "state", id: "s2", at: at(1615), state: "waiting_user", detail: "要不要现在就升级到 Vite 6？" },
  {
    kind: "assistant_text",
    id: "a4",
    at: at(1664),
    final: true,
    text:
      "好的，先不升级。记录一下结论：\n\n| 变更 | 影响 |\n|---|---|\n| resolve.conditions 默认值 | 需要在配置里显式写上 |\n| Environment API | 不影响 |\n\n以后升级时先改这一项。",
  },
  { kind: "state", id: "s3", at: at(1665), state: "done" },
];

/** 正在进行的回合：读完一个文件，正在跑 pnpm check。 */
export const liveTurn: ActivityEvent[] = [
  { kind: "user", id: "lu1", at: at(0), text: "跑一下检查，挂了就修。" },
  { kind: "reasoning", id: "lr1", at: at(1), text: "先看脚本定义。" },
  {
    kind: "tool",
    id: "lt1",
    at: at(2),
    name: "read_file",
    args: { path: "package.json" },
    status: "ok",
    durationMs: 90,
    result: json({ content: '1|{ "scripts": { "check": "vitest run" } }\n', total_lines: 1 }),
  },
  {
    kind: "tool",
    id: "lt2",
    at: at(3),
    name: "terminal",
    args: { command: "pnpm check", timeout: 600 },
    status: "running",
  },
];

/** 失败收尾的回合：命令失败、出错状态。 */
export const failedTurn: ActivityEvent[] = [
  { kind: "user", id: "fu1", at: at(0), text: "部署到预发环境。" },
  {
    kind: "tool",
    id: "ft1",
    at: at(1),
    name: "terminal",
    args: { command: "pnpm deploy:staging" },
    status: "error",
    durationMs: 4000,
    result: json({ output: "Error: missing DEPLOY_TOKEN", exit_code: 2, error: null }),
  },
  { kind: "state", id: "fs1", at: at(6), state: "error", detail: "部署命令失败：缺少部署凭据" },
];

const READ_PATHS = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts", "README.md"];

/**
 * 大历史：rounds 个回合，每个回合一大组（stepsPerTurn 个读文件/搜索/命令交替），
 * 用来测分组和面板在 500+ 事件下不卡。确定性生成，没有随机数。
 */
export function largeHistory(rounds: number, stepsPerTurn: number): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  let clock = T0;
  for (let r = 0; r < rounds; r += 1) {
    events.push({ kind: "user", id: `L${r}-u`, at: clock, text: `第 ${r + 1} 轮：批量检查。` });
    clock += 1000;
    for (let s = 0; s < stepsPerTurn; s += 1) {
      const id = `L${r}-t${s}`;
      const mod = s % 3;
      if (mod === 0) {
        events.push({ kind: "tool", id, at: clock, name: "read_file", args: { path: READ_PATHS[(s / 3) % READ_PATHS.length] }, status: "ok", durationMs: 50, result: json({ content: "1|ok\n", total_lines: 1 }) });
      } else if (mod === 1) {
        events.push({ kind: "tool", id, at: clock, name: "search_files", args: { pattern: `TODO-${s}` }, status: "ok", durationMs: 40, result: json({ total_count: 0, matches_text: "" }) });
      } else {
        events.push({ kind: "tool", id, at: clock, name: "terminal", args: { command: `node scripts/check.mjs --shard ${s}` }, status: s % 50 === 2 ? "error" : "ok", durationMs: 300, result: json({ output: `shard ${s} ok`, exit_code: s % 50 === 2 ? 1 : 0 }) });
      }
      clock += 400;
    }
    events.push({ kind: "assistant_text", id: `L${r}-a`, at: clock, final: true, text: `第 ${r + 1} 轮完成。` });
    events.push({ kind: "state", id: `L${r}-s`, at: clock + 10, state: "done" });
    clock += 60_000;
  }
  return events;
}
