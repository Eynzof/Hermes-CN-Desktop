#!/usr/bin/env node
// 构建面向社区官网嵌入的 Hermes Agent 中文社区桌面版纯静态离线演示包：
// - 剥离 8.7 MB 打包中文字体（回退系统原生字体栈，保留 KaTeX 数学字体）
// - 强制 HashRouter + 自动进入纯内存离线演示模式（0 真实后端/网络请求）
// - 注入严格 CSP 防护头与 ?theme= 首帧无闪主题初始化
// - 输出 tour-anchors.json 供官网 /learn 交互教程校验与驱动锚点
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const script = fileURLToPath(import.meta.url);
const defaultRepoRoot = resolve(dirname(script), "..");
const webRoot = join(defaultRepoRoot, "web");

function sumDirBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += sumDirBytes(full);
    else total += statSync(full).size;
  }
  return total;
}

function listRelativeFiles(dir, prefix = "") {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listRelativeFiles(full, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

function stripJsComments(sourceText) {
  return sourceText.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (token) => (token.startsWith('"') || token.startsWith("'") ? token : ""),
  );
}

export function extractTourAnchorsFromSource(sourceText) {
  const stripped = stripJsComments(sourceText);
  const match = stripped.match(
    /export\s+const\s+TOUR_ANCHORS(?:\s*:\s*[^=]+)?\s*=\s*\[([\s\S]*?)\](?:\s*as\s+const\b|\s+satisfies\b)?/,
  );
  assert(match, "未能从 web/src/demo/tour-anchors.ts 解析 TOUR_ANCHORS 数组");
  const body = match[1];
  const anchors = [];
  const stringLiteralRe = /["']([^"']+)["']/g;
  for (const item of body.matchAll(stringLiteralRe)) {
    const key = item[1].trim();
    assert(key.length > 0, "TOUR_ANCHORS 不允许包含空字符串");
    anchors.push(key);
  }
  assert(anchors.length > 0, "TOUR_ANCHORS 不能为空");
  const seen = new Set();
  for (const key of anchors) {
    assert(!seen.has(key), `TOUR_ANCHORS 包含重复锚点: ${key}`);
    seen.add(key);
  }
  return anchors;
}

export function validateTourAnchorsManifest(manifest, expectedAnchors) {
  assert(manifest && typeof manifest === "object", "tour-anchors.json 必须是 JSON 对象");
  assert.equal(manifest.schemaVersion, 1, "tour-anchors.json 的 schemaVersion 必须为 1");
  assert(
    typeof manifest.desktopVersion === "string" && manifest.desktopVersion.trim().length > 0,
    "tour-anchors.json 缺少有效的 desktopVersion",
  );
  assert(
    Array.isArray(manifest.anchors) && manifest.anchors.length > 0,
    "tour-anchors.json 的 anchors 必须是非空数组",
  );
  const seen = new Set();
  for (const anchor of manifest.anchors) {
    assert(
      typeof anchor === "string" && anchor.trim().length > 0,
      "tour-anchors.json 包含无效锚点",
    );
    assert(!seen.has(anchor), `tour-anchors.json 包含重复锚点: ${anchor}`);
    seen.add(anchor);
  }
  if (expectedAnchors) {
    assert.deepEqual(
      manifest.anchors,
      expectedAnchors,
      "tour-anchors.json 的 anchors 与 tour-anchors.ts 不一致",
    );
  }
  return manifest;
}

export function resolveDesktopVersion(cliVersion, repoRoot = defaultRepoRoot) {
  if (typeof cliVersion === "string" && cliVersion.trim()) {
    return cliVersion.trim();
  }
  const pkgPath = join(repoRoot, "package.json");
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  }
  return "1.1.1";
}

export function writeTourAnchorsManifest({ outDir, desktopVersion, repoRoot = defaultRepoRoot }) {
  const anchorsPath = join(repoRoot, "web", "src", "demo", "tour-anchors.ts");
  assert(existsSync(anchorsPath), `缺少锚点定义文件: ${anchorsPath}`);
  const sourceText = readFileSync(anchorsPath, "utf8");
  const anchors = extractTourAnchorsFromSource(sourceText);
  const resolvedVersion = resolveDesktopVersion(desktopVersion, repoRoot);

  const manifest = {
    schemaVersion: 1,
    desktopVersion: resolvedVersion,
    anchors,
  };
  mkdirSync(outDir, { recursive: true });
  const manifestPath = join(outDir, "tour-anchors.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  assert(existsSync(manifestPath), `未能输出 ${manifestPath}`);
  const reparsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  validateTourAnchorsManifest(reparsed, anchors);
  return { manifestPath, manifest: reparsed };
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
  const desktopVersion = resolveDesktopVersion(values.version, defaultRepoRoot);

  const env = {
    ...process.env,
    HERMES_WEB_DEMO: "1",
    VITE_HERMES_WEB_DEMO: "1",
    HERMES_WEB_DEMO_BASE: base,
    HERMES_REMOTE_CONFIG_CHANNEL: "",
    HERMES_DESKTOP_APP_VERSION: desktopVersion,
  };

  console.log(`[build-web-demo] 开始构建社区桌面端纯静态 Web-Embed 包（base=${base}，version=${desktopVersion}）…`);
  execFileSync("pnpm", ["--filter", "@hermes/web", "exec", "vite", "build", `--base=${base}`], {
    cwd: defaultRepoRoot,
    env,
    stdio: "inherit",
  });

  assert(existsSync(join(distDir, "index.html")), "构建产物缺少 web/dist/index.html");

  const allFiles = listRelativeFiles(distDir);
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

  const { manifest } = writeTourAnchorsManifest({
    outDir,
    desktopVersion,
    repoRoot: defaultRepoRoot,
  });

  const outFiles = listRelativeFiles(outDir);
  const totalMiB = (sumDirBytes(outDir) / (1024 * 1024)).toFixed(2);
  console.log(
    `[build-web-demo] 构建完成: ${outDir}（共 ${outFiles.length} 个文件，总计 ${totalMiB} MiB，tour-anchors.json 含 ${manifest.anchors.length} 个锚点，已剥离 8.7 MB 字体，CSP 已启用）`,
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
