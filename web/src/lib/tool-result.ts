// Legacy tui_gateway emits a decoded result object, while Canonical Gateway
// (`gateway/session_tool_events.py::bounded_result`) and session history store
// a JSON string. Parse JSON strings safely before inspecting error fields.
export function parseToolResultRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function toolResultError(value: unknown): string | undefined {
  const result = parseToolResultRecord(value);
  if (!result) return undefined;
  if (typeof result.error === "string" && result.error.trim()) return result.error;
  if (result.success !== false && result.status !== "error" && result.status !== "failed") return undefined;
  for (const message of [result.message, result.note, result.detail]) {
    if (typeof message === "string" && message.trim()) return message;
  }
  return "工具执行失败";
}
