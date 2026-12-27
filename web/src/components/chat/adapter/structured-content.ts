import type { SessionMessage } from "@hermes/protocol";
import { extractHermesImageDirectivePaths } from "@/lib/composer-prompt";
import { dedupeImageParts, extractImagePartsFromUnknown, imagePartFromSource } from "@/lib/message-images";
import type { HermesImagePart } from "./part-helpers";

const HERMES_UI_IMAGE_BLOCK_RE = /\[Hermes UI Image\]\nname=([^\n]*)\ndescription:\n([\s\S]*?)\n\[\/Hermes UI Image\]/g;
const IMAGE_FALLBACK_RE = /\[You can examine it with vision_analyze using image_url: ([^\]\n]+)\]/g;
const IMAGE_ATTACHED_AT_RE = /\[Image attached at:\s*([^\]\n]+)\]/g;

export function parseJsonContent(value: string | null | undefined): unknown | undefined {
  const text = value?.trim();
  if (!text || !/^[{[]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function imagePartsFromMessageImages(images: SessionMessage["images"]): HermesImagePart[] {
  if (!images?.length) return [];
  return dedupeImageParts(images.flatMap((image, index) => {
    const part = imagePartFromSource(image, `image-${index + 1}`);
    return part ? [part] : [];
  }));
}

export function imagePartsFromTransportText(text: string | null | undefined): HermesImagePart[] {
  if (!text) return [];
  const parts: HermesImagePart[] = [];
  const imageBlockLabels = [...text.matchAll(HERMES_UI_IMAGE_BLOCK_RE)]
    .map((match) => match[1]?.trim())
    .filter((label): label is string => Boolean(label));

  extractHermesImageDirectivePaths(text).forEach((path, index) => {
    const part = imagePartFromSource(path, imageBlockLabels[index]);
    if (part) parts.push(part);
  });

  for (const match of text.matchAll(IMAGE_FALLBACK_RE)) {
    const path = match[1]?.trim();
    if (!path) continue;
    const part = imagePartFromSource(path);
    if (part) parts.push(part);
  }

  for (const match of text.matchAll(IMAGE_ATTACHED_AT_RE)) {
    const path = match[1]?.trim();
    if (!path) continue;
    const part = imagePartFromSource(path);
    if (part) parts.push(part);
  }

  for (const match of text.matchAll(HERMES_UI_IMAGE_BLOCK_RE)) {
    const name = match[1]?.trim();
    const description = match[2]?.trim();
    if (/^\[User attached image: [^\]\n]+\]$/.test(description ?? "")) {
      continue;
    }
    const extracted = extractImagePartsFromUnknown(description);
    if (extracted.length) {
      parts.push(...extracted.map((part) => ({
        ...part,
        ...(name ? { name, alt: part.alt || name } : {}),
      })));
      continue;
    }
  }

  return dedupeImageParts(parts);
}

export function textAndImagesFromStructuredContent(content: string | null | undefined): {
  text?: string;
  images: HermesImagePart[];
} {
  const parsed = parseJsonContent(content);
  if (parsed === undefined) {
    return {
      text: content ?? undefined,
      images: imagePartsFromTransportText(content),
    };
  }

  const textParts: string[] = [];
  const imageParts: HermesImagePart[] = [];
  const visit = (value: unknown) => {
    if (typeof value === "string") {
      textParts.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") textParts.push(record.text);
    if (typeof record.content === "string" && record.type === "text") textParts.push(record.content);
    const direct = imagePartFromSource(record);
    if (direct && (
      record.type === "image" ||
      record.type === "image_url" ||
      record.type === "input_image" ||
      record.type === "output_image" ||
      record.is_image === true
    )) {
      imageParts.push(direct);
    } else {
      imageParts.push(...extractImagePartsFromUnknown(record));
    }
  };

  visit(parsed);
  const images = dedupeImageParts([
    ...imageParts,
    ...imagePartsFromTransportText(content),
  ]);
  if (!textParts.length && !images.length) return { text: content ?? undefined, images: [] };
  return {
    text: textParts.join("\n").trim() || undefined,
    images,
  };
}
