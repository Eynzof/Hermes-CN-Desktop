import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isLocalEndpointProvider } from "@/components/chat/model-picker-helpers";
import { buildCandidates, modelPickerHost } from "@/components/chat/model-picker-candidates";
import { canParseUrl } from "./url-utils";

function withMissingUrlCanParse<T>(fn: () => T): T {
  const urlCtor = URL as unknown as Record<string, unknown>;
  const original = Object.getOwnPropertyDescriptor(URL, "canParse");
  Object.defineProperty(URL, "canParse", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    expect(urlCtor.canParse).toBeUndefined();
    return fn();
  } finally {
    if (original) {
      Object.defineProperty(URL, "canParse", original);
    } else {
      delete urlCtor.canParse;
    }
  }
}

function stripJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function walkProductionSourceFiles(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "coverage", "target"].includes(entry.name)) {
        walkProductionSourceFiles(full, out);
      }
      continue;
    }
    if (!/\.(?:[cm]?[jt]sx?)$/.test(entry.name)) continue;
    if (/\.(?:test|spec)\./.test(entry.name)) continue;
    out.push(full);
  }
}

describe("canParseUrl (old Windows WebView2 < Chromium 120 compatibility)", () => {
  const validUrls = [
    "https://api.deepseek.com/v1",
    "http://127.0.0.1:11434/v1",
    "http://localhost:9131/v1",
    "http://[::1]:8080/v1",
    "ws://127.0.0.1:9120/api/ws",
  ];
  const invalidUrls = [
    "",
    "not-a-url",
    "http://",
    "://missing-scheme",
    "/relative/path",
    "http://[::1",
  ];

  it("validates valid and invalid URLs accurately", () => {
    for (const url of validUrls) {
      expect(canParseUrl(url)).toBe(true);
    }
    for (const url of invalidUrls) {
      expect(canParseUrl(url)).toBe(false);
    }
    expect(canParseUrl(undefined as unknown as string)).toBe(false);
    expect(canParseUrl(null as unknown as string)).toBe(false);
  });

  it("works for canParseUrl, isLocalEndpointProvider, and modelPickerHost even when URL.canParse is undefined", () => {
    withMissingUrlCanParse(() => {
      for (const url of validUrls) {
        expect(canParseUrl(url)).toBe(true);
      }
      for (const url of invalidUrls) {
        expect(canParseUrl(url)).toBe(false);
      }

      expect(isLocalEndpointProvider({ slug: "custom:local", api_url: "http://127.0.0.1:11434/v1" })).toBe(true);
      expect(isLocalEndpointProvider({ slug: "custom:local", api_url: "http://localhost:8000/v1" })).toBe(true);
      expect(isLocalEndpointProvider({ slug: "custom:remote", api_url: "https://api.deepseek.com/v1" })).toBe(false);
      expect(isLocalEndpointProvider({ slug: "custom:broken", api_url: "not a valid url" })).toBe(false);

      const { all: [candidate] } = buildCandidates(
        { providers: [{ slug: "deepseek", models: ["deepseek-chat"] }] },
        [],
      );
      expect(modelPickerHost(candidate!, { providers: { deepseek: { base_url: "http://localhost:9131/v1" } } })).toBe(
        "localhost:9131",
      );
      expect(modelPickerHost(candidate!, { providers: { deepseek: { base_url: "invalid-url" } } })).toBe("");
    });
  });

  it("forbids reintroducing URL.canParse anywhere in web/src/ or packages/", () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const files: string[] = [];
    walkProductionSourceFiles(path.join(repoRoot, "web", "src"), files);
    walkProductionSourceFiles(path.join(repoRoot, "packages"), files);

    expect(files.length).toBeGreaterThan(0);
    const forbiddenPattern = /\bURL\s*\.\s*canParse\b/;
    const offenders: string[] = [];
    for (const file of files) {
      const sanitized = stripJsComments(fs.readFileSync(file, "utf8"));
      if (forbiddenPattern.test(sanitized)) {
        offenders.push(path.relative(repoRoot, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
