import type { ConfigSetResult, ModelSelectionWarning } from "@hermes/protocol";

export interface ModelConfirmDialogCopy {
  title: string;
  body: string;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim().replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatMoneyPerMillion(raw: string | null): string {
  if (!raw) return "未知";
  const cleaned = raw.replace(/^\$/, "").replace(/\/M$/i, "").trim();
  const num = Number(cleaned);
  if (Number.isFinite(num)) return `$${num.toFixed(2)} / 百万 Token`;
  return raw;
}

function formatCostWarning(params: {
  model: string;
  inputCost?: string | null;
  outputCost?: string | null;
  inputThreshold?: string | null;
  outputThreshold?: string | null;
  source?: string | null;
  suggestedModel?: string | null;
}): string {
  const inThreshold = params.inputThreshold ? `$${params.inputThreshold}` : "$20";
  const outThreshold = params.outputThreshold ? `$${params.outputThreshold}` : "$100";
  const lines = [
    `模型 ${params.model} 的已知价格高于默认安全阈值（输入超过 ${inThreshold} / 百万 Token 或输出超过 ${outThreshold} / 百万 Token）。`,
    `• 输入价格：${formatMoneyPerMillion(params.inputCost ?? null)}`,
    `• 输出价格：${formatMoneyPerMillion(params.outputCost ?? null)}`,
  ];
  if (params.source && params.source.toLowerCase() !== "unknown") {
    lines.push(`• 价格来源：${params.source}`);
  }
  if (params.suggestedModel) {
    lines.push(`• 确认提示：你是否想选择的是 ${params.suggestedModel}？`);
  }
  lines.push("请确认你确实需要使用该模型后再继续。");
  return lines.join("\n");
}

function formatDataPolicyWarning(docsUrl?: string | null): string {
  const lines = [
    "该模型档位允许服务商将你的提示词和回复用于训练后续模型（Meta Contributor 档位）。",
    "• 请勿在此档位输入机密、专有、个人隐私或其他敏感数据。",
    "• 如需不用于训练的同款模型，请改选不带 -contributor 后缀的标准版本。",
  ];
  if (docsUrl) {
    lines.push(`• 费用与策略说明：${docsUrl}`);
  }
  lines.push("仅在可接受对话内容用于模型训练时再确认使用。");
  return lines.join("\n");
}

function formatContextCacheWarning(params: {
  model: string;
  contextTokens?: number | null;
  threshold?: number | null;
}): string {
  const tokenText =
    params.contextTokens !== null && params.contextTokens !== undefined
      ? `约 ${params.contextTokens.toLocaleString("en-US")} Token`
      : "大量";
  const lines = [
    `当前对话已累积${tokenText}上下文。`,
    `切换到 ${params.model} 后，下一次回复需要脱离原有提示词缓存重新读取全部上下文，可能产生一次较高的完整输入费用。`,
  ];
  if (params.threshold !== null && params.threshold !== undefined && params.threshold > 0) {
    lines.push(`当前提醒阈值：${params.threshold.toLocaleString("en-US")} Token（可在 model.switch_context_confirm_tokens 调整，设为 0 关闭）。`);
  }
  lines.push("确认要现在切换模型吗？");
  return lines.join("\n");
}

function parseLegacyEnglishBanner(block: string, fallbackModel: string): { kind: string; text: string } | null {
  const trimmed = block.trim();
  if (trimmed.includes("!!! EXPENSIVE MODEL WARNING !!!")) {
    const modelMatch = trimmed.match(/^([^\n]+?)\s+has known pricing above/m);
    const inputMatch = trimmed.match(/Input tokens:\s*([^\n]+)/i);
    const outputMatch = trimmed.match(/Output tokens:\s*([^\n]+)/i);
    const sourceMatch = trimmed.match(/Pricing source:\s*([^\n.]+)/i);
    const suggestMatch = trimmed.match(/did you mean to select\s+([^\s?]+)/i);
    const inputVal = inputMatch?.[1]?.trim();
    const outputVal = outputMatch?.[1]?.trim();
    return {
      kind: "cost",
      text: formatCostWarning({
        model: modelMatch?.[1]?.trim() || fallbackModel,
        inputCost: inputVal && inputVal.toLowerCase() !== "unknown" ? inputVal : null,
        outputCost: outputVal && outputVal.toLowerCase() !== "unknown" ? outputVal : null,
        source: sourceMatch?.[1]?.trim() ?? null,
        suggestedModel: suggestMatch?.[1]?.trim() ?? null,
      }),
    };
  }
  if (trimmed.includes("!!! CONTRIBUTOR TIER")) {
    const urlMatch = trimmed.match(/https?:\/\/\S+/);
    return {
      kind: "data_policy",
      text: formatDataPolicyWarning(urlMatch?.[0] ?? null),
    };
  }
  if (trimmed.includes("!!! LARGE CONTEXT MODEL SWITCH !!!")) {
    const tokensMatch = trimmed.match(/holds ~([\d,]+)\s+tokens/i);
    const modelMatch = trimmed.match(/Switching to\s+([^\s]+)\s+makes/i);
    const thresholdMatch = trimmed.match(/currently\s+([\d,]+)/i);
    return {
      kind: "context_cache",
      text: formatContextCacheWarning({
        model: modelMatch?.[1]?.trim() || fallbackModel,
        contextTokens: asNumber(tokensMatch?.[1]),
        threshold: asNumber(thresholdMatch?.[1]),
      }),
    };
  }
  return null;
}

function renderStructuredWarning(warning: ModelSelectionWarning, fallbackModel: string): string {
  const details = warning.details && typeof warning.details === "object" ? warning.details : {};
  const model = asString(warning.model) ?? fallbackModel;

  if (warning.kind === "cost") {
    const inputCost = asString(details.input_cost_per_million);
    const outputCost = asString(details.output_cost_per_million);
    if (inputCost || outputCost || Object.keys(details).length > 0) {
      return formatCostWarning({
        model,
        inputCost,
        outputCost,
        inputThreshold: asString(details.input_threshold),
        outputThreshold: asString(details.output_threshold),
        source: asString(details.source),
        suggestedModel: asString(details.suggested_model),
      });
    }
    const legacy = warning.message ? parseLegacyEnglishBanner(warning.message, model) : null;
    if (legacy) return legacy.text;
    return formatCostWarning({ model });
  }

  if (warning.kind === "data_policy") {
    return formatDataPolicyWarning(
      asString(details.docs_url) ??
        warning.message?.match(/https?:\/\/\S+/)?.[0] ??
        null,
    );
  }

  if (warning.kind === "context_cache") {
    const contextTokens = asNumber(details.context_tokens);
    const threshold = asNumber(details.threshold);
    if (contextTokens !== null || threshold !== null) {
      return formatContextCacheWarning({ model, contextTokens, threshold });
    }
    const legacy = warning.message ? parseLegacyEnglishBanner(warning.message, model) : null;
    if (legacy) return legacy.text;
    return formatContextCacheWarning({ model });
  }

  if (warning.message) {
    const parsed = parseLegacyEnglishBanner(warning.message, model);
    if (parsed) return parsed.text;
    return warning.message;
  }
  return `模型 ${model} 需要二次确认后才能切换。`;
}

function titleForKinds(kinds: string[]): string {
  const unique = Array.from(new Set(kinds));
  if (unique.length === 1) {
    if (unique[0] === "cost") return "确认使用高价模型";
    if (unique[0] === "data_policy") return "确认使用数据训练档位";
    if (unique[0] === "context_cache") return "确认切换模型";
  }
  return "确认使用所选模型";
}

/**
 * Formats Core's guarded model-switch confirmation payload into plain Chinese.
 * Prefers structured `confirm_warnings` / `warnings` from Core P-231+, falls back
 * to parsing upstream English guard banners for cn.18/older Cores, and leaves
 * custom or already-localized text untouched.
 */
export function formatModelConfirmDialog(
  result: Pick<
    ConfigSetResult,
    "confirm_required" | "confirm_message" | "warning" | "warnings" | "confirm_warnings"
  >,
  fallbackModel: string,
): ModelConfirmDialogCopy {
  const structured =
    (Array.isArray(result.confirm_warnings) && result.confirm_warnings.length > 0
      ? result.confirm_warnings
      : Array.isArray(result.warnings) && result.warnings.length > 0
        ? result.warnings
        : null);

  if (structured) {
    const kinds = structured.map((item) => item.kind);
    const bodies = structured.map((item) => renderStructuredWarning(item, fallbackModel));
    return {
      title: titleForKinds(kinds),
      body: bodies.join("\n\n"),
    };
  }

  const rawText = (result.confirm_message || result.warning || "").trim();
  if (!rawText) {
    return { title: "确认使用所选模型", body: fallbackModel };
  }

  if (rawText.includes("!!! ")) {
    const blocks = rawText.split(/(?=^!!!\s)/m).map((part) => part.trim()).filter(Boolean);
    const parsedBlocks = blocks.map((part) => parseLegacyEnglishBanner(part, fallbackModel));
    if (parsedBlocks.every((item): item is { kind: string; text: string } => item !== null)) {
      return {
        title: titleForKinds(parsedBlocks.map((item) => item.kind)),
        body: parsedBlocks.map((item) => item.text).join("\n\n"),
      };
    }
  }

  return {
    title: "确认使用所选模型",
    body: rawText,
  };
}
