/** 编码字节上限（20 MiB），在 base64 解码与画布分配前执行。 */
export const MAX_IMAGE_ENCODED_BYTES = 20 * 1024 * 1024;
/** 单边像素上限与总像素上限（16M 像素 ≈ 64 MiB RGBA），防范超大解码图 OOM。 */
export const MAX_IMAGE_DIMENSION = 8192;
export const MAX_IMAGE_PIXELS = 16_777_216;

const HEADER_INITIAL_READ_BYTES = 64 * 1024;

export interface ParsedImageDimensions {
  width: number;
  height: number;
  format: "png" | "jpeg" | "webp" | "gif" | "bmp";
}

export function assertPixelsWithinBudget(width: number, height: number): void {
  if (!(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new Error("无法获取合法原图尺寸");
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    throw new Error(`原图尺寸过大（${width}×${height}），超出安全解码上限`);
  }
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function parseJpegDimensions(bytes: Uint8Array): ParsedImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 1 < bytes.length) {
    // 跳过填充字节直到 0xFF 标记前缀
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) return null;

    const marker = bytes[offset]!;
    offset += 1;

    // EOI / SOS 之后不再有帧头
    if (marker === 0xd9 || marker === 0xda) return null;
    // 无长度字段的独立标记（TEM / RST0-RST7 / SOI）
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;

    if (offset + 2 > bytes.length) return null;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2) return null;

    if (isJpegSofMarker(marker)) {
      if (offset + 7 > bytes.length) return null;
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      return width > 0 && height > 0 ? { width, height, format: "jpeg" } : null;
    }

    offset += segmentLength;
  }

  return null;
}

function parseWebpDimensions(bytes: Uint8Array): ParsedImageDimensions | null {
  if (
    bytes.length < 25 ||
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) {
    return null;
  }
  const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);

  if (chunk === "VP8X") {
    if (bytes.length < 30) return null;
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
  }

  if (chunk === "VP8L") {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
    const bits =
      bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
  }

  if (chunk === "VP8 ") {
    if (
      bytes.length < 30 ||
      bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a
    ) {
      return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return width > 0 && height > 0 ? { width, height, format: "webp" } : null;
  }

  return null;
}

/**
 * 纯二进制头解析原图宽高（零解码分配）：
 * 覆盖 PNG IHDR、JPEG SOF0–SOF3/SOF5–SOF7/SOF9–SOF11/SOF13–SOF15、WebP (VP8/VP8L/VP8X)、GIF、BMP。
 */
export function parseImageDimensionsFromBytes(bytes: Uint8Array): ParsedImageDimensions | null {
  if (!bytes || bytes.length < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a &&
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52
  ) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height, format: "png" } : null;
  }

  // GIF87a / GIF89a
  if (
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height, format: "gif" } : null;
  }

  // BMP: 'BM'
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dibSize = view.getUint32(14, true);
    if (dibSize === 12) {
      const width = view.getUint16(18, true);
      const height = view.getUint16(20, true);
      return width > 0 && height > 0 ? { width, height, format: "bmp" } : null;
    }
    const width = view.getInt32(18, true);
    const height = Math.abs(view.getInt32(22, true));
    return width > 0 && height > 0 ? { width, height, format: "bmp" } : null;
  }

  // WebP (RIFF....WEBP)
  const webp = parseWebpDimensions(bytes);
  if (webp) return webp;

  // JPEG (SOI + SOF*)
  return parseJpegDimensions(bytes);
}

function readBlobSliceBytes(blob: Blob, maxBytes: number): Promise<Uint8Array | null> {
  const slice = blob.size > maxBytes ? blob.slice(0, maxBytes) : blob;
  if (typeof slice.arrayBuffer === "function") {
    return slice.arrayBuffer().then((buf) => new Uint8Array(buf)).catch(() => null);
  }
  if (typeof FileReader === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : null);
    reader.onerror = () => resolve(null);
    reader.readAsArrayBuffer(slice);
  });
}

/**
 * 在任何解码（createImageBitmap / Image）或 Web PNG 直通写入剪贴板前强制校验：
 * 1) 编码体积 ≤ 20 MiB；
 * 2) 文件头必须解析出合法像素宽高且满足单边 ≤ 8192、总像素 ≤ 16M；
 * 3) 无法解析出合法尺寸的损坏/伪造数据一律拒绝。
 */
export async function assertImageBlobHeaderWithinBudget(blob: Blob): Promise<ParsedImageDimensions> {
  if (blob.size <= 0) {
    throw new Error("原图数据为空，无法复制到剪贴板");
  }
  if (blob.size > MAX_IMAGE_ENCODED_BYTES) {
    throw new Error("原图体积超过 20MB 安全上限，无法复制到剪贴板");
  }

  const head = await readBlobSliceBytes(blob, HEADER_INITIAL_READ_BYTES);
  let dims = head ? parseImageDimensionsFromBytes(head) : null;

  // 大 EXIF / ICC JPEG 可能导致 SOF 位于 64 KiB 之后：按需读完整字节扫描 SOF。
  if (!dims && head && head.length >= 2 && head[0] === 0xff && head[1] === 0xd8 && blob.size > head.length) {
    const full = await readBlobSliceBytes(blob, MAX_IMAGE_ENCODED_BYTES);
    dims = full ? parseImageDimensionsFromBytes(full) : null;
  }

  if (!dims) {
    throw new Error("无法解析合法原图尺寸，拒绝复制到剪贴板");
  }
  assertPixelsWithinBudget(dims.width, dims.height);
  return dims;
}
