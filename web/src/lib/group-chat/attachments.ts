import type { ComposerAttachment } from "@/components/chat/composer-types";
import { readFileDataUrl } from "@/lib/transport";
import { uploadGroupAttachment } from "./client";

/**
 * 群聊附件：先 `groups.attachment.upload` 存进群，发言时在 `attachments` 里引用。
 * 内核把图片交给成员当图片看，其余文件写成路径交给成员自己读。
 * 上限和内核一致（session_rules/hosted_attachments.py）。
 */
export const GROUP_ATTACHMENT_MAX_COUNT = 8;
export const GROUP_ATTACHMENT_MAX_BYTES = 15_000_000;
export const GROUP_MESSAGE_ATTACHMENT_MAX_BYTES = 25_000_000;

export type GroupAttachmentKind = "image" | "pdf" | "file";

/** 发言里引用一个附件要写的字段（内核只认这五项）。 */
export interface GroupAttachmentManifestEntry {
  attachment_id: string;
  kind: GroupAttachmentKind;
  name: string;
  size: number;
  mime: string;
}

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/bmp", "image/webp"]);

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

/** 按文件头认出内核会核对的几种类型；和内核的 `_sniff_known_mime` 一致。 */
export function sniffGroupMime(bytes: Uint8Array): string {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return "image/gif";
  if (startsWith(bytes, ascii("BM"))) return "image/bmp";
  if (bytes.length >= 12 && startsWith(bytes, ascii("RIFF")) && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") {
    return "image/webp";
  }
  if (startsWith(bytes, ascii("%PDF-"))) return "application/pdf";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return "application/zip";
  if (startsWith(bytes, [0x1f, 0x8b])) return "application/gzip";
  if (!bytes.includes(0)) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text/plain";
    } catch {
      // 不是 UTF-8 文本，当普通文件。
    }
  }
  return "application/octet-stream";
}

/**
 * 附件按什么类型存：内核只收认得出的图片和 PDF，其余都当普通文件。
 * 声明的类型要和内容对得上，否则内核会拒收；所以以文件头为准，图片、PDF 类型名不能挂在普通文件上。
 */
export function groupAttachmentType(bytes: Uint8Array, declaredMime?: string): { kind: GroupAttachmentKind; mime: string } {
  const sniffed = sniffGroupMime(bytes);
  if (IMAGE_MIMES.has(sniffed)) return { kind: "image", mime: sniffed };
  if (sniffed === "application/pdf") return { kind: "pdf", mime: sniffed };
  if (sniffed === "text/plain") return { kind: "file", mime: "text/plain" };
  const declared = (declaredMime ?? "").split(";")[0]!.trim().toLowerCase();
  const usable = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(declared) &&
    !declared.startsWith("image/") && !declared.startsWith("text/") && declared !== "application/pdf";
  return { kind: "file", mime: usable ? declared : sniffed };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function formatMB(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

/** 加附件前的检查：文件夹、空文件、单个太大、个数太多。返回不能加的原因。 */
export function groupAttachmentProblem(
  existing: readonly ComposerAttachment[],
  adding: readonly ComposerAttachment[],
): string {
  if (adding.some((item) => item.kind === "directory")) return "群聊里不能发文件夹，请选文件。";
  if (adding.some((item) => item.size === 0)) return "不能发空文件。";
  const big = adding.find((item) => (item.size ?? 0) > GROUP_ATTACHMENT_MAX_BYTES);
  if (big) return `${big.name} 超过 ${formatMB(GROUP_ATTACHMENT_MAX_BYTES)}，群聊发不了。`;
  if (existing.length + adding.length > GROUP_ATTACHMENT_MAX_COUNT) {
    return `一条消息最多带 ${GROUP_ATTACHMENT_MAX_COUNT} 个附件。`;
  }
  return "";
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime?: string } {
  const comma = dataUrl.indexOf(",");
  const head = comma >= 0 ? dataUrl.slice(0, comma) : "";
  const mime = /^data:([^;,]+)/.exec(head)?.[1];
  return { bytes: base64ToBytes(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl), mime };
}

async function fileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") return new Uint8Array(await file.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("读取失败"));
    reader.readAsArrayBuffer(file);
  });
}

