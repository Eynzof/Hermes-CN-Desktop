import { getDefaultStore } from "jotai";
import { beforeEach, describe, expect, it } from "vitest";
import { activeProfileAtom } from "@/stores/ui";
import { __resetUiStoreForTests, readUiValue } from "./ui-store";
import { invalidateAttachedSessions, rememberSessionMapping } from "./session-map";
import {
  __resetSessionProfilesForTests,
  rememberSessionProfile,
  rememberSessionProfiles,
  sessionProfileOf,
  sessionRoute,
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
});
