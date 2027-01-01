import {
  ComposerAttachmentError,
  type ComposerAttachment,
  type ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import type { AttachmentUploadResult, FileAttachResult, ImageAttachResult, InputDetectDropResult } from "@hermes/protocol";
import {
  HEIC_DESKTOP_UNSUPPORTED_ERROR,
  isHeicBrowserFile,
  isHeicMime,
  isHeicPath,
  transcodeBrowserHeicFile,
} from "./heic-image";

const WORKSPACE_BLOCK_START = "[Hermes UI Workspace]";
const WORKSPACE_BLOCK_END = "[/Hermes UI Workspace]";
const WORKSPACE_BLOCK_RE = /\n?\[Hermes UI Workspace\]\nworkspace=[^\n]*\ninstruction=[\s\S]*?\n\[\/Hermes UI Workspace\]\n?/g;
const IMAGE_BLOCK_START = "[Hermes UI Image]";
const IMAGE_BLOCK_END = "[/Hermes UI Image]";
const IMAGE_BLOCK_RE = /\n?\[Hermes UI Image\]\nname=([^\n]*)\ndescription:\n[\s\S]*?\n\[\/Hermes UI Image\]\n?/g;
const IMAGE_ATTACHED_AT_RE = /\n?\[Image attached at: [^\]\n]+\]\n?(?:\[[^\]\n]*\])?\n?/g;
const IMAGE_FALLBACK_PREAMBLE_RE = /\n?\[The user attached an image(?: but analysis failed)?\.\]\n\[You can examine it with vision_analyze using image_url: [^\]\n]+\]\n?/g;
const IMAGE_FULL_PREAMBLE_RE = /\n?\[The user attached an image[\s\S]*?\]\n?\[(?:If you need a closer look,? use|You can examine it with) vision_analyze (?:with |using )?image_url: [^\]\n]+\]\n?/g;
const LEGACY_IMAGE_BLOCK_RE = /^\s*\[User attached image: ([^\]\n]+)\]\n[\s\S]*$/;
const ATTACHED_CONTEXT_MARKER_RE = /(?:^|\n)--- Attached Context ---\s*\n/;
const CONTEXT_WARNINGS_MARKER_RE = /(?:^|\n)--- Context Warnings ---[\s\S]*$/;
const CONTEXT_REF_RE = /@(file|folder|url|image|tool|terminal):(?:"[^"\n]+"|'[^'\n]+'|`[^`\n]+`|\S+)/g;
const FILE_DIRECTIVE_LINE_RE = /^@file:(?:`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/;
const IMAGE_DIRECTIVE_LINE_RE = /^@image:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)\s*$/gm;
const USER_ATTACHED_DIRECTORY_LINE_RE = /^\[User attached directory:\s*([^\n]+)\]\s*$/gm;
const SCREENSHOT_PLACEHOLDER_LINE_RE = /^\[screenshot\]\s*$/gm;
const DESKTOP_ATTACHMENT_DIR = ".hermes/desktop-attachments/";

const IMAGE_EXTENSIONS = new Set([
  ".apng",
  ".avif",
  ".bmp",
  ".gif",
  ".heic",
  ".heif",
  ".jpeg",
  ".jpg",
  ".png",
  ".tif",
  ".tiff",
  ".webp",
]);

export function isImagePath(path: string): boolean {
  const clean = path.split("?")[0]?.split("#")[0] ?? path;
  const index = clean.lastIndexOf(".");
  if (index === -1) return false;
  return IMAGE_EXTENSIONS.has(clean.slice(index).toLowerCase());
}

export function fileNameFromPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.split("/").pop() || path;
}

function attachmentSuffix(labels: string[]): string {
  return `附件：${labels.join("、")}`;
}

function sanitizeContextValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function stripLegacyImageContext(value: string, labels: string[]): string {
  const match = value.match(LEGACY_IMAGE_BLOCK_RE);
  if (!match) return value;

  const label = match[1]?.trim();
  if (label) labels.push(label);

  const body = value.replace(/^\s*\[User attached image: [^\]\n]+\]\n/, "");
  const lastSeparator = body.lastIndexOf("\n\n");
  return lastSeparator >= 0 ? body.slice(lastSeparator + 2) : "";
}

function contextRefPath(ref: string): string {
  const separator = ref.indexOf(":");
  let path = separator >= 0 ? ref.slice(separator + 1) : ref;
  const quote = path[0];
  if ((quote === "\"" || quote === "'" || quote === "`") && path.endsWith(quote)) {
    path = path.slice(1, -1);
  }
  return path.replace(/\\/g, "/");
}

