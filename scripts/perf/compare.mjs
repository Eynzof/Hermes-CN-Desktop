#!/usr/bin/env node
// Print a baseline-vs-current Markdown table for two bench results.
//   node scripts/perf/compare.mjs <baseline.json> [current.json = results/latest.json]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMarkdown } from "./lib/report.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const [basePath, currentPath = join(HERE, "results", "latest.json")] = process.argv.slice(2);
if (!basePath) {
  console.error("usage: node scripts/perf/compare.mjs <baseline.json> [current.json]");
  process.exit(2);
}
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
process.stdout.write(renderMarkdown(read(currentPath), read(basePath)));
