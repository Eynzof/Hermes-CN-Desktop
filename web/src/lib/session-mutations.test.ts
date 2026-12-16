import { describe, expect, it, vi } from "vitest";
import {
  createSessionMutationClient,
  deleteSessionFenced,
  describeDeleteFailure,
  describeSessionMutationError,
  isDefinitiveSessionMutationRejection,
  type SessionMutationSnapshot,
  type SessionMutationTransport,
} from "./session-mutations";

vi.mock("@/lib/transport", () => ({ fetchJSON: vi.fn(), deleteJSON: vi.fn() }));
import { __resetSessionProfilesForTests, noteListedSessions, rememberSessionProfile } from "./session-profile";
import { __resetUiStoreForTests } from "./ui-store";

const UPGRADE_409 =
  'HTTP 409: {"detail":"client_upgrade_required: this app is out of sync (different versions) with the Hermes backend; update the app to edit sessions"}';

function snapshot(overrides: Partial<SessionMutationSnapshot> = {}): SessionMutationSnapshot {
  return {
    session_id: "s1",
    exists: true,
    runtime_revision: 7,
    runtime_generation: 2,
    project_id: null,
    ...overrides,
  };
}

function transport(
  snap: SessionMutationSnapshot | (() => SessionMutationSnapshot),
  del: (path: string) => Promise<unknown> = async () => ({ ok: true, deleted_ids: ["s1"] }),
) {
  const fetchJSON = vi.fn(async (path: string) => {
    expect(path).toMatch(/\/mutation-snapshot$/);
    return typeof snap === "function" ? snap() : snap;
  });
  const deleteJSON = vi.fn(del);
  return { fetchJSON, deleteJSON, t: { fetchJSON, deleteJSON } as unknown as SessionMutationTransport };
}

