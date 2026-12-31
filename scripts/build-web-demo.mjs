#!/usr/bin/env node
// 构建面向社区官网嵌入的 Hermes Agent 中文社区桌面版纯静态离线演示包：
// - 剥离 8.7 MB 打包中文字体（回退系统原生字体栈，保留 KaTeX 数学字体）
// - 强制 HashRouter + 自动进入纯内存离线演示模式（0 真实后端/网络请求）
// - 注入严格 CSP 防护头与 ?theme= 首帧无闪主题初始化
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const script = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(script), "..");
const webRoot = join(repoRoot, "web");

function sumDirBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += sumDirBytes(full);
    else total += statSync(full).size;
  }
  return total;
}

export function buildWebDemo(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: "string" },
      version: { type: "string" },
      base: { type: "string" },
    },
  });

  const outDir = resolve(values.out || join(webRoot, "dist-demo"));
  const distDir = join(webRoot, "dist");
  const rawBase = (values.base || "./").trim();
  const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;

  const env = {
    ...process.env,
    HERMES_WEB_DEMO: "1",
    VITE_HERMES_WEB_DEMO: "1",
    HERMES_WEB_DEMO_BASE: base,
    HERMES_REMOTE_CONFIG_CHANNEL: "",
    ...(values.version ? { HERMES_DESKTOP_APP_VERSION: values.version.trim() } : {}),
  };

  console.log(`[build-web-demo] 开始构建社区桌面端纯静态 Web-Embed 包（base=${base}）…`);
  execFileSync("pnpm", ["--filter", "@hermes/web", "exec", "vite", "build", `--base=${base}`], {
    cwd: repoRoot,
    env,
    stdio: "inherit",
  });

  assert(existsSync(join(distDir, "index.html")), "构建产物缺少 web/dist/index.html");

  const allFiles = readdirSync(distDir, { recursive: true }).map((entry) => String(entry));
  const heavyFonts = allFiles.filter((file) => /HarmonyOS_Sans/i.test(file));
  assert.equal(
    heavyFonts.length,
    0,
    `网页演示产物不应包含 HarmonyOS 打包大字体，实际发现: ${heavyFonts.join(", ")}`,
  );

  const html = readFileSync(join(distDir, "index.html"), "utf8");
  assert(html.includes("Content-Security-Policy"), "网页演示 index.html 缺少 CSP 防护头");

  if (outDir !== distDir) {
    if (existsSync(outDir)) {
      rmSync(outDir, { recursive: true, force: true });
    }
    cpSync(distDir, outDir, { recursive: true });
  }

  const totalMiB = (sumDirBytes(outDir) / (1024 * 1024)).toFixed(2);
  console.log(
    `[build-web-demo] 构建完成: ${outDir}（共 ${allFiles.length} 个文件，总计 ${totalMiB} MiB，已剥离 8.7 MB 字体，CSP 已启用）`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(script)) {
  try {
    buildWebDemo(process.argv.slice(2));
  } catch (error) {
    console.error("[build-web-demo] 构建失败:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
