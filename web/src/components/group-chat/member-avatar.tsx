import type { AvatarMotionOptions } from "@/components/bots/agent-avatar";
import { BlobAvatar } from "@/components/bots/blob-avatar";
import { blobIdOf } from "@/lib/bots/blob-avatars";

/**
 * 档案 / 群成员头像：内置团子。`seed` 用档案名，和智能体头像按同一个名字分团子，
 * 同一个档案在哪儿都是同一个；给了 `blob`（智能体自己挑的）就用它。
 */
export function MemberAvatar({
  name,
  seed,
  size = 28,
  blob,
  state,
  tier,
  trackRef,
  enterDelayMs,
}: {
  name: string;
  seed?: string;
  size?: number;
  blob?: string;
} & AvatarMotionOptions) {
  return (
    <BlobAvatar
      id={blob ?? blobIdOf(seed ?? name)}
      size={size}
      state={state}
      tier={tier}
      trackRef={trackRef}
      enterDelayMs={enterDelayMs}
    />
  );
}