function ids(prefix = "req") {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

describe("deleteSessionFenced", () => {
  it("先读 mutation-snapshot，再带上 request_id / expected_revision / expected_generation 发 DELETE", async () => {
    const { fetchJSON, deleteJSON, t } = transport(snapshot());
    const mutate = createSessionMutationClient(ids());

    const result = await deleteSessionFenced("s 1/x", t, mutate);

    expect(result).toEqual({ ok: true, deleted_ids: ["s1"] });
    expect(fetchJSON).toHaveBeenCalledWith("/api/sessions/s%201%2Fx/mutation-snapshot");
    expect(deleteJSON).toHaveBeenCalledTimes(1);
    const url = new URL(deleteJSON.mock.calls[0][0], "http://x");
    expect(url.pathname).toBe("/api/sessions/s%201%2Fx");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      request_id: "req-1",
      expected_revision: "7",
      expected_generation: "2",
    });
  });

  it("按列表行的档案删：同一个 id 在别的档案里也有、而且最近打开的是那一份，也不会删错", async () => {
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    noteListedSessions("default", ["s1"]);
    noteListedSessions("restored-a", ["s1"]);
    rememberSessionProfile("s1", "restored-a");
    const fetchJSON = vi.fn(async (_path: string) => snapshot());
    const deleteJSON = vi.fn(async (_path: string) => ({ ok: true, deleted_ids: ["s1"] }));
    const t = { fetchJSON, deleteJSON } as unknown as SessionMutationTransport;
    const mutate = createSessionMutationClient(ids());

    await deleteSessionFenced({ id: "s1", profile: "default" }, t, mutate);
    expect(fetchJSON).toHaveBeenLastCalledWith("/api/sessions/s1/mutation-snapshot");
    expect(new URL(deleteJSON.mock.calls[0][0], "http://x").searchParams.get("profile")).toBeNull();

    await deleteSessionFenced({ id: "s1", profile: "restored-a" }, t, mutate);
    expect(fetchJSON).toHaveBeenLastCalledWith("/api/sessions/s1/mutation-snapshot?profile=restored-a");
    expect(new URL(deleteJSON.mock.calls[1][0], "http://x").searchParams.get("profile")).toBe("restored-a");

    // 只给 id 时按记录找：最近打开的是恢复出来的那份。
    await deleteSessionFenced("s1", t, mutate);
    expect(fetchJSON).toHaveBeenLastCalledWith("/api/sessions/s1/mutation-snapshot?profile=restored-a");
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
  });

  it("快照显示会话已经不在时不发 DELETE，按已删除处理", async () => {
    const { deleteJSON, t } = transport(snapshot({ exists: false, runtime_revision: 0, runtime_generation: null }));

    const result = await deleteSessionFenced("gone", t, createSessionMutationClient(ids()));

    expect(result).toEqual({ ok: true, already_absent: true });
    expect(deleteJSON).not.toHaveBeenCalled();
  });

  it("内核明确拒绝（session_busy）后丢掉凭据，重试时重新读快照、换新的 request_id", async () => {
    let revision = 7;
    const { fetchJSON, deleteJSON, t } = transport(
      () => snapshot({ runtime_revision: revision }),
      async () => {
        throw new Error('HTTP 409: {"detail":"session_busy"}');
      },
    );
    const mutate = createSessionMutationClient(ids());

    await expect(deleteSessionFenced("s1", t, mutate)).rejects.toThrow("session_busy");
    revision = 8;
    deleteJSON.mockImplementation(async () => ({ ok: true }));
    await deleteSessionFenced("s1", t, mutate);

    expect(fetchJSON).toHaveBeenCalledTimes(2);
    const second = new URL(deleteJSON.mock.calls[1][0], "http://x").searchParams;
    expect(second.get("request_id")).toBe("req-2");
    expect(second.get("expected_revision")).toBe("8");
  });

  it("结果不明（超时、503）时保留凭据，重试沿用同一个 request_id，内核按回执去重", async () => {
    const { fetchJSON, deleteJSON, t } = transport(snapshot(), async () => {
      throw new Error('HTTP 503: {"detail":"owner_unreachable"}');
    });
    const mutate = createSessionMutationClient(ids());

    await expect(deleteSessionFenced("s1", t, mutate)).rejects.toThrow("owner_unreachable");
    deleteJSON.mockImplementation(async () => ({ ok: true }));
    await deleteSessionFenced("s1", t, mutate);

    expect(fetchJSON).toHaveBeenCalledTimes(1);
    const first = new URL(deleteJSON.mock.calls[0][0], "http://x").searchParams.get("request_id");
    const second = new URL(deleteJSON.mock.calls[1][0], "http://x").searchParams.get("request_id");
    expect(first).toBe("req-1");
    expect(second).toBe("req-1");
  });

  it("成功后凭据作废，同一个会话下次修改重新读快照", async () => {
    const { fetchJSON, t } = transport(snapshot());
    const mutate = createSessionMutationClient(ids());

    await deleteSessionFenced("s1", t, mutate);
    await deleteSessionFenced("s1", t, mutate);

    expect(fetchJSON).toHaveBeenCalledTimes(2);
  });

  it("快照格式不对时不发 DELETE，并给出可读的原因", async () => {
    const { deleteJSON, t } = transport(snapshot({ runtime_generation: null }));

    const error = await deleteSessionFenced("s1", t, createSessionMutationClient(ids())).catch((e: unknown) => e);

    expect(deleteJSON).not.toHaveBeenCalled();
    expect(isDefinitiveSessionMutationRejection(error)).toBe(true);
    expect(describeSessionMutationError(error)).toBe("读取对话状态失败，刷新列表后再试");
  });

  it("撞上内核独占维护锁时稍等重试，沿用同一个 request_id", async () => {
    const LOCK = 'HTTP 409: {"detail":"Exclusive maintenance refused: Gateway runtime already owns profile /x. Drain and stop the gateway, then retry."}';
    let calls = 0;
    const { fetchJSON, deleteJSON, t } = transport(snapshot(), async () => {
      calls += 1;
      if (calls < 3) throw new Error(LOCK);
      return { ok: true };
    });
    const wait = vi.fn(async () => {});

    await deleteSessionFenced("s1", t, createSessionMutationClient(ids()), wait);

    expect(deleteJSON).toHaveBeenCalledTimes(3);
    expect(fetchJSON).toHaveBeenCalledTimes(1);
    expect(wait.mock.calls).toEqual([[300], [800]]);
    const requestIds = deleteJSON.mock.calls.map(([path]) => new URL(path, "http://x").searchParams.get("request_id"));
    expect(new Set(requestIds)).toEqual(new Set(["req-1"]));
  });

  it("维护锁一直占着时最多试 3 次，然后给出可读原因", async () => {
    const LOCK = 'HTTP 409: {"detail":"Exclusive maintenance refused: busy"}';
    const { deleteJSON, t } = transport(snapshot(), async () => {
      throw new Error(LOCK);
    });

    const error = await deleteSessionFenced("s1", t, createSessionMutationClient(ids()), async () => {}).catch(
      (e: unknown) => e,
    );

    expect(deleteJSON).toHaveBeenCalledTimes(3);
    expect(describeSessionMutationError(error)).toBe(
      "内核正在处理另一项对话维护，稍后再试（HTTP 409 Exclusive maintenance refused）",
    );
  });

  it("内核没有回 ok 时按失败处理", async () => {
    const { t } = transport(snapshot(), async () => ({ ok: false }));

    await expect(deleteSessionFenced("s1", t, createSessionMutationClient(ids()))).rejects.toThrow(
      "delete_not_acknowledged",
    );
  });
});

