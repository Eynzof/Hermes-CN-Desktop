import { describe, expect, it } from "vitest";
import { jsonPreview } from "./json-shorten";

describe("jsonPreview", () => {
  it("returns plain pretty JSON when nothing needs cutting", () => {
    expect(jsonPreview({ a: 1, b: ["x"] })).toEqual({ text: JSON.stringify({ a: 1, b: ["x"] }, null, 2) });
  });

  it("cuts long strings and arrays but keeps the JSON valid", () => {
    const value = { body: "字".repeat(250), items: Array.from({ length: 25 }, (_, i) => i) };
    const { text, full } = jsonPreview(value);
    const shown = JSON.parse(text) as { body: string; items: unknown[] };
    expect(shown.body).toBe(`${"字".repeat(200)}…（共 250 字）`);
    expect(shown.items).toHaveLength(21);
    expect(shown.items[20]).toBe("… 还有 5 项");
    expect(full).toBe(JSON.stringify(value, null, 2));
  });

  it("folds deep levels and wide objects", () => {
    const deep = { a: { b: { c: { d: 1 } } } };
    expect(JSON.parse(jsonPreview(deep, { maxDepth: 2 }).text)).toEqual({ a: { b: "{… 1 个字段}" } });
    const wide = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, i]));
    expect(JSON.parse(jsonPreview(wide, { maxKeys: 3 }).text)).toEqual({ k0: 0, k1: 1, k2: 2, "…": "还有 2 个字段" });
  });
});
