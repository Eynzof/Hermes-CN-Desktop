interface CommunityMarkProps {
  /** 标志宽度（px），高度按 600:432 自动换算。 */
  width?: number;
  className?: string;
  title?: string;
}

const RIDGES = [56, 88, 120, 152, 184, 216, 248, 280, 312, 344, 376];

/**
 * Hermes Agent 中文社区的层叠线条透视金字塔标志。
 * 图形与官网 hermesagent.org.cn 的 static/img/brand/hermes-community-mark.svg 一致，
 * 线条改用 currentColor，深浅主题下都跟随文字颜色。
 */
export function CommunityMark({ width = 30, className, title }: CommunityMarkProps) {
  const height = Math.round((width * 432) / 600);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 600 432"
      width={width}
      height={height}
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <g fill="none" stroke="currentColor" strokeLinecap="butt" strokeLinejoin="round">
        <g strokeWidth={4}>
          {RIDGES.map((y, i) => (
            <polyline key={y} points={`24,408 ${288 - i * 12},${y} 576,408`} />
          ))}
        </g>
        <line x1={300} y1={24} x2={156} y2={408} strokeWidth={4} />
        <polygon points="24,408 300,24 576,408" strokeWidth={6} />
      </g>
    </svg>
  );
}
