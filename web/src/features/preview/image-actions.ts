import { useCallback, useEffect, useRef, useState } from "react";
import { lookupArtifactGrant } from "@/hooks/use-artifact-grants";
import { getArtifactContent } from "@/hooks/use-artifacts";
import { emitFileExportError, saveExportFile } from "@/lib/file-export";
import {
  copyOriginalImageToClipboard,
  parseArtifactFileRoute,
  type CopyOriginalImageSource,
  type TrustedArtifactTarget,
} from "@/lib/rich-copy.image";
import { downloadExternalImageFile, fetchMediaDataUrl, readAttachmentDataUrl } from "@/lib/transport";
import { derivePreviewDownloadFilename, resolvePreviewImageSrc, type PreviewItem } from "./model";

export type ImageCopyState = "idle" | "copying" | "copied" | "error";

export function hasActiveTextSelection(): boolean {
  const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
  if (!sel) return false;
  // Do not use .trim(): full-width spaces (e.g. `　　`) are non-empty selections.
  if (typeof sel.isCollapsed === "boolean") {
    return !sel.isCollapsed || sel.toString().length > 0;
  }
  return sel.toString().length > 0;
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    (target as HTMLElement).isContentEditable
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(chunks.join(""));
}

async function blobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === "function") {
    const buffer = await blob.arrayBuffer();
    return bytesToBase64(new Uint8Array(buffer));
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) {
        resolve(bytesToBase64(new Uint8Array(result)));
        return;
      }
      if (typeof result === "string") {
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
        return;
      }
      reject(new Error("读取图片数据失败"));
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取图片数据失败"));
    reader.readAsArrayBuffer(blob);
  });
}

function parseBase64DataUrl(dataUrl: string): { base64: string; mimeType: string } | null {
  if (!dataUrl.startsWith("data:")) return null;
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const meta = dataUrl.slice(5, comma);
  const parts = meta.split(";").map((part) => part.trim().toLowerCase());
  const mimeType = parts[0] || "image/png";
  const payload = dataUrl.slice(comma + 1);
  if (parts.includes("base64")) {
    return { base64: payload.replace(/\s+/g, ""), mimeType };
  }
  try {
    const decoded = decodeURIComponent(payload);
    const bytes = new TextEncoder().encode(decoded);
    return { base64: bytesToBase64(bytes), mimeType };
  } catch {
    return null;
  }
}

export function buildCopySourceForPreviewItem(
  item: PreviewItem,
  resolvedSrc: string | undefined,
  imgElement: HTMLImageElement | null,
): CopyOriginalImageSource {
  const src = resolvedSrc ?? resolvePreviewImageSrc(item);
  if (item.source.kind === "media") {
    return {
      src,
      localPath: item.source.gatewayOnly ? undefined : item.source.localPath,
      blob: item.source.blob,
      profile: item.ownerProfile,
      imgElement,
    };
  }
  if (item.source.kind === "composer") {
    return {
      src,
      blob: item.source.file ?? null,
      profile: item.ownerProfile,
      imgElement,
    };
  }
  if (item.source.kind === "artifact") {
    const artifact: TrustedArtifactTarget | null =
      item.source.slug && item.source.version && item.source.path
        ? { slug: item.source.slug, version: item.source.version, path: item.source.path }
        : null;
    return {
      src,
      artifact,
      profile: item.ownerProfile,
      imgElement,
    };
  }
  return {
    src,
    profile: item.ownerProfile,
    imgElement,
  };
}