export function extractHermesImageDirectivePaths(value: string | null | undefined): string[] {
  return [...(value ?? "").matchAll(IMAGE_DIRECTIVE_LINE_RE)]
    .map((match) => contextRefPath(`@image:${match[1] ?? ""}`))
    .filter(Boolean);
}

function stripHermesImageDirectives(value: string, labels: string[]): string {
  const paths = extractHermesImageDirectivePaths(value);
  if (paths.length === 0) return value;
  paths.forEach((path) => labels.push(fileNameFromPath(path)));
  return value
    .replace(IMAGE_DIRECTIVE_LINE_RE, "")
    .replace(SCREENSHOT_PLACEHOLDER_LINE_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inferImageMimeFromPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const clean = path.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".webp")) return "image/webp";
  return undefined;
}

function isAbsoluteProfileAttachment(path: string): boolean {
  if (!/^(?:\/|[A-Za-z]:\/|\/\/)/.test(path)) return false;
  const parts = path.split("/").filter(Boolean);
  return parts.length >= 2 && parts[parts.length - 2] === "attachments";
}

function desktopAttachmentLabel(ref: string): string | null {
  if (!ref.startsWith("@file:")) return null;
  const path = contextRefPath(ref);
  if (
    !path.startsWith(DESKTOP_ATTACHMENT_DIR) &&
    !path.startsWith(".hermes/attachments/") &&
    // Core returns a relative ref when the workspace contains the managed profile.
    !/(?:^|\/)(?:hermes-home|profiles\/[^/]+)\/attachments\/[^/]+$/.test(path) &&
    !path.includes(`/${DESKTOP_ATTACHMENT_DIR}`) &&
    !isAbsoluteProfileAttachment(path)
  ) {
    return null;
  }
  return fileNameFromPath(path);
}

function removeStandaloneRefLine(value: string, ref: string): string | null {
  const lines = value.split("\n");
  const next = lines.filter((line) => line.trim() !== ref);
  return next.length === lines.length ? null : next.join("\n");
}

function stripDesktopFileDirectiveLines(value: string, labels: string[]): string {
  return value
    .split("\n")
    .filter((line) => {
      const ref = line.trim();
      if (!FILE_DIRECTIVE_LINE_RE.test(ref)) return true;
      const label = desktopAttachmentLabel(ref);
      if (!label) return true;
      labels.push(label);
      return false;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripAttachedContext(value: string, labels: string[]): string {
  const marker = value.match(ATTACHED_CONTEXT_MARKER_RE);
  if (!marker || marker.index === undefined) {
    return value.replace(CONTEXT_WARNINGS_MARKER_RE, "");
  }

  const context = value.slice(marker.index + marker[0].length);
  let visible = value.slice(0, marker.index).replace(CONTEXT_WARNINGS_MARKER_RE, "");
  const refs = [...new Set(context.match(CONTEXT_REF_RE) ?? [])];

  for (const ref of refs) {
    const label = desktopAttachmentLabel(ref);
    if (!label) continue;
    const nextVisible = removeStandaloneRefLine(visible, ref);
    if (nextVisible === null) continue;
    labels.push(label);
    visible = nextVisible;
  }

  return visible.replace(/\n{3,}/g, "\n\n").trim();
}

function stripAttachedDirectoryMarkers(value: string, labels: string[]): string {
  let matched = false;
  const stripped = value.replace(USER_ATTACHED_DIRECTORY_LINE_RE, (_line, rawPath: string) => {
    matched = true;
    const trimmed = rawPath.trim();
    if (trimmed) labels.push(fileNameFromPath(trimmed));
    return "";
  });
  return matched ? stripped.replace(/\n{3,}/g, "\n\n").trim() : value;
}

export function stripHermesUiWorkspaceContext(text: string | null | undefined): string {
  let value = (text ?? "")
    .replace(IMAGE_ATTACHED_AT_RE, "")
    .replace(IMAGE_FALLBACK_PREAMBLE_RE, "")
    .replace(IMAGE_FULL_PREAMBLE_RE, "")
    .replace(WORKSPACE_BLOCK_RE, "");
  const contextAttachmentLabels: string[] = [];
  const imageBlockLabels: string[] = [];
  const nativeImageLabels: string[] = [];

  value = stripAttachedContext(value, contextAttachmentLabels);
  value = stripDesktopFileDirectiveLines(value, contextAttachmentLabels);
  value = stripAttachedDirectoryMarkers(value, contextAttachmentLabels);

  value = value.replace(IMAGE_BLOCK_RE, (_block, label: string) => {
    const name = label.trim();
    if (name) imageBlockLabels.push(name);
    return "\n";
  });
  value = stripHermesImageDirectives(value, nativeImageLabels);
  value = stripLegacyImageContext(value, imageBlockLabels).trim();

  const attachmentLabels = [
    ...contextAttachmentLabels,
    ...imageBlockLabels,
    ...(imageBlockLabels.length === 0 ? nativeImageLabels : []),
  ];
  const labels = [...new Set(attachmentLabels)];
  if (labels.length === 0) return value.trimEnd();

  const suffix = attachmentSuffix(labels);
  return value ? `${value}\n\n${suffix}` : suffix;
}

function buildWorkspaceContext(workspacePath?: string): string {
  const path = workspacePath?.trim();
  if (!path) return "";
  return [
    WORKSPACE_BLOCK_START,
    `workspace=${path}`,
    "instruction=The user selected this folder as the workspace. Use it as the root for relative file paths and new shell commands, unless the user or your own later cd moves elsewhere.",
    WORKSPACE_BLOCK_END,
  ].join("\n");
}

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "附件处理失败");
}

function attachmentDisplayName(attachment: ComposerAttachment): string {
  return attachment.uploadedName || attachment.name || fileNameFromPath(attachment.path ?? "");
}

function readFileAsDataUrl(file: File): Promise<string | undefined> {
  if (typeof FileReader === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      resolve(typeof reader.result === "string" ? reader.result : undefined);
    }, { once: true });
    reader.addEventListener("error", () => resolve(undefined), { once: true });
    reader.readAsDataURL(file);
  });
}

