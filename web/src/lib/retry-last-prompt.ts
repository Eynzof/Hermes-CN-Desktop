import type { ChatImageItem, ChatMessage } from "@/components/chat/chat-types";
import type { ComposerAttachment, ComposerSubmitPayload } from "@/components/chat/composer-types";
import { buildComposerDisplayText, fileNameFromPath } from "@/lib/composer-prompt";

export interface RecordedPromptSubmission {
  text: string;
  displayText: string;
  attachments: ComposerAttachment[];
  workspacePath?: string;
  modelSelection?: ComposerSubmitPayload["modelSelection"];
  reasoningEffort?: ComposerSubmitPayload["reasoningEffort"];
  skillCommandNames?: string[];
  fromVoice?: boolean;
  /** Armed once on voice-origin submission; consumed when auto-TTS (`voice_only`) handles the reply. */
  voiceAutoTtsPending?: boolean;
}

const MAX_RECORDED_SESSIONS = 32;
const recordedPrompts = new Map<string, RecordedPromptSubmission>();

function cloneAttachmentForRetry(attachment: ComposerAttachment): ComposerAttachment {
  // Drop blob: preview URLs because GooseComposer revokes them after send settles.
  const safePreviewUrl =
    attachment.previewUrl && !attachment.previewUrl.startsWith("blob:")
      ? attachment.previewUrl
      : undefined;
  return {
    ...attachment,
    status: "ready",
    error: undefined,
    progress: undefined,
    previewUrl: safePreviewUrl,
  };
}

function normalizeSessionKeys(
  keys: readonly (string | null | undefined)[],
  profile?: string | null,
): string[] {
  const scope = profile?.trim() ?? "";
  const unique: string[] = [];
  for (const raw of keys) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const scoped = JSON.stringify([scope, trimmed]);
    if (!unique.includes(scoped)) unique.push(scoped);
  }
  return unique;
}

function pruneRecordedPrompts(): void {
  while (recordedPrompts.size > MAX_RECORDED_SESSIONS) {
    const oldestKey = recordedPrompts.keys().next().value;
    if (oldestKey === undefined) break;
    recordedPrompts.delete(oldestKey);
  }
}

export function recordLastSubmittedPrompt(
  sessionKeys: readonly (string | null | undefined)[],
  payload: ComposerSubmitPayload,
  profile?: string | null,
): void {
  const keys = normalizeSessionKeys(sessionKeys, profile);
  if (!keys.length) return;
  const record: RecordedPromptSubmission = {
    text: payload.text,
    displayText: buildComposerDisplayText(payload),
    attachments: payload.attachments.map(cloneAttachmentForRetry),
    ...(payload.workspacePath ? { workspacePath: payload.workspacePath } : {}),
    ...(payload.modelSelection ? { modelSelection: payload.modelSelection } : {}),
    ...(payload.reasoningEffort ? { reasoningEffort: payload.reasoningEffort } : {}),
    ...(payload.skillCommandNames ? { skillCommandNames: [...payload.skillCommandNames] } : {}),
    ...(payload.fromVoice ? { fromVoice: true, voiceAutoTtsPending: true } : {}),
  };
  for (const key of keys) {
    recordedPrompts.delete(key);
    recordedPrompts.set(key, record);
  }
  pruneRecordedPrompts();
}

export function updateRecordedPromptAttachment(
  sessionKeys: readonly (string | null | undefined)[],
  attachmentId: string,
  patch: Partial<ComposerAttachment>,
  profile?: string | null,
): void {
  const keys = normalizeSessionKeys(sessionKeys, profile);
  const visited = new Set<RecordedPromptSubmission>();
  for (const key of keys) {
    const record = recordedPrompts.get(key);
    if (!record || visited.has(record)) continue;
    visited.add(record);
    record.attachments = record.attachments.map((item) =>
      item.id === attachmentId
        ? cloneAttachmentForRetry({ ...item, ...patch })
        : item,
    );
  }
}