describe("describeSessionMutationError", () => {
  it("把内核的 409 原文翻成中文，并带上状态码和原因代码", () => {
    expect(describeSessionMutationError(new Error(UPGRADE_409))).toBe(
      "App 与内核的对话修改协议不一致，请更新 App 后重试（HTTP 409 client_upgrade_required）",
    );
    expect(describeSessionMutationError(new Error('HTTP 409: {"detail":"session_busy"}'))).toBe(
      "这个对话正在运行或还有排队的消息，等它结束后再删除（HTTP 409 session_busy）",
    );
    expect(describeSessionMutationError(new Error('HTTP 503: {"detail":"owner_unavailable: starting: x"}'))).toBe(
      "内核正在启动或重启，稍后再试（HTTP 503 owner_unavailable）",
    );
  });

  it("连不上内核、或内核回了认不出的 5xx 时给出可读原因", () => {
    expect(describeSessionMutationError(new Error("HTTP 500: "))).toBe("内核暂时出错了，稍后再试（HTTP 500）");
    expect(describeSessionMutationError(new TypeError("Failed to fetch"))).toBe("连不上内核（可能正在重启），稍后再试");
    expect(
      describeSessionMutationError(new Error("error sending request for url (http://127.0.0.1:9120/api/sessions/x)")),
    ).toBe("连不上内核（可能正在重启），稍后再试");
  });

  it("认不出的错误保留原文", () => {
    expect(describeSessionMutationError(new Error("boom"))).toBe("boom");
    expect(describeSessionMutationError("network down")).toBe("network down");
  });
});

describe("describeDeleteFailure", () => {
  it("全部成功时返回 null", () => {
    expect(describeDeleteFailure({ succeededIds: ["a"], failed: [] })).toBeNull();
  });

  it("写明成功数、失败数和第一个失败原因", () => {
    expect(
      describeDeleteFailure({ succeededIds: [], failed: [{ id: "a", error: "对话刚被其它操作改动过，请再试一次" }] }),
    ).toBe("已删除 0 个对话，1 个删除失败：对话刚被其它操作改动过，请再试一次");
    expect(
      describeDeleteFailure({
        succeededIds: ["a", "b"],
        failed: [
          { id: "c", error: "x" },
          { id: "d", error: "y" },
        ],
      }),
    ).toBe("已删除 2 个对话，2 个删除失败：x");
  });
});
