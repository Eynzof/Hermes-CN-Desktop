import s from "./group-chat.module.css";

/** 头像颜色的序号（0～5），按身份名固定。智能体头像也用它，同一个档案在哪儿都是同一个颜色。 */
export function avatarToneOf(key: string): number {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 6;
}

/** 群成员头像：取名字首字，颜色按身份名固定；给了 `color`（智能体自己选的颜色）就用它。 */
export function MemberAvatar({
  name,
  seed,
  size = 28,
  color,
}: {
  name: string;
  seed?: string;
  size?: number;
  color?: string;
}) {
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span
      className={s.avatar}
      data-tone={avatarToneOf(seed ?? name)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46), ...(color ? { background: color } : {}) }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}
