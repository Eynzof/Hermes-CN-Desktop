import { blobAvatar } from "@/lib/bots/blob-avatars";
import s from "./bots.module.css";

/** 内置团子头像：方框容器（底色跟着主题）里放一个团子。 */
export function BlobAvatar({ id, size = 28 }: { id: string; size?: number }) {
  const blob = blobAvatar(id);
  return (
    <span className={s.blobAvatar} style={{ width: size, height: size }} data-blob={blob.id} aria-hidden="true">
      <img src={blob.src} width={size} height={size} alt="" draggable={false} />
    </span>
  );
}
