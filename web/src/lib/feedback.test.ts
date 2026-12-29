// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { crashSeed, previewInput, publicIssue, receipts, rememberSubmission, saveReceipt, type Receipt } from "./feedback";

const base = "https://example.org/api/feedback";
const token = "fbt_" + "a".repeat(64);
const item: Receipt = {
  category: "startup_failure", title: "private description", createdAt: 10,
  ticketId: "FB-20261230-22AA", ticketToken: token,
};

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("bounds, deduplicates and isolates receipts by endpoint without persisting free text", () => {
  for (let n = 0; n < 51; n++) {
    const r = { ...item, createdAt: n, ticketId: "FB-20261230-" + (1000 + n),
      replies: ["private reply"], contact: "private contact", uploadToken: "private upload" };
    expect(saveReceipt(base, r)).toBe(true);
  }
  const list = receipts(base);
  expect(list).toHaveLength(50);
  expect(list[0].createdAt).toBe(50);
  expect(list[49].createdAt).toBe(1);
  expect(receipts(base + "/other")).toEqual([]);
  expect(localStorage.length).toBe(1);
  expect(JSON.stringify(localStorage)).not.toContain("private");
  saveReceipt(base, { ...list[0], status: "resolved" });
  expect(receipts(base)[0].status).toBe("resolved");
  const duplicate = { ok: true as const, ticketId: list[0].ticketId, duplicate: true, bundleUploaded: false, canRetry: false };
  expect(rememberSubmission(base, duplicate, "startup_failure")).toBe(true);
  expect(receipts(base)[0].ticketToken).toBe(token);
  expect(rememberSubmission(base, { ...duplicate, ticketId: item.ticketId }, "startup_failure")).toBe(false);
});

it("tolerates broken storage and refuses invalid credentials or links", () => {
  expect(saveReceipt(base, { ...item, ticketToken: "fbu_" + "a".repeat(64) })).toBe(false);
  expect(saveReceipt(base, { ...item, ticketId: "../admin" })).toBe(false);
  expect(publicIssue("javascript:alert(1)")).toBeUndefined();
  expect(publicIssue("https://github.com.evil.org/org/repo/issues/1")).toBeUndefined();
  expect(publicIssue("https://github.com/org/repo/issues/123")).toBeTruthy();
  vi.spyOn(Storage.prototype, "getItem").mockReturnValue("not-json");
  expect(receipts(base)).toEqual([]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  expect(saveReceipt(base, item)).toBe(false);
});

it("takes only recent warnings and errors with no payloads, raw crash text or route IDs", () => {
  const events = Array.from({ length: 32 }, (_, id) => ({
    id, ts: id, type: "gateway" as const, level: "warn" as const, summary: "failure " + id + " · sid=private",
    payload: { prompt: "private" },
  }));
  const preview = previewInput([...events,
    { id: 32, ts: 32, type: "console", level: "info", summary: "private" },
    { id: 33, ts: 33, type: "exception", level: "error", summary: "TypeError: private" },
  ]);
  expect(preview.frontendDebug).toHaveLength(30);
  expect(preview.frontendDebug[0].summary).toBe("failure 3");
  expect(JSON.stringify(preview)).not.toContain("private");
  expect(crashSeed("private", "#/chat/private?token=private").description).toBe("页面崩溃，错误类型 Error，所在页面 /chat");
});