export function useOriginalImageCopy(input: {
  src?: string;
  profile?: string | null;
  buildSource?: (imgElement: HTMLImageElement | null) => CopyOriginalImageSource;
}) {
  const { src, profile, buildSource } = input;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const [state, setState] = useState<ImageCopyState>("idle");
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setState("idle");
    setErrorText(null);
  }, [profile, src]);

  const copy = useCallback(async () => {
    const source = buildSource
      ? buildSource(imgRef.current)
      : { src, profile, imgElement: imgRef.current };
    if (!source.src && !source.blob && !source.localPath && !source.artifact && !source.imgElement) {
      return;
    }
    const seq = (requestSeqRef.current += 1);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState("copying");
    setErrorText(null);

    const result = await copyOriginalImageToClipboard(source, {
      signal: controller.signal,
      shouldCommit: () => mountedRef.current && requestSeqRef.current === seq,
    });
    if (!mountedRef.current || requestSeqRef.current !== seq || result.aborted) return;

    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    if (result.ok) {
      setState("copied");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current && requestSeqRef.current === seq) setState("idle");
      }, 1800);
    } else {
      setState("error");
      setErrorText(result.error ?? "复制原图失败");
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current && requestSeqRef.current === seq) {
          setState("idle");
          setErrorText(null);
        }
      }, 2800);
    }
  }, [buildSource, profile, src]);

  const label =
    state === "copying"
      ? "复制中…"
      : state === "copied"
        ? "已复制原图"
        : state === "error"
          ? "复制失败"
          : "复制原图";

  return { imgRef, state, errorText, label, copy };
}

async function resolveExportPayload(
  item: PreviewItem,
  resolvedSrc: string | undefined,
  imgElement: HTMLImageElement | null,
): Promise<{ base64: string; mimeType: string } | null> {
  const src = resolvedSrc ?? resolvePreviewImageSrc(item) ?? "";
  if (src.startsWith("data:")) {
    return parseBase64DataUrl(src);
  }

  if (item.source.kind === "composer") {
    if (item.source.file) {
      return {
        base64: await blobToBase64(item.source.file),
        mimeType: item.source.file.type || item.mimeType || "image/png",
      };
    }
    if (item.source.path) {
      const dataUrl = await readAttachmentDataUrl(item.source.path);
      if (dataUrl) return parseBase64DataUrl(dataUrl);
    }
  }

  if (item.source.kind === "media" && item.source.localPath) {
    const dataUrl = await fetchMediaDataUrl(
      item.source.localPath,
      item.ownerProfile,
      item.source.gatewayOnly,
    );
    return parseBase64DataUrl(dataUrl);
  }

  if (item.source.kind === "artifact") {
    let route =
      item.source.slug && item.source.version && item.source.path
        ? { slug: item.source.slug, version: item.source.version, path: item.source.path }
        : null;
    let owner = item.ownerProfile;
    if (!route && src) {
      const sandboxInfo = /^http:\/\/127\.0\.0\.1:\d+\/p\//.test(src)
        ? lookupArtifactGrant(src)
        : null;
      if (sandboxInfo?.profile) owner = sandboxInfo.profile;
      route = parseArtifactFileRoute(src, { sandboxInfo });
    }
    if (route) {
      const content = await getArtifactContent(route.slug, route.version, route.path, owner);
      if (content.encoding === "base64" && content.content) {
        return {
          base64: content.content,
          mimeType: content.mime_type || item.mimeType || "image/png",
        };
      }
    }
  }

  if (/^https?:\/\//i.test(src)) {
    const file = await downloadExternalImageFile(src);
    return {
      base64: await blobToBase64(file),
      mimeType: file.type || item.mimeType || "image/png",
    };
  }

  if (imgElement && imgElement.complete && imgElement.naturalWidth > 0 && typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = imgElement.naturalWidth;
    canvas.height = imgElement.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(imgElement, 0, 0);
      return parseBase64DataUrl(canvas.toDataURL("image/png"));
    }
  }

  return null;
}

export async function savePreviewImage(
  item: PreviewItem,
  resolvedSrc: string | undefined,
  imgElement: HTMLImageElement | null,
): Promise<boolean> {
  if (item.onSaveAs) {
    await item.onSaveAs();
    return true;
  }
  try {
    const payload = await resolveExportPayload(item, resolvedSrc, imgElement);
    if (!payload) {
      emitFileExportError("当前图片暂不支持直接保存");
      return false;
    }
    const filename = derivePreviewDownloadFilename(item, payload.mimeType);
    const saved = await saveExportFile(filename, payload.base64, payload.mimeType);
    return Boolean(saved);
  } catch {
    emitFileExportError("保存图片失败，请稍后重试");
    return false;
  }
}
