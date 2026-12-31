import type { ChatMessage } from "../chat-types";

function trimOuterBlankLines(value: string): string {
  return value.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
}
function hasVisibleCopyText(value: string): boolean { return !/^[ \t\n\r\f]*$/.test(value); }

export function getCopyableText(message: ChatMessage): string | undefined {
  if (message.blocks?.length) {
    const parts = message.blocks
      .filter((block): block is Extract<typeof block, { type: "text" }> => block.type === "text")
      .map((block) => trimOuterBlankLines(block.text))
      .filter(hasVisibleCopyText);
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }
  if (!message.text) return undefined;
  const cleaned = trimOuterBlankLines(message.text);
  return hasVisibleCopyText(cleaned) ? cleaned : undefined;
}

export function getReadableText(message: ChatMessage): string | undefined {
  if (message.blocks?.length) {
    const text = message.blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n\n").trim();
    return text || undefined;
  }
  return message.text?.trim() || undefined;
}