/** 读出附件内容：网页里选的文件直接读，桌面端选的路径经桌面端读。 */
export async function readGroupAttachment(attachment: ComposerAttachment): Promise<{ bytes: Uint8Array; mime?: string }> {
  if (attachment.file) {
    return { bytes: await fileBytes(attachment.file), mime: attachment.file.type || undefined };
  }
  if (attachment.path) {
    const dataUrl = await readFileDataUrl(attachment.path);
    if (dataUrl) return decodeDataUrl(dataUrl);
  }
  throw new Error(`读不到 ${attachment.name}，请重新添加。`);
}

/** `upload_id` 只能是字母、数字和 `._:-`；同一个附件重试时不变，内核就不会存两份。 */
export function groupUploadId(attachment: Pick<ComposerAttachment, "id">): string {
  return attachment.id.replace(/[^A-Za-z0-9._:-]/g, "-").slice(0, 128) || "upload";
}

/**
 * 依次存好附件，返回发言要引用的清单。`uploaded` 记着已经存好的（重试时跳过）；
 * `onUpdate` 用来在输入框里显示每个附件的进度和错误。
 */
export async function uploadGroupAttachments(
  roomId: string,
  attachments: readonly ComposerAttachment[],
  uploaded: Map<string, GroupAttachmentManifestEntry>,
  onUpdate: (id: string, patch: Partial<ComposerAttachment>) => void = () => undefined,
): Promise<GroupAttachmentManifestEntry[]> {
  const manifest: GroupAttachmentManifestEntry[] = [];
  let total = 0;
  for (const attachment of attachments) {
    const done = uploaded.get(attachment.id);
    if (done) {
      manifest.push(done);
      total += done.size;
      continue;
    }
    onUpdate(attachment.id, { status: "uploading", progress: 0, error: undefined });
    try {
      const { bytes, mime } = await readGroupAttachment(attachment);
      if (!bytes.length) throw new Error("不能发空文件。");
      if (bytes.length > GROUP_ATTACHMENT_MAX_BYTES) {
        throw new Error(`超过 ${formatMB(GROUP_ATTACHMENT_MAX_BYTES)}，群聊发不了。`);
      }
      if (total + bytes.length > GROUP_MESSAGE_ATTACHMENT_MAX_BYTES) {
        throw new Error(`一条消息的附件加起来不能超过 ${formatMB(GROUP_MESSAGE_ATTACHMENT_MAX_BYTES)}。`);
      }
      const type = groupAttachmentType(bytes, mime ?? attachment.mimeType);
      const saved = await uploadGroupAttachment({
        roomId,
        uploadId: groupUploadId(attachment),
        kind: type.kind,
        name: attachment.name,
        mime: type.mime,
        dataBase64: bytesToBase64(bytes),
      });
      const entry: GroupAttachmentManifestEntry = {
        attachment_id: saved.attachment_id,
        kind: saved.kind as GroupAttachmentKind,
        name: saved.name,
        size: saved.size,
        mime: saved.mime,
      };
      uploaded.set(attachment.id, entry);
      manifest.push(entry);
      total += entry.size;
      onUpdate(attachment.id, { status: "done", progress: 100, size: entry.size });
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "上传失败";
      onUpdate(attachment.id, { status: "error", error: message });
      throw new Error(`${attachment.name}：${message}`);
    }
  }
  return manifest;
}

/** 消息里引用的附件（从日志读出来的）。 */
export interface GroupMessageAttachment {
  attachmentId: string;
  kind: GroupAttachmentKind;
  name: string;
  size: number;
  mime: string;
}

export function messageAttachments(value: unknown): GroupMessageAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    if (typeof raw.attachment_id !== "string" || typeof raw.name !== "string") return [];
    const kind = raw.kind === "image" || raw.kind === "pdf" ? raw.kind : "file";
    return [{
      attachmentId: raw.attachment_id,
      kind,
      name: raw.name,
      size: typeof raw.size === "number" ? raw.size : 0,
      mime: typeof raw.mime === "string" ? raw.mime : "",
    }];
  });
}
