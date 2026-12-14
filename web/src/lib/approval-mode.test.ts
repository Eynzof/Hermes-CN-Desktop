import { describe, expect, it } from "vitest";
import {
  approvalModeConfigValue,
  approvalModeLabel,
  effectiveApprovalMode,
  FALLBACK_DEFAULT_APPROVAL_MODE,
  hasSmartApprovalCapability,
  isApprovalModeAvailable,
  kernelDefaultApprovalMode,
  normalizeApprovalMode,
} from "./approval-mode";

describe("approval mode helpers", () => {
  it.each([
    ["manual", "default"],
    ["default", "default"],
    ["ask", "default"],
    ["smart", "smart"],
    ["yolo", "yolo"],
    ["off", "yolo"],
    ["deny", "default"],
    [false, "yolo"],
  ] as const)("normalizes %s to %s", (raw, expected) => {
    expect(normalizeApprovalMode(raw)).toBe(expected);
  });

  it("prefers values that exist in the backend schema", () => {
    const modern = ["default", "smart", "yolo"];
    expect(approvalModeConfigValue("default", modern)).toBe("default");
    expect(approvalModeConfigValue("smart", modern)).toBe("smart");
    expect(approvalModeConfigValue("yolo", modern)).toBe("yolo");

    const legacy = ["manual", "smart", "off"];
    expect(approvalModeConfigValue("default", legacy)).toBe("manual");
    expect(approvalModeConfigValue("smart", legacy)).toBe("smart");
    expect(approvalModeConfigValue("yolo", legacy)).toBe("off");

    const old = ["ask", "yolo", "deny"];
    expect(approvalModeConfigValue("default", old)).toBe("ask");
    expect(approvalModeConfigValue("smart", old)).toBe("smart");
    expect(approvalModeConfigValue("yolo", old)).toBe("yolo");
  });

  it("uses smart availability from the schema but keeps default and yolo compatible", () => {
    expect(isApprovalModeAvailable("smart", ["manual", "yolo"])).toBe(false);
    expect(isApprovalModeAvailable("smart", ["manual", "smart", "yolo"])).toBe(true);
    expect(isApprovalModeAvailable("default", ["ask", "deny"])).toBe(true);
    expect(isApprovalModeAvailable("yolo", ["manual", "off"])).toBe(true);
  });

  it("treats v0.16 runtimes with the auxiliary approval slot as smart-capable even when schema options are stale", () => {
    const staleRuntimeFields = {
      "approvals.mode": { options: ["ask", "yolo", "deny"] },
      "auxiliary.approval.provider": { type: "string" },
      "auxiliary.approval.model": { type: "string" },
    };
    expect(hasSmartApprovalCapability(staleRuntimeFields)).toBe(true);
    expect(isApprovalModeAvailable("smart", ["ask", "yolo", "deny"], staleRuntimeFields)).toBe(true);
  });

  it("手动审批不再自称默认", () => {
    expect(approvalModeLabel("default")).toBe("手动审批");
    expect(approvalModeLabel("smart")).toBe("Smart 智能审批");
  });
});

describe("内核默认审批模式", () => {
  it("以内核 /api/config/defaults 里的 approvals.mode 为准", () => {
    expect(kernelDefaultApprovalMode({ approvals: { mode: "smart", timeout: 300 } })).toBe("smart");
    expect(kernelDefaultApprovalMode({ approvals: { mode: "manual" } })).toBe("default");
    expect(kernelDefaultApprovalMode({ approvals: { mode: "off" } })).toBe("yolo");
  });

  it("读不到内核默认值时兜底为 smart（0.9.x 与 1.0 内置内核的默认值）", () => {
    expect(FALLBACK_DEFAULT_APPROVAL_MODE).toBe("smart");
    expect(kernelDefaultApprovalMode(undefined)).toBe("smart");
    expect(kernelDefaultApprovalMode({})).toBe("smart");
    expect(kernelDefaultApprovalMode({ approvals: {} })).toBe("smart");
  });

  it("配置里没有 approvals.mode 时当前模式就是内核默认值，不是手动审批", () => {
    expect(effectiveApprovalMode(undefined, "smart")).toBe("smart");
    expect(effectiveApprovalMode(null, "smart")).toBe("smart");
    expect(effectiveApprovalMode(undefined, "default")).toBe("default");
  });

  it("用户显式设置的值优先", () => {
    expect(effectiveApprovalMode("manual", "smart")).toBe("default");
    expect(effectiveApprovalMode("off", "smart")).toBe("yolo");
    expect(effectiveApprovalMode(false, "smart")).toBe("yolo");
    expect(effectiveApprovalMode("smart", "default")).toBe("smart");
  });
});
