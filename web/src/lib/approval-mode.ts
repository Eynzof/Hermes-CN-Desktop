export type ApprovalMode = "default" | "smart" | "yolo";

const DEFAULT_VALUES = ["manual", "default", "ask"];
const YOLO_VALUES = ["yolo", "off"];

function normalizeOption(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * 读不到内核默认值时的兜底。上游 #62661（runtime 0.19.0 起）把 `approvals.mode` 的默认值改成了
 * smart：Desktop 0.9.x 内置的 0.21.0-cn.* 和 1.0 内置的 1.0.3-cn.* 都是 smart
 * （Core `hermes_cli/config_defaults.py`）。正常情况下以内核 `GET /api/config/defaults` 为准。
 */
export const FALLBACK_DEFAULT_APPROVAL_MODE: ApprovalMode = "smart";

export function normalizeApprovalMode(value: unknown): ApprovalMode {
  // YAML 1.1 把裸写的 `mode: off` 读成 false，内核按 off 处理（tools/approval.py）。
  if (value === false) return "yolo";
  const normalized = normalizeOption(value);
  if (normalized === "smart") return "smart";
  if (YOLO_VALUES.includes(normalized)) return "yolo";
  return "default";
}

export function approvalModeLabel(mode: ApprovalMode): string {
  switch (mode) {
    case "smart":
      return "Smart 智能审批";
    case "yolo":
      return "YOLO 全部放行";
    case "default":
    default:
      return "手动审批";
  }
}

/** 内核 DEFAULT_CONFIG（`GET /api/config/defaults`）里的 approvals.mode，也就是用户没设置时实际生效的模式。 */
export function kernelDefaultApprovalMode(defaults: unknown): ApprovalMode {
  const approvals = (defaults as { approvals?: { mode?: unknown } } | null | undefined)?.approvals;
  const raw = approvals?.mode;
  if (raw === undefined || raw === null || raw === "") return FALLBACK_DEFAULT_APPROVAL_MODE;
  return normalizeApprovalMode(raw);
}

/** 当前生效的模式：配置里没有这一项时就是内核默认值，不是手动审批。 */
export function effectiveApprovalMode(rawConfigMode: unknown, kernelDefault: ApprovalMode): ApprovalMode {
  if (rawConfigMode === undefined || rawConfigMode === null) return kernelDefault;
  return normalizeApprovalMode(rawConfigMode);
}

export function approvalModeConfigValue(
  mode: ApprovalMode,
  schemaOptions?: readonly string[],
): string {
  const options = schemaOptions?.map(normalizeOption).filter(Boolean) ?? [];
  const hasOptions = options.length > 0;
  const pick = (candidates: readonly string[], fallback: string) =>
    candidates.find((candidate) => options.includes(candidate)) ?? fallback;

  if (mode === "smart") return hasOptions ? pick(["smart"], "smart") : "smart";
  if (mode === "yolo") return hasOptions ? pick(YOLO_VALUES, "yolo") : "yolo";
  return hasOptions ? pick(DEFAULT_VALUES, "manual") : "manual";
}

export function isApprovalModeAvailable(
  mode: ApprovalMode,
  schemaOptions?: readonly string[],
  schemaFields?: Record<string, unknown>,
): boolean {
  const options = schemaOptions?.map(normalizeOption).filter(Boolean) ?? [];
  if (options.length === 0) {
    return mode !== "smart" || hasSmartApprovalCapability(schemaFields);
  }
  if (mode === "smart") return options.includes("smart") || hasSmartApprovalCapability(schemaFields);
  if (mode === "yolo") return YOLO_VALUES.some((value) => options.includes(value));
  return DEFAULT_VALUES.some((value) => options.includes(value));
}

export function hasSmartApprovalCapability(schemaFields?: Record<string, unknown>): boolean {
  if (!schemaFields) return false;
  return [
    "auxiliary.approval.provider",
    "auxiliary.approval.model",
    "auxiliary.approval.timeout",
  ].some((key) => Object.prototype.hasOwnProperty.call(schemaFields, key));
}
