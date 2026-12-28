import { getDefaultStore } from "jotai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import { __resetUiStoreForTests, readUiValue } from "./ui-store";
import { invalidateAttachedSessions, rememberSessionMapping, resolvePersistentSessionId } from "./session-map";
import { reattachAfterReconnect } from "@hermes/gateway-client";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
  attachedSessionOwner,
  explicitProfile,
  gatewaySessionMatchesProfile,
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  isExplicitProfileRouting,
  isSharedSessionId,
  noteListedSessions,
  rememberSessionProfile,
  rememberSessionProfiles,
  sessionProfileOf,
  sessionRoute,
  setExplicitProfileRouting,
  wireProfile,
  withProfileQuery,
} from "./session-profile";

describe("session-profile", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    invalidateAttachedSessions();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("只有和当前档案不同才带 profile", () => {
    expect(wireProfile("default")).toBeUndefined();
    expect(wireProfile(" ")).toBeUndefined();
    expect(wireProfile(null)).toBeUndefined();
    expect(wireProfile("work")).toBe("work");

    getDefaultStore().set(activeProfileAtom, "work");
    expect(wireProfile("work")).toBeUndefined();
    expect(wireProfile("default")).toBe("default");
  });

  it("规范多档案网关显式路由模式下不省略活跃档案", () => {
    setExplicitProfileRouting(true);
    expect(isExplicitProfileRouting()).toBe(true);
    expect(wireProfile("default")).toBe("default");
    expect(wireProfile(null)).toBe("default");
    expect(withProfileQuery("/api/sessions/s1", "default")).toBe("/api/sessions/s1?profile=default");

    getDefaultStore().set(activeProfileAtom, "work");
    expect(wireProfile("work")).toBe("work");
    expect(explicitProfile(null)).toBe("work");
    expect(withProfileQuery("/api/sessions/s1", "work")).toBe("/api/sessions/s1?profile=work");
  });

  it("REST 路径按需追加 profile 参数", () => {
    expect(withProfileQuery("/api/sessions/s1", "default")).toBe("/api/sessions/s1");
    expect(withProfileQuery("/api/sessions/s1", "work")).toBe("/api/sessions/s1?profile=work");
    expect(withProfileQuery("/api/sessions?limit=5", "a b")).toBe("/api/sessions?limit=5&profile=a%20b");
  });

  it("记下对话属于哪个档案，并沿网关 id 和持久 id 的别名找到", () => {
    rememberSessionProfile("stored-1", "work");
    rememberSessionMapping("gw-1", "stored-1");

    expect(sessionProfileOf("stored-1")).toBe("work");
    expect(sessionProfileOf("gw-1")).toBe("work");
    expect(sessionProfileOf("unknown")).toBeUndefined();
    expect(sessionProfileOf(undefined)).toBeUndefined();
  });

  it("记录写进 UI 存储，刷新页面后还在", () => {
    rememberSessionProfiles([["s1", "work"], ["s2", "default"], ["", "x"], ["s3", ""]]);
    expect(readUiValue("hermes.session-profiles", {})).toEqual({ s1: "work", s2: "default" });

    // 模拟刷新：内存记录清掉，从 UI 存储读回来。
    __resetSessionProfilesForTests();
    expect(sessionProfileOf("s1")).toBe("work");
    expect(sessionProfileOf("s3")).toBeUndefined();
  });

  it("对话链接：别的档案的对话带上 ?profile=", () => {
    rememberSessionProfile("s-work", "work");
    expect(sessionRoute("s-work")).toBe("/tasks/s-work?profile=work");
    expect(sessionRoute("s-default", "default")).toBe("/tasks/s-default");
    expect(sessionRoute("s-unknown")).toBe("/tasks/s-unknown");
    expect(sessionRoute("a/b", "x y")).toBe("/tasks/a%2Fb?profile=x%20y");
  });

  describe("同一个 id 在几个档案里（导入备份把 state.db 原样恢复成新档案）", () => {
    it("没打开过时按当前档案，不管哪个档案的列表先到", () => {
      noteListedSessions("restored-a", ["s1"]);
      noteListedSessions("default", ["s1", "s2"]);
      expect(sessionProfileOf("s1")).toBe("default");

      __resetUiStoreForTests();
      __resetSessionProfilesForTests();
      noteListedSessions("default", ["s1"]);
      noteListedSessions("restored-a", ["s1"]);
      expect(sessionProfileOf("s1")).toBe("default");
      expect(isSharedSessionId("s1")).toBe(true);
    });

    it("打开、续聊过哪一份就按哪一份；列表刷新不改", () => {
      noteListedSessions("default", ["s1"]);
      noteListedSessions("restored-a", ["s1"]);
      rememberSessionProfile("s1", "restored-a");
      expect(sessionProfileOf("s1")).toBe("restored-a");

      noteListedSessions("default", ["s1"]);
      noteListedSessions("restored-a", ["s1"]);
      expect(sessionProfileOf("s1")).toBe("restored-a");

      rememberSessionProfile("s1", "default");
      expect(sessionProfileOf("s1")).toBe("default");
    });

    it("在一份里聊过、点开另一份只看不发，再刷新或断线：恢复出的网关会话仍记在聊过的那一份", async () => {
      noteListedSessions("default", ["s1"]);
      noteListedSessions("restored-a", ["s1"]);
      // 在 restored-a 那份里聊过：网关会话 g1 属于 restored-a。
      rememberSessionProfile("s1", "restored-a");
      rememberSessionProfiles([["g1", "restored-a"]]);
      rememberSessionMapping("g1", "s1");
      // 点开 default 那份只看不发：持久 id 最近打开的变成 default，连着的网关会话还是 g1。
      rememberSessionProfile("s1", "default");
      expect(sessionProfileOf("s1")).toBe("default");

      const resume = vi.fn(async () => ({ session_id: "g2" }));
      await reattachAfterReconnect({
        getActiveSessionId: () => "g1",
        resolvePersistentId: (id) => resolvePersistentSessionId(id) ?? id,
        resolveOwner: attachedSessionOwner,
        resume,
        // 和 use-gateway 的 onResumed 一样记新网关会话的档案。
        onResumed: (gatewaySessionId, persistentId, _clarify, _turn, owner) => {
          rememberSessionProfiles([[gatewaySessionId, owner ?? sessionProfileOf(persistentId)]]);
          rememberSessionMapping(gatewaySessionId, persistentId);
        },
        onResumeFailed: () => undefined,
      });

      expect(resume).toHaveBeenCalledWith("s1", "restored-a");
      expect(sessionProfileOf("g2")).toBe("restored-a");
      // default 那份的页面不会接上 g2，发消息时会按 default 另外恢复。
      expect(gatewaySessionMatchesProfile("g2", "default")).toBe(false);
      expect(gatewaySessionMatchesProfile("g2", "restored-a")).toBe(true);
    });

    it("链接总是带上档案，当前档案的那份也带；不重名的链接和以前一样", () => {
      noteListedSessions("default", ["s1", "s2"]);
      noteListedSessions("restored-a", ["s1"]);
      expect(sessionRoute("s1", "default")).toBe("/tasks/s1?profile=default");
      expect(sessionRoute("s1", "restored-a")).toBe("/tasks/s1?profile=restored-a");
      expect(sessionRoute("s2", "default")).toBe("/tasks/s2");
      expect(isSharedSessionId("s2")).toBe(false);
    });

    it("写进存储：重名的记成一组，读回来顺序不变", () => {
      noteListedSessions("default", ["s1", "s2"]);
      noteListedSessions("restored-a", ["s1"]);
      expect(readUiValue("hermes.session-profiles", {})).toEqual({ s1: ["restored-a", "default"], s2: "default" });
      __resetSessionProfilesForTests();
      expect(sessionProfileOf("s1")).toBe("default");
      expect(isSharedSessionId("s1")).toBe(true);
    });
  });

  it("切换档案后 UI 存储换成新档案那份：并进内存，写入时不盖掉新档案原有的记录", () => {
    rememberSessionProfile("s-old", "work");
    // 切换档案：UI 存储重新加载成新档案的那份（里面是新档案上次记下的）。
    __resetUiStoreForTests({ "hermes.session-profiles": { "s-new": "default", "s-both": ["work", "default"] } });
    getDefaultStore().set(activeProfileAtom, "work");

    expect(sessionProfileOf("s-new")).toBe("default");
    expect(sessionProfileOf("s-both")).toBe("default");
    expect(sessionProfileOf("s-old")).toBe("work");

    rememberSessionProfile("s-3", "default");
    expect(readUiValue("hermes.session-profiles", {})).toEqual({
      "s-old": "work",
      "s-new": "default",
      "s-both": ["work", "default"],
      "s-3": "default",
    });
  });

  it("软切换代次单调递增，可围栏过滤切档前的迟到响应", () => {
    const g0 = getProfileSwitchGeneration();
    expect(isCurrentProfileGeneration(g0)).toBe(true);

    const g1 = advanceProfileSwitchGeneration();
    expect(g1).toBe(g0 + 1);
    expect(isCurrentProfileGeneration(g0)).toBe(false);
    expect(isCurrentProfileGeneration(g1)).toBe(true);
  });
});

