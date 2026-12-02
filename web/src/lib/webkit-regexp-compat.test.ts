import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findUnprotectedLookbehind,
  parseCspDirectives,
  rewriteLegacyWebkitLookbehind,
  splitKeepTrailingWhitespace,
} from "./webkit-regexp-compat";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");

function resolveInstalledPackageFile(pkgName: string, entryFile: string): string {
  const directCandidates = [
    join(REPO_ROOT, "web", "node_modules", pkgName, entryFile),
    join(REPO_ROOT, "node_modules", pkgName, entryFile),
  ];
  for (const candidate of directCandidates) {
    if (existsSync(candidate)) return candidate;
  }

  const pnpmDir = join(REPO_ROOT, "node_modules", ".pnpm");
  const escapedPrefix = `${pkgName.replace("/", "+")}@`;
  const matchDir = readdirSync(pnpmDir).find((name) => name.startsWith(escapedPrefix));
  if (!matchDir) {
    throw new Error(`未在 node_modules 中找到已安装包 ${pkgName}`);
  }
  return join(pnpmDir, matchDir, "node_modules", pkgName, entryFile);
}

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, out);
    } else if (
      /\.(tsx?|mjs|cjs)$/.test(entry.name) &&
      !/\.(test|spec)\.[cm]?tsx?$/.test(entry.name)
    ) {
      out.push(fullPath);
    }
  }
  return out;
}

