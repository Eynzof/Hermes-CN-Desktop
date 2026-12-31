import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "./gateway-client-types";
import { renameSession } from "./session-rename";
import { readSessionTitleOverrides } from "./session-ui-state";
import { __resetUiStoreForTests } from "./ui-store";
import { invalidateAttachedSessions, rememberSessionMapping } from "./session-map";
import { __resetSessionProfilesForTests, rememberSessionProfile } from "./session-profile";

beforeEach(() => {
  __resetUiStoreForTests();
  vi.stubGlobal("window", {
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("renameSession", () => {
  it("rejects empty titles", async () => {
    const setSessionTitle = vi.fn();
    const resumeSession = vi.fn();
    await expect(
      renameSession("sess_1", "   ", { setSessionTitle, resumeSession }),
    ).rejects.toThrow(/请输入对话名称/);
    expect(setSessionTitle).not.toHaveBeenCalled();
    expect(resumeSession).not.toHaveBeenCalled();
  });

  it("persists the title returned by the gateway", async () => {
    const setSessionTitle = vi.fn().mockResolvedValue("整理后的标题");
    const resumeSession = vi.fn();
    const result = await renameSession("sess_1", "  我的标题  ", {
      setSessionTitle,
      resumeSession,
    });
    expect(result).toBe("整理后的标题");
    expect(setSessionTitle).toHaveBeenCalledWith("sess_1", "我的标题");
    expect(resumeSession).not.toHaveBeenCalled();
    expect(readSessionTitleOverrides()).toEqual({ sess_1: "整理后的标题" });
  });

  it("falls back to the trimmed input when the gateway returns nothing", async () => {
    const setSessionTitle = vi.fn().mockResolvedValue(undefined);
    const resumeSession = vi.fn();
    const result = await renameSession("sess_2", "新标题", {
      setSessionTitle,
      resumeSession,
    });
    expect(result).toBe("新标题");
    expect(readSessionTitleOverrides()).toEqual({ sess_2: "新标题" });
  });

  it("retries via resumeSession when the live session is gone", async () => {
    const setSessionTitle = vi
      .fn()
      .mockRejectedValueOnce(new Error("Session not found"))
      .mockResolvedValueOnce("OK");
    const resumeSession = vi.fn().mockResolvedValue("sess_3_resumed");
    const result = await renameSession("sess_3", "标题", {
      setSessionTitle,
      resumeSession,
    });
    expect(result).toBe("OK");
    expect(setSessionTitle).toHaveBeenCalledTimes(2);
    expect(setSessionTitle).toHaveBeenNthCalledWith(2, "sess_3_resumed", "标题");
    expect(resumeSession).toHaveBeenCalledWith("sess_3", undefined);
    const overrides = readSessionTitleOverrides();
    expect(overrides.sess_3).toBe("OK");
    expect(overrides.sess_3_resumed).toBe("OK");
  });

  it("给了档案时：连着的网关会话属于别的档案（同 id 的另一份）就不用它，按这个档案恢复", async () => {
    invalidateAttachedSessions();
    __resetSessionProfilesForTests();
    rememberSessionMapping("gw-other", "sess_9");
    rememberSessionProfile("gw-other", "restored-a");
    const setSessionTitle = vi
      .fn()
      .mockRejectedValueOnce(new Error("Session not found"))
      .mockResolvedValueOnce("OK");
    const resumeSession = vi.fn().mockResolvedValue("gw-new");

    await renameSession("sess_9", "标题", { setSessionTitle, resumeSession }, "default");

    expect(setSessionTitle).toHaveBeenNthCalledWith(1, "sess_9", "标题", "default");
    expect(resumeSession).toHaveBeenCalledWith("sess_9", "default");
    expect(setSessionTitle).toHaveBeenNthCalledWith(2, "gw-new", "标题", "default");
    invalidateAttachedSessions();
    __resetSessionProfilesForTests();
  });

  it("persists locally when resume also reports session-not-found", async () => {
    const setSessionTitle = vi.fn().mockRejectedValue(new Error("session not found"));
    const resumeSession = vi.fn().mockRejectedValue(new Error("Session not found"));
    const result = await renameSession("sess_dead", "存档名", {
      setSessionTitle,
      resumeSession,
    });
    expect(result).toBe("存档名");
    expect(readSessionTitleOverrides()).toEqual({ sess_dead: "存档名" });
  });

  it("propagates non-not-found errors from the gateway", async () => {
    const setSessionTitle = vi.fn().mockRejectedValue(new Error("network down"));
    const resumeSession = vi.fn();
    await expect(
      renameSession("sess_x", "x", { setSessionTitle, resumeSession }),
    ).rejects.toThrow(/network down/);
    expect(resumeSession).not.toHaveBeenCalled();
  });

  it("retries via resumeSession on Chinese and structured RPC session_not_found errors", async () => {
    const setSessionTitleZh = vi
      .fn()
      .mockRejectedValueOnce(new Error("找不到该会话"))
      .mockResolvedValueOnce("中文重试成功");
    const resumeZh = vi.fn().mockResolvedValue("sess_zh_resumed");
    expect(
      await renameSession("sess_zh", "中文标题", {
        setSessionTitle: setSessionTitleZh,
        resumeSession: resumeZh,
      }),
    ).toBe("中文重试成功");
    expect(resumeZh).toHaveBeenCalledWith("sess_zh", undefined);

    const setSessionTitleRpc = vi
      .fn()
      .mockRejectedValueOnce(
        new GatewayRpcError(4004, "not found", { reason: "session_not_found" }),
      )
      .mockResolvedValueOnce("结构化重试成功");
    const resumeRpc = vi.fn().mockResolvedValue("sess_rpc_resumed");
    expect(
      await renameSession("sess_rpc", "结构化标题", {
        setSessionTitle: setSessionTitleRpc,
        resumeSession: resumeRpc,
      }),
    ).toBe("结构化重试成功");
    expect(resumeRpc).toHaveBeenCalledWith("sess_rpc", undefined);
  });
});
