// Core's live gateway sends a decoded result, while session history stores its JSON text.
export function toolResultError(value: unknown): string | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result = value as Record<string, unknown>;
  if (typeof result.error === "string" && result.error.trim()) return result.error;
  if (result.success !== false && result.status !== "error" && result.status !== "failed") return undefined;
  for (const message of [result.message, result.note, result.detail]) {
    if (typeof message === "string" && message.trim()) return message;
  }
  return "工具执行失败";
}