export function getRecordedPromptForSession(
  sessionKeys: readonly (string | null | undefined)[],
  profile?: string | null,
): RecordedPromptSubmission | undefined {
  for (const key of normalizeSessionKeys(sessionKeys, profile)) {
    const hit = recordedPrompts.get(key);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Check and consume the armed voice-origin auto-TTS flag for a session so
 * `voice.auto_tts_mode = "voice_only"` speaks replies to voice-dictated turns
 * and stays silent for typed turns or subsequent unsolicited messages.
 */
export function consumeSessionVoiceAutoTts(
  sessionKeys: readonly (string | null | undefined)[],
  profile?: string | null,
): boolean {
  const keys = normalizeSessionKeys(sessionKeys, profile);
  let armed = false;
  for (const key of keys) {
    const hit = recordedPrompts.get(key);
    if (hit?.voiceAutoTtsPending) {
      armed = true;
      hit.voiceAutoTtsPending = false;
    }
  }
  return armed;
}

export function __clearRecordedPromptsForTests(): void {
  recordedPrompts.clear();
}

function dataUrlToFile(dataUrl: string, fallbackName: string, fallbackMime?: string): File | null {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl.trim());
  if (!match || typeof atob !== "function" || typeof File === "undefined") return null;
  try {
    const mimeType = match[1] || fallbackMime || "image/png";
    const binary = atob(match[2]!);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], fallbackName, { type: mimeType });
  } catch {
    return null;
  }
}

function attachmentsFromChatImages(images: readonly ChatImageItem[] | undefined): ComposerAttachment[] {
  if (!images?.length) return [];
  const result: ComposerAttachment[] = [];
  images.forEach((image, index) => {
    const url = image.url?.trim();
    if (!url || url.startsWith("blob:") || /^https?:\/\//i.test(url)) return;
    const label = image.name?.trim() || image.alt?.trim() || image.title?.trim() || fileNameFromPath(url) || `image-${index + 1}.png`;
    if (url.startsWith("data:")) {
      const file = dataUrlToFile(url, label, image.mimeType);
      if (!file) return;
      result.push({
        id: `retry-img-${index}-${label}`,
        source: "browser",
        file,
        name: label,
        kind: "image",
        mimeType: file.type || image.mimeType,
        status: "ready",
      });
      return;
    }
    result.push({
      id: `retry-img-${index}-${url}`,
      source: "path",
      path: url,
      name: label,
      kind: "image",
      mimeType: image.mimeType,
      status: "ready",
    });
  });
  return result;
}

function stripAttachmentDisplaySuffix(text: string, attachmentNames: readonly string[]): string {
  const trimmed = text.trim();
  if (!trimmed || !attachmentNames.length) return trimmed;
  const suffix = `附件：${attachmentNames.join("、")}`;
  if (trimmed === suffix) return "";
  if (trimmed.endsWith(`\n\n${suffix}`)) {
    return trimmed.slice(0, trimmed.length - suffix.length - 2).trimEnd();
  }
  return trimmed;
}

export function buildRetryPromptPayload(
  lastUser: ChatMessage | undefined,
  recorded: RecordedPromptSubmission | undefined,
): ComposerSubmitPayload | null {
  const lastUserText = lastUser?.text?.trim() ?? "";
  const strippedLastUserText = lastUserText.replace(/(?:^|\n)附件：[^\n]*$/, "").trim();
  if (
    recorded &&
    (!lastUser ||
      lastUserText === recorded.displayText.trim() ||
      lastUserText === recorded.text.trim() ||
      strippedLastUserText === recorded.text.trim() ||
      (!lastUserText && recorded.attachments.length > 0))
  ) {
    return {
      text: recorded.text,
      attachments: recorded.attachments.map(cloneAttachmentForRetry),
      ...(recorded.workspacePath ? { workspacePath: recorded.workspacePath } : {}),
      ...(recorded.modelSelection ? { modelSelection: recorded.modelSelection } : {}),
      ...(recorded.reasoningEffort ? { reasoningEffort: recorded.reasoningEffort } : {}),
      ...(recorded.skillCommandNames ? { skillCommandNames: [...recorded.skillCommandNames] } : {}),
      ...(recorded.fromVoice ? { fromVoice: true } : {}),
    };
  }

  if (!lastUser) return null;
  const imageAttachments = attachmentsFromChatImages(lastUser.images);
  const fileAttachments: ComposerAttachment[] = (lastUser.attachments ?? [])
    .filter((item) => item.kind !== "image" && Boolean(item.path))
    .map((item, index) => ({
      id: `retry-att-${index}-${item.name}`,
      source: "path" as const,
      path: item.path!,
      name: item.name,
      kind: item.kind === "directory" ? "directory" : "file",
      ...(item.size !== undefined ? { size: item.size } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
      status: "ready" as const,
    }));
  const attachments = [...imageAttachments, ...fileAttachments];
  const text = stripAttachmentDisplaySuffix(
    lastUserText,
    attachments.map((item) => item.name),
  );
  if (!text && attachments.length === 0) return null;
  return { text, attachments };
}
