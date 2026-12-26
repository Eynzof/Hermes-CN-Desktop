import hermesBrandMark from "@/assets/hermes-brand-mark.svg";

interface HermesLogoMarkProps {
  size?: number;
  className?: string;
  title?: string;
  /** 白底金字塔矢量标志在所有主题下保持一致，保留 tone 仅兼容既有调用。 */
  tone?: "light" | "dark";
}

/** Hermes Agent 中文社区桌面版统一使用的白底透视金字塔品牌标。 */
export function HermesLogoMark({ size = 24, className, title }: HermesLogoMarkProps) {
  return (
    <img
      src={hermesBrandMark}
      width={size}
      height={size}
      className={className}
      alt={title ?? ""}
      aria-hidden={title ? undefined : true}
      style={{
        borderRadius: 0,
        background: "var(--h-color-bg-avatar)",
        objectFit: "contain",
        display: "block",
      }}
      draggable={false}
    />
  );
}