async function imageDisplayUrl(
  attachment: ComposerAttachment,
  path: string,
  overrideDataUrl?: string,
): Promise<string | undefined> {
  if (overrideDataUrl) return overrideDataUrl;
  if (attachment.file?.type.startsWith("image/") && !isHeicMime(attachment.file.type)) {
    const dataUrl = await readFileAsDataUrl(attachment.file);
    if (dataUrl) return dataUrl;
  }
  if (attachment.previewUrl && !attachment.previewUrl.startsWith("blob:")) return attachment.previewUrl;
  return path || undefined;
}

export function buildComposerDisplayText(payload: ComposerSubmitPayload): string {
  const text = payload.text.trim();
  const attachments = payload.attachments.map(attachmentDisplayName);
  if (attachments.length === 0) return text;
  const suffix = `附件：${attachments.join("、")}`;
  return text ? `${text}\n\n${suffix}` : suffix;
}

export async function prepareComposerPrompt(
  sessionId: string,
  payload: ComposerSubmitPayload,
  helpers: {
    uploadFile?(
      sessionId: string,
      file: File,
      onProgress?: (percent: number) => void,
    ): Promise<AttachmentUploadResult>;
    attachImage(sessionId: string, path: string): Promise<ImageAttachResult>;
    attachImageBytes?(
      sessionId: string,
      contentBase64: string,
      filename?: string,
    ): Promise<ImageAttachResult>;
    attachFile?(
      sessionId: string,
      path?: string,
      dataUrl?: string,
      name?: string,
    ): Promise<FileAttachResult>;
    // True when attached to a remote gateway: it can't read this machine's
    // paths, so image bytes must be uploaded (matches the official desktop's
    // `remote ? attach_bytes : attach{path}`).
    remote?: boolean;
    // True when connected to canonical `hermes-gateway-v1`, which only supports
    // `image.attach_bytes` (legacy path-based `image.attach` and `image.detach`
    // return 4001 on canonical gateways).
    canonicalGateway?: boolean;
    // Read a local image file's bytes for upload (path-only attachments such as
    // native file picks or drag-dropped files, including HEIC -> JPEG/PNG transcode).
    readImageBytes?(
      path: string,
    ): Promise<{ contentBase64: string; filename: string; mimeType?: string } | null>;
    readAttachmentDataUrl?(path: string): Promise<string | null>;
    detectDroppedPath(sessionId: string, path: string): Promise<InputDetectDropResult>;
    onAttachmentUpdate?(id: string, patch: Partial<ComposerAttachment>): void;
  },
  options: {
    transportText?: string;
    // On a manual resend validate this attempt's staged paths before reading the original files again.
    previousPaths?: ReadonlyMap<string, string>;
    beforeAttachment?(): void;
    stagedFiles?: ReadonlyMap<string, FileAttachResult>;
    onFileStaged?(id: string, result: FileAttachResult): void;
    detachImage?(sessionId: string, path: string): Promise<unknown>;
    // False once this session already received the block for this workspace.
    announceWorkspace?: boolean;
  } = {},
): Promise<{
  promptText: string;
  displayText: string;
  displayImages: Array<{
    url?: string;
    alt?: string;
    title?: string;
    name?: string;
    mimeType?: string;
  }>;
  attachments: Array<{
    path: string;
    mime: string;
  }>;
}> {
  const parts: string[] = [];
  const displayImages: Array<{
    url?: string;
    alt?: string;
    title?: string;
    name?: string;
    mimeType?: string;
  }> = [];
  const attachments: Array<{
    path: string;
    mime: string;
  }> = [];

  for (const attachment of payload.attachments) {
    try {
      options.beforeAttachment?.();
      let path = attachment.uploadedPath || attachment.path || "";
      let uploadedName = attachment.uploadedName;
      const previousPath = options.previousPaths?.get(attachment.id);

      const looksLikeImage =
        attachment.kind !== "directory" &&
        (attachment.kind === "image" ||
          (!!path && isImagePath(path)) ||
          (attachment.file?.type?.startsWith("image/") ?? false));

      // Images attach over the gateway. With a gateway-readable path we use
      // image.attach{path}; for an in-browser File (e.g. a pasted screenshot,
      // which has no real path) we send the bytes via image.attach_bytes. Both
      // return the same ImageAttachResult shape. This keeps images off the
      // fork-only REST /api/upload endpoint, which Core drops/restores across
      // upstream syncs — matching the official desktop's image-attach path.
      if (looksLikeImage) {
        let attached: ImageAttachResult | undefined;
        let transcodedMime: string | undefined;
        let transcodedDataUrl: string | undefined;
        const sourcePath = attachment.path || path;
        const needsHeicTranscode =
          isHeicPath(sourcePath) ||
          isHeicPath(attachment.name) ||
          isHeicMime(attachment.mimeType) ||
          isHeicMime(attachment.file?.type);

        if (previousPath && !isHeicPath(previousPath) && options.detachImage && !helpers.canonicalGateway) {
          await options.detachImage(sessionId, previousPath);
          try {
            options.beforeAttachment?.();
            attached = await helpers.attachImage(sessionId, previousPath);
            if (attached.attached === false) throw new Error(attached.text || "图片附件未能添加");
          } catch (error) {
            if (!/image not found/i.test(messageFromError(error))) throw error;
            attached = undefined;
          }
        }
        // Send bytes when there's no gateway-readable path (an in-browser File,
        // e.g. a pasted screenshot), when remote, when speaking canonical
        // `hermes-gateway-v1` (which only exposes `image.attach_bytes`, not
        // legacy `image.attach` / `image.detach`), OR when a HEIC/HEIF file must
        // be transcoded to JPEG/PNG before reaching Core.
        const useBytes =
          !path ||
          !!helpers.remote ||
          !!helpers.canonicalGateway ||
          (needsHeicTranscode && !!helpers.attachImageBytes && !!helpers.readImageBytes);
        if (!attached && useBytes) {
          if (!helpers.attachImageBytes) {
            throw new Error("当前环境不支持上传这个图片附件");
          }
          helpers.onAttachmentUpdate?.(attachment.id, {
            status: "uploading",
            progress: 0,
            error: undefined,
          });
          let contentBase64 = "";
          let filename =
            attachment.file?.name ||
            (sourcePath ? fileNameFromPath(sourcePath) : attachment.name || "image.png");
          if (attachment.file) {
            if (needsHeicTranscode || (await isHeicBrowserFile(attachment.file, attachment.mimeType))) {
              const converted = await transcodeBrowserHeicFile(attachment.file);
              contentBase64 = converted.contentBase64;
              filename = converted.filename;
              transcodedMime = converted.mimeType;
              transcodedDataUrl = converted.dataUrl;
            } else {
              const dataUrl = await readFileAsDataUrl(attachment.file);
              if (dataUrl && /^data:image\/hei[cf]/i.test(dataUrl)) {
                const converted = await transcodeBrowserHeicFile(attachment.file);
                contentBase64 = converted.contentBase64;
                filename = converted.filename;
                transcodedMime = converted.mimeType;
                transcodedDataUrl = converted.dataUrl;
              } else {
                contentBase64 = dataUrl ? dataUrl.slice(dataUrl.indexOf(",") + 1) : "";
              }
            }
          } else if (sourcePath && helpers.readImageBytes) {
            const payload = await helpers.readImageBytes(sourcePath);
            if (payload) {
              contentBase64 = payload.contentBase64;
              filename = payload.filename;
              if (payload.mimeType?.trim()) {
                transcodedMime = payload.mimeType.trim();
              }
            } else if (needsHeicTranscode) {
              throw new Error(HEIC_DESKTOP_UNSUPPORTED_ERROR);
            }
          }
          if (isHeicMime(transcodedMime)) {
            throw new Error(HEIC_DESKTOP_UNSUPPORTED_ERROR);
          }
          if (!contentBase64) {
            throw new Error("无法读取图片数据");
          }
          helpers.onAttachmentUpdate?.(attachment.id, { status: "processing", progress: 100 });
          options.beforeAttachment?.();
          attached = await helpers.attachImageBytes(sessionId, contentBase64, filename);
          if (attached.attached === false) {
            throw new Error(attached.text || "图片附件未能添加");
          }
          path = attached.path || path;
          uploadedName = attached.name || filename;
          const updatedMime =
            transcodedMime ||
            attached.mime?.trim() ||
            attached.mime_type?.trim() ||
            (!isHeicMime(attachment.mimeType) ? attachment.mimeType : undefined) ||
            inferImageMimeFromPath(attached.path || filename);
          helpers.onAttachmentUpdate?.(attachment.id, {
            source: "uploaded",
            uploadedPath: attached.path,
            uploadedName,
            path: attached.path,
            mimeType: updatedMime,
          });
        } else if (!attached) {
          if (needsHeicTranscode) {
            throw new Error(HEIC_DESKTOP_UNSUPPORTED_ERROR);
          }
          if (!path) {
            throw new Error("附件缺少可读取路径");
          }
          helpers.onAttachmentUpdate?.(attachment.id, { status: "processing" });
          attached = await helpers.attachImage(sessionId, path);
          if (attached.attached === false) {
            throw new Error(attached.text || "图片附件未能添加");
          }
        }

        if (attached.path) helpers.onAttachmentUpdate?.(attachment.id, { uploadedPath: attached.path });
        if (attached.text?.trim()) {
          // Core deliberately renames byte uploads to a collision-safe storage
          // filename. Keep the user-facing source name in the persisted UI
          // marker so a history reload can pair that label with the safe path.
          const label = attachment.name || uploadedName || attached.name || fileNameFromPath(path);
          parts.push([
            IMAGE_BLOCK_START,
            `name=${sanitizeContextValue(label)}`,
            "description:",
            attached.text.trim(),
            IMAGE_BLOCK_END,
          ].join("\n"));
        }
        const stagedImagePath = attached.path || path;
        const safeClientMime = isHeicMime(attachment.mimeType) ? undefined : attachment.mimeType?.trim();
        const resolvedMime =
          transcodedMime?.trim() ||
          safeClientMime ||
          attached.mime?.trim() ||
          attached.mime_type?.trim() ||
          inferImageMimeFromPath(stagedImagePath);
        if (stagedImagePath && resolvedMime) {
          attachments.push({
            path: stagedImagePath,
            mime: resolvedMime,
          });
        }
        const label = attachment.name || uploadedName || attached.name || fileNameFromPath(path);
        displayImages.push({
          url: await imageDisplayUrl(attachment, attached.path || path, transcodedDataUrl),
          alt: label,
          title: label,
          name: label,
          mimeType: resolvedMime || safeClientMime,
        });
        helpers.onAttachmentUpdate?.(attachment.id, { status: "done", progress: 100 });
        continue;
      }

      if (attachment.kind === "directory") {
        if (helpers.remote) {
          throw new Error("远程模式下暂不支持直接附加本地文件夹，请改选具体文件。");
        }
        if (!path) {
          throw new Error("附件缺少可读取路径");
        }
        if (/[\r\n]/.test(path)) {
          throw new Error("文件夹路径包含不支持的换行符，请重命名后重试。");
        }
        const safePath = sanitizeContextValue(path);
        if (!safePath) {
          throw new Error("附件缺少可读取路径");
        }
        helpers.onAttachmentUpdate?.(attachment.id, { status: "processing" });
        parts.push(`[User attached directory: ${safePath}]`);
        helpers.onAttachmentUpdate?.(attachment.id, { status: "done", progress: 100 });
        continue;
      }

      if (helpers.attachFile) {
        helpers.onAttachmentUpdate?.(attachment.id, {
          status: "uploading",
          progress: attachment.file ? 0 : undefined,
          error: undefined,
        });
        const name = attachment.name || uploadedName || fileNameFromPath(path);
        let attached: FileAttachResult | undefined;
        const saved = options.stagedFiles?.get(attachment.id);
        if (saved?.path && !helpers.canonicalGateway) {
          // Legacy gateways only: canonical `hermes-gateway-v1` does not expose
          // `input.detect_drop` (returns 4001), so re-stage directly via `file.attach`.
          try {
            const existing = await helpers.detectDroppedPath(sessionId, saved.path);
            if (existing.matched && !existing.is_image) attached = saved;
          } catch {
            // Fall through to re-attach via file.attach if detect_drop is unavailable.
          }
        }
        if (!attached) {
          const dataUrl = attachment.file
            ? await readFileAsDataUrl(attachment.file)
            : helpers.remote && path && helpers.readAttachmentDataUrl
              ? await helpers.readAttachmentDataUrl(path)
              : undefined;
          if ((!path || helpers.remote) && !dataUrl) {
            throw new Error("无法读取文件数据");
          }
          options.beforeAttachment?.();
          attached = await helpers.attachFile(sessionId, helpers.remote ? undefined : path || undefined, dataUrl || undefined, name);
        }
        if (attached.attached === false) {
          throw new Error(attached.ref_text || "文件附件未能添加");
        }
        options.onFileStaged?.(attachment.id, attached);
        const refText = attached.ref_text || (attached.ref_path ? `@file:${attached.ref_path}` : "");
        if (refText) {
          parts.push(refText);
        } else if (attached.path) {
          parts.push(`[User attached file: ${attached.path}]`);
        } else {
          parts.push(`[User attached file: ${path || name}]`);
        }
        helpers.onAttachmentUpdate?.(attachment.id, {
          source: "uploaded",
          uploadedPath: attached.path,
          uploadedName: attached.name || uploadedName || name,
          path: attached.path || path,
          mimeType: attachment.mimeType,
          status: "done",
          progress: 100,
        });
        continue;
      }

      // Legacy fallback for runtimes without the gateway file.attach method.
      if (!path && attachment.file) {
        if (!helpers.uploadFile) {
          throw new Error("当前环境不支持上传这个附件");
        }
        helpers.onAttachmentUpdate?.(attachment.id, {
          status: "uploading",
          progress: 0,
          error: undefined,
        });
        const uploaded = await helpers.uploadFile(sessionId, attachment.file, (progress) => {
          helpers.onAttachmentUpdate?.(attachment.id, {
            status: "uploading",
            progress,
          });
        });
        path = uploaded.path;
        uploadedName = uploaded.filename;
        helpers.onAttachmentUpdate?.(attachment.id, {
          source: "uploaded",
          uploadedPath: uploaded.path,
          uploadedName: uploaded.filename,
          path: uploaded.path,
          size: uploaded.size,
          mimeType: uploaded.mime_type ?? attachment.mimeType,
          status: "processing",
          progress: 100,
        });
      }

      if (!path) {
        throw new Error("附件缺少可读取路径");
      }

      helpers.onAttachmentUpdate?.(attachment.id, { status: "processing" });
      const dropped = await helpers.detectDroppedPath(sessionId, path);
      if (dropped.matched && typeof dropped.text === "string" && dropped.text.trim()) {
        parts.push(dropped.text.trim());
      } else {
        parts.push(`[User attached file: ${path}]`);
      }
      helpers.onAttachmentUpdate?.(attachment.id, {
        status: "done",
        progress: 100,
        ...(uploadedName ? { uploadedName } : {}),
      });
    } catch (error) {
      throw new ComposerAttachmentError(messageFromError(error), attachment.id);
    }
  }

  const text = (options.transportText ?? payload.text).trim();
  if (text) parts.push(text);

  const workspace = options.announceWorkspace === false ? "" : buildWorkspaceContext(payload.workspacePath);
  if (workspace) parts.unshift(workspace);

  const promptText = parts.join("\n\n").trim();
  return {
    promptText,
    displayText: buildComposerDisplayText(payload),
    displayImages,
    attachments,
  };
}
