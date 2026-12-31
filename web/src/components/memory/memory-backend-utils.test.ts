import { describe, expect, it } from "vitest";
import type { MemoryProviderRuntimeStatusResponse } from "@hermes/protocol";
import {
  compactHealthDetail,
  formatMemoryDetailValue,
  getMemoryBackendMeta,
  humanizeKey,
  humanizeMemoryDetailKey,
  isMemoryFieldVisible,
  memoryBackendState,
} from "./memory-backend-utils";

function status(overrides: Partial<MemoryProviderRuntimeStatusResponse> = {}): MemoryProviderRuntimeStatusResponse {
  return {
    provider: "openviking",
    active: false,
    configured: true,
    reachable: true,
    healthy: true,
    endpoint: "http://127.0.0.1:1933",
    console_url: "http://127.0.0.1:1933/studio",
    version: "0.3.26",
    checked_at: "2026-07-28T12:00:00Z",
    error: "",
    details: {
      kind: "openviking",
      auth_mode: "dev",
      ready_checks: {},
      system: {},
      components: {},
      summary: {},
      memory_stats: {},
      model_usage: [],
      queue_usage: [],
      tasks: [],
    },
    ...overrides,
  };
}

describe("memory backend UI state", () => {
  it("exposes 个人记忆星图（Wander Memory） label for wander_memory_core", () => {
    expect(getMemoryBackendMeta("wander_memory_core").label).toBe(
      "个人记忆星图（Wander Memory）",
    );
  });

  it("maps all runtime combinations to the locked product labels", () => {
    expect(memoryBackendState(undefined).label).toBe("未配置");
    expect(memoryBackendState(status({ reachable: false, healthy: false })).label).toBe("已保存但离线");
    expect(memoryBackendState(status()).label).toBe("在线可用");
    expect(memoryBackendState(status({ active: true })).label).toBe("当前启用");
    expect(memoryBackendState(status({ healthy: false })).label).toBe("运行异常");
  });

  it("shows mode-specific config fields only for the selected mode", () => {
    expect(isMemoryFieldVisible({
      key: "dashboard_url",
      label: "Dashboard URL",
      kind: "text",
      description: "",
      placeholder: "",
      required: false,
      value: "http://localhost:9999/dashboard",
      is_set: false,
      options: [],
      url: "",
      when: { mode: "local_external" },
    }, { mode: "local_external" })).toBe(true);

    expect(isMemoryFieldVisible({
      key: "dashboard_url",
      label: "Dashboard URL",
      kind: "text",
      description: "",
      placeholder: "",
      required: false,
      value: "http://localhost:9999/dashboard",
      is_set: false,
      options: [],
      url: "",
      when: { mode: "local_external" },
    }, { mode: "cloud" })).toBe(false);
  });

  it("keeps component health rows compact when observers return text tables", () => {
    expect(compactHealthDetail("healthy", true)).toBe("healthy");
    expect(compactHealthDetail("+----------------+\n| Queue | Pending |", true)).toBe("正常");
    expect(compactHealthDetail("failed", false)).toBe("failed");
  });

  it("maps active uninitialized or host_restarted_unbound local SQLite state to info and localizes details", () => {
    const uninit = status({
      provider: "wander_memory_core",
      active: true,
      configured: false,
      reachable: false,
      healthy: false,
      endpoint: "",
      details: {
        kind: "custom",
        mode: "local_sqlite",
        initialized: false,
        primary: false,
        degraded_reason: "uninitialized",
      },
    });
    expect(memoryBackendState(uninit)).toEqual({
      label: "已启用 · 待会话挂载",
      tone: "info",
    });

    const rebound = status({
      provider: "wander_memory_core",
      active: true,
      configured: true,
      reachable: true,
      healthy: false,
      details: {
        kind: "custom",
        mode: "local_sqlite",
        degraded_reason: "host_restarted_unbound",
      },
    });
    expect(memoryBackendState(rebound)).toEqual({
      label: "已启用 · 待会话挂载",
      tone: "info",
    });

    const realErr = status({
      provider: "wander_memory_core",
      active: true,
      configured: true,
      reachable: true,
      healthy: false,
      details: {
        kind: "custom",
        mode: "local_sqlite",
        degraded_reason: "sqlite_corrupt",
      },
    });
    expect(memoryBackendState(realErr)).toEqual({ label: "运行异常", tone: "error" });

    const inactiveReady = status({
      provider: "wander_memory_core",
      active: false,
      configured: true,
      reachable: true,
      healthy: false,
      error: "",
      details: {
        kind: "custom",
        mode: "local_sqlite",
        degraded_reason: "uninitialized",
        ready_for_session: true,
      },
    });
    expect(memoryBackendState(inactiveReady)).toEqual({ label: "在线可用", tone: "ok" });

    const activeUnreachable = status({
      provider: "wander_memory_core",
      active: true,
      configured: true,
      reachable: false,
      healthy: false,
      details: {
        kind: "custom",
        mode: "local_sqlite",
        degraded_reason: "uninitialized",
        ready_for_session: false,
      },
    });
    expect(memoryBackendState(activeUnreachable)).toEqual({ label: "已保存但离线", tone: "warn" });

    expect(humanizeMemoryDetailKey("mode", uninit)).toBe("存储模式");
    expect(humanizeKey("initialized")).toBe("会话已挂载");
    expect(humanizeKey("primary")).toBe("主会话写权限");
    expect(humanizeKey("ready_for_session")).toBe("会话就绪");
    expect(humanizeKey("degraded_reason")).toBe("运行状态说明");
    expect(humanizeKey("autonomy_mode")).toBe("自动维护策略");
    expect(humanizeKey("maintenance_enabled")).toBe("启用自动整理");
    expect(humanizeKey("read_only")).toBe("只读模式");
    expect(formatMemoryDetailValue("mode", "local_sqlite", uninit)).toBe("本地 SQLite");
    expect(formatMemoryDetailValue("degraded_reason", "uninitialized", uninit)).toBe("等待主会话初始化");
    expect(formatMemoryDetailValue("degraded_reason", "host_restarted_unbound", uninit)).toBe(
      "宿主重启后只读降级（下次会话自动恢复）",
    );
    expect(formatMemoryDetailValue("initialized", false, uninit)).toBe("否");
    expect(formatMemoryDetailValue("primary", true, uninit)).toBe("是");
    expect(formatMemoryDetailValue("ready_for_session", false, activeUnreachable)).toBe("否");
    expect(formatMemoryDetailValue("ready_for_session", true, inactiveReady)).toBe("是");
  });
});