describe("Tauri CSP 与旧版 macOS WebKit 兼容性契约 (#422)", () => {
  it("tauri.conf.json 的 CSP 同时放行 Tauri v2 IPC 自定义协议与内联/协议字体资源", () => {
    const rawConf = readFileSync(join(REPO_ROOT, "tauri.conf.json"), "utf8");
    const conf = JSON.parse(rawConf) as {
      app?: { security?: { csp?: string } };
      bundle?: { macOS?: { minimumSystemVersion?: string } };
    };
    const csp = conf.app?.security?.csp ?? "";
    expect(csp.length).toBeGreaterThan(0);

    const directives = parseCspDirectives(csp);

    // 线索 1：Tauri v2 在 macOS/Linux WebKit 使用 `ipc://localhost` 自定义协议（CSP 需声明 `ipc:`），
    // 在 Windows WebView2 使用 `http://ipc.localhost`
    expect(directives["connect-src"]).toEqual(
      expect.arrayContaining(["'self'", "ipc:", "ipc://localhost", "http://ipc.localhost"]),
    );

    // 线索 2：内联 base64 woff2 字体与自定义协议 `hermesui:` 下的独立字体均须放行
    expect(directives["font-src"]).toEqual(
      expect.arrayContaining(["'self'", "data:", "hermesui:", "http://hermesui.localhost"]),
    );

    expect(directives["default-src"]).toEqual(
      expect.arrayContaining(["'self'", "hermesui:", "http://hermesui.localhost"]),
    );
    expect(directives["img-src"]).toEqual(
      expect.arrayContaining(["'self'", "data:", "blob:", "hermesui:", "http://hermesui.localhost"]),
    );
    expect(directives["media-src"]).toEqual(
      expect.arrayContaining(["'self'", "data:", "blob:", "hermesui:", "http://hermesui.localhost"]),
    );
  });

  it("vite.config.ts 显式锁定 Safari 14 编译目标并注册 WebKit 正则兼容插件", () => {
    const viteConfig = readFileSync(join(REPO_ROOT, "web/vite.config.ts"), "utf8");
    expect(viteConfig).toContain("hermesWebkitCompatPlugin()");
    expect(viteConfig).toContain('"safari14"');
  });

  it("仓库源码中不存在未受保护的 ES2018 正则后行断言 (?<= / (?<!)", () => {
    const compatHelperPath = resolve(HERE, "webkit-regexp-compat.ts");
    const files = [
      ...collectSourceFiles(join(REPO_ROOT, "web/src")),
      ...collectSourceFiles(join(REPO_ROOT, "packages")),
    ].filter((file) => resolve(file) !== compatHelperPath);

    const violations: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      const hits = findUnprotectedLookbehind(code);
      if (hits.length > 0) {
        violations.push(`${file}: ${hits.join(" | ")}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("splitKeepTrailingWhitespace 与 split(/(?<=\\s)/) 在各类空白与多语言边界下行为一致", () => {
    expect(splitKeepTrailingWhitespace("")).toEqual([]);

    const samples = [
      "hello world",
      "hello  world\nnext\tline ",
      "  leading and trailing  ",
      "中文 空格\n混合 🚀 emoji 测试",
      "singleword",
    ];
    const nativeLookbehind = new RegExp("(?<=\\s)");
    for (const sample of samples) {
      const actual = splitKeepTrailingWhitespace(sample);
      expect(actual.join("")).toBe(sample);
      expect(actual).toEqual(sample.split(nativeLookbehind));
    }
  });

  it("rewriteLegacyWebkitLookbehind 可转换 mdast-util-gfm-autolink-literal 并在旧版 Safari 下安全回退", () => {
    const autolinkPath = resolveInstalledPackageFile(
      "mdast-util-gfm-autolink-literal",
      "lib/index.js",
    );

    const source = readFileSync(autolinkPath, "utf8");
    expect(findUnprotectedLookbehind(source).length).toBeGreaterThan(0);

    const rewritten = rewriteLegacyWebkitLookbehind(source, autolinkPath);
    expect(rewritten).not.toBeNull();
    expect(findUnprotectedLookbehind(rewritten!)).toEqual([]);

    // 提取改写后的 IIFE 表达式并在禁用后行断言的模拟旧版 Safari 环境中求值
    const iifeMatch = rewritten!.match(/\(\(\)\s*=>\s*\{\s*try\s*\{[\s\S]*?\}\s*\}\)\(\)/);
    expect(iifeMatch).not.toBeNull();

    const OriginalRegExp = globalThis.RegExp;
    const LegacySafariRegExp = function (pattern: string | RegExp, flags?: string) {
      const src = typeof pattern === "string" ? pattern : pattern.source;
      if (src.includes("(?<=") || src.includes("(?<!")) {
        throw new SyntaxError("Invalid regular expression: invalid group specifier name");
      }
      return new OriginalRegExp(pattern, flags);
    } as unknown as RegExpConstructor;

    const evalFactory = new Function("RegExp", `return (${iifeMatch![0]});`) as (
      ctor: RegExpConstructor,
    ) => RegExp;

    const fallbackRegex = evalFactory(LegacySafariRegExp);
    expect(fallbackRegex).toBeInstanceOf(OriginalRegExp);

    const text = "请联系 dev.team+cn@hermesagent.org.cn 获取帮助";
    const match = fallbackRegex.exec(text);
    expect(match?.[1]).toBe("dev.team+cn");
    expect(match?.[2]).toBe("hermesagent.org.cn");
  });

  it("rewriteLegacyWebkitLookbehind 可将 remend 单波浪线规则改写为无后行断言等价实现", async () => {
    const remendPath = resolveInstalledPackageFile("remend", "dist/index.js");

    const source = readFileSync(remendPath, "utf8");
    expect(findUnprotectedLookbehind(source).length).toBeGreaterThan(0);

    const rewritten = rewriteLegacyWebkitLookbehind(source, remendPath);
    expect(rewritten).not.toBeNull();
    expect(findUnprotectedLookbehind(rewritten!)).toEqual([]);

    // 对比原版 remend 与改写后代码在各类输入上的输出完全一致
    const originalMod = (await import(pathToFileURL(remendPath).href)) as {
      default: (input: string) => string;
    };
    const cjsCode = rewritten!.replace(/export\s*\{[^}]+\}\s*;?\s*$/, "return $e;");
    const OriginalRegExp = globalThis.RegExp;
    const LegacySafariRegExp = function (pattern: string | RegExp, flags?: string) {
      const src = typeof pattern === "string" ? pattern : pattern.source;
      if (src.includes("(?<=") || src.includes("(?<!")) {
        throw new SyntaxError("Invalid regular expression: invalid group specifier name");
      }
      return new OriginalRegExp(pattern, flags);
    } as unknown as RegExpConstructor;

    const rewrittenRemend = new Function("RegExp", cjsCode)(LegacySafariRegExp) as (
      input: string,
    ) => string;

    const cases = [
      "价格区间 20~30 元，连写 a~b~c 测试",
      "保留删除线 ~~已废弃方案~~ 不被转义",
      "行内代码 `20~30` 与代码块 ```\n10~20\n``` 保持原样",
      "Unicode 字符 测试~示例 与 _foo~bar_ 边界",
    ];
    for (const input of cases) {
      expect(rewrittenRemend(input)).toBe(originalMod.default(input));
    }
  });
});
