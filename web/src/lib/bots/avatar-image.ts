/**
 * 上传头像前的处理：只收 PNG / JPEG / WebP（内核只认这三种），居中裁成正方形、缩到 256 像素，
 * 存成 PNG。头像每个看它的地方都要取一次，原图动辄几 MB，没必要。
 * 浏览器不支持就用原图，但原图要在内核的 2 MB 上限以内。
 * 浏览器解不开的图（文件头对、内容坏了）直接拒：内核只看文件头，传上去会到处显示裂图。
 */
export const AVATAR_SIZE = 256;
const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];
const MAX_INPUT_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 2_000_000;

export const AVATAR_ACCEPT = ACCEPTED.join(",");

export class AvatarImageError extends Error {}

const UNREADABLE = "读不出这张图片，换一张试试。";

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new AvatarImageError("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

/** 缩成头像。浏览器不支持返回 null（用原图）；图片解不开就抛 AvatarImageError。 */
async function shrink(file: Blob): Promise<string | null> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AvatarImageError(UNREADABLE);
  }
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (!side) throw new AvatarImageError(UNREADABLE);
    const size = Math.min(side, AVATAR_SIZE);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      size,
      size,
    );
    const url = canvas.toDataURL("image/png");
    return url.startsWith("data:image/png;base64,") ? url : null;
  } catch (error) {
    if (error instanceof AvatarImageError) throw error;
    return null;
  } finally {
    bitmap.close();
  }
}

/** 把选中的图片变成可以交给 `profiles.set_asset` 的 data URL；不合要求就抛 AvatarImageError。 */
export async function prepareAvatarImage(file: File): Promise<string> {
  if (!ACCEPTED.includes(file.type)) throw new AvatarImageError("请选择 PNG、JPG 或 WebP 图片。");
  if (file.size > MAX_INPUT_BYTES) throw new AvatarImageError("图片不能超过 10 MB。");
  const shrunk = await shrink(file);
  if (shrunk) return shrunk;
  if (file.size > MAX_UPLOAD_BYTES) throw new AvatarImageError("这张图片太大了，换一张 2 MB 以内的试试。");
  const url = await readAsDataUrl(file);
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw new AvatarImageError(UNREADABLE);
  return url;
}
