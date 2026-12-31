import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJSON, isHttpStatus, postJSON } from "@/lib/transport";
import { createWikiHttpAdapter } from "./wiki-http-adapter";

const lockMock = vi.hoisted(() => ({ locked: false }));

vi.mock("@/lib/ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ui-store")>();
  return {
    ...actual,
    isProfileAuthorityLocked: () => lockMock.locked,
  };
});

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  isHttpStatus: (err: unknown, status: number) =>
    typeof err === "object" && err !== null && (err as { status?: number }).status === status,
}));

const mockFetchJSON = vi.mocked(fetchJSON);
const mockPostJSON = vi.mocked(postJSON);

beforeEach(() => {
  lockMock.locked = false;
  mockFetchJSON.mockReset();
  mockPostJSON.mockReset();
});

describe("WikiHttpAdapter (/api/plugins/wander_wiki/v1/*)", () => {
  it("routes all v1 & v2 Observatory contract endpoints through transport.ts with explicit profile scoping", async () => {
    const adapter = createWikiHttpAdapter({ profile: "personal" });

    mockFetchJSON.mockResolvedValueOnce({ ok: true, counts: { pages: 1 } });
    await adapter.getStatus();
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/status?profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ epoch: "ep-1", seq: 3, pages: [], blocks: [] });
    await adapter.getGraph();
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/graph?profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ reset: true, epoch: "ep-2", seq: 5 });
    await adapter.getChanges("ep-1", 3);
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/changes?epoch=ep-1&since=3&profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ epoch: "ep-1", seq: 3, links: [{ src: "a", dst: "b", kind: "mention", count: 2 }] });
    const links = await adapter.getLinks();
    expect(links?.links).toHaveLength(1);
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/links?profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ epoch: "ep-1", seq: 3, items: [] });
    await adapter.getJournal({ beforeSeq: 10, limit: 25 });
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/journal?before_seq=10&limit=25&profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ epoch: "ep-1", seq: 3, days: 92, buckets: [] });
    await adapter.getActivity({ days: 92 });
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/activity?days=92&profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({
      epoch: "ep-1",
      seq: 3,
      companionDays: 7,
      humanDecisions: 2,
      humanOps: 5,
      atlasSessions: 1,
      migrationAwakened: false,
      optedOut: false,
      milestones: [],
    });
    const journey = await adapter.getJourney();
    expect(journey?.companionDays).toBe(7);
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/journey?profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ hits: [{ pageUid: "p1", pageTitle: "T", blockUid: "b1", snippet: "S", score: 1, status: "active" }] });
    const hits = await adapter.search("项目", { includeHistory: true, limit: 8 });
    expect(hits).toHaveLength(1);
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/search?q=%E9%A1%B9%E7%9B%AE&include_history=true&limit=8&profile=personal",
      { signal: undefined },
    );

    mockFetchJSON.mockResolvedValueOnce({ items: [{ uid: "cl_1", status: "open" }] });
    const clarify = await adapter.getClarifyItems("open");
    expect(clarify).toHaveLength(1);
    expect(mockFetchJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/clarify?status=open&profile=personal",
      { signal: undefined },
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true, seq: 6 });
    const resClarify = await adapter.resolveClarify("cl_1", { answer: "保留" });
    expect(resClarify.seq).toBe(6);
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/clarify/cl_1/resolve?profile=personal",
      { answer: "保留", answeredBy: "human" },
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true, processed: 1, appliedOps: 2 });
    await adapter.triggerMaintain({ maxItems: 50 });
    // P1-5: maxItems clamped to server ceiling 10
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/maintain?profile=personal",
      { maxItems: 10 },
    );

    mockPostJSON.mockResolvedValueOnce({ applied: 1, versions: { b1: 2 }, conflicts: [] });
    await adapter.commitOps({ ops: [{ op: "page.upsert", uid: "p1", pinned: true }], actor: "human", baseEpoch: "ep-1" });
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/ops?profile=personal",
      { ops: [{ op: "page.upsert", uid: "p1", pinned: true }], actor: "human", baseEpoch: "ep-1" },
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true, undoneBatchId: "bat_1", seq: 6 });
    await adapter.undoBatch("bat_1");
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/undo?profile=personal",
      { batchId: "bat_1" },
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true });
    await adapter.migrate();
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/migrate?profile=personal",
      {},
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true, action: "activated", migratedPages: 4 });
    const boot = await adapter.bootstrap({ includeLegacy: true });
    expect(boot?.action).toBe("activated");
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/bootstrap?profile=personal",
      { includeLegacy: true },
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true });
    const ack = await adapter.acknowledgeAwakening();
    expect(ack?.ok).toBe(true);
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/journey/ack-awakening?profile=personal",
      {},
    );

    mockPostJSON.mockResolvedValueOnce({ ok: true });
    await adapter.rollback({ writeBackSummary: true });
    expect(mockPostJSON).toHaveBeenLastCalledWith(
      "/api/plugins/wander_wiki/v1/rollback?profile=personal",
      { writeBackSummary: true },
    );
  });

  it("P1-2 & P1-5: blocks all 8 POST write methods when profile authority is locked and enforces 100-op ceiling", () => {
    const adapter = createWikiHttpAdapter({ profile: "default" });

    // P1-5: Reject > 100 ops before reaching transport
    const tooManyOps = Array.from({ length: 101 }, (_, i) => ({ op: "page.delete" as const, uid: `p_${i}` }));
    expect(() => adapter.commitOps({ ops: tooManyOps })).toThrow(/1 至 100/);
    expect(mockPostJSON).not.toHaveBeenCalled();

    // P0-2: Reject blank/whitespace batchId before reaching transport
    expect(() => adapter.undoBatch("")).toThrow(/批次编号/);
    expect(() => adapter.undoBatch("   ")).toThrow(/批次编号/);
    expect(mockPostJSON).not.toHaveBeenCalled();

    // P1-2: All 8 POST methods must reject before calling postJSON when locked
    lockMock.locked = true;
    expect(() => adapter.resolveClarify("c1", { answer: "确认" })).toThrow(/已拒绝写入/);
    expect(() => adapter.triggerMaintain({ maxItems: 5 })).toThrow(/已拒绝写入/);
    expect(() => adapter.commitOps({ ops: [{ op: "page.upsert", uid: "p1", pinned: true }] })).toThrow(/已拒绝写入/);
    expect(() => adapter.undoBatch("bat_1")).toThrow(/已拒绝写入/);
    expect(() => adapter.migrate()).toThrow(/已拒绝写入/);
    expect(() => adapter.bootstrap()).toThrow(/已拒绝写入/);
    expect(() => adapter.acknowledgeAwakening()).toThrow(/已拒绝写入/);
    expect(() => adapter.rollback()).toThrow(/已拒绝写入/);
    expect(mockPostJSON).not.toHaveBeenCalled();
  });

  it("gracefully degrades v2 Observatory endpoints to null on HTTP 404 while rethrowing non-404 failures", async () => {
    const adapter = createWikiHttpAdapter({ profile: "default" });
    const notFound = Object.assign(new Error("Not Found"), { status: 404 });
    const serverError = Object.assign(new Error("Internal Error"), { status: 500 });
    expect(isHttpStatus(notFound, 404)).toBe(true);

    mockFetchJSON.mockRejectedValueOnce(notFound);
    expect(await adapter.getLinks()).toBeNull();

    mockFetchJSON.mockRejectedValueOnce(notFound);
    expect(await adapter.getJournal()).toBeNull();

    mockFetchJSON.mockRejectedValueOnce(notFound);
    expect(await adapter.getActivity()).toBeNull();

    mockFetchJSON.mockRejectedValueOnce(notFound);
    expect(await adapter.getJourney()).toBeNull();

    mockPostJSON.mockRejectedValueOnce(notFound);
    expect(await adapter.bootstrap()).toBeNull();

    mockPostJSON.mockRejectedValueOnce(notFound);
    expect(await adapter.acknowledgeAwakening()).toBeNull();

    mockFetchJSON.mockRejectedValueOnce(serverError);
    await expect(adapter.getLinks()).rejects.toThrow("Internal Error");

    mockPostJSON.mockRejectedValueOnce(serverError);
    await expect(adapter.acknowledgeAwakening()).rejects.toThrow("Internal Error");
  });
});
