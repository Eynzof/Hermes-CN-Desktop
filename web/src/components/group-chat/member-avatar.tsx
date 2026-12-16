import s from "./group-chat.module.css";

function toneOf(key: string): number {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 6;
}

/** 群成员头像：取名字首字，颜色按身份名固定。 */
export function MemberAvatar({ name, seed, size = 28 }: { name: string; seed?: string; size?: number }) {
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span
      className={s.avatar}
      data-tone={toneOf(seed ?? name)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}
