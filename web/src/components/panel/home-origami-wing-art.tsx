import s from "./home-origami-wing-art.module.css";

interface HomeOrigamiWingArtProps {
  className?: string;
}

export function HomeOrigamiWingArt({ className }: HomeOrigamiWingArtProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 436 218"
      fill="none"
      role="img"
      aria-label="Hermes Origami Wing Messenger"
      data-testid="home-origami-wing-art"
      className={className ? `${s.svg} ${className}` : s.svg}
    >
      <g strokeLinecap="round" strokeLinejoin="round">
        <path
          className={`${s.tint} ${s.ink}`}
          strokeWidth="1.8"
          d="M 19 93 L 122 90 Q 127 90 128 95 L 141 169 Q 141.5 172 138 172.5 L 32 183 Q 27.5 183.5 26.8 179 L 13.8 98.5 Q 13 93.2 19 93 Z"
        />
        <path
          className={s.ink}
          strokeWidth="1.35"
          opacity="0.55"
          d="M 16.2 95.5 L 28.8 178.5"
        />
        <path
          className={`${s.surface} ${s.ink}`}
          strokeWidth="1.65"
          d="M 22 100 L 120 97 L 132.5 165 L 34 176 Z"
        />
        <circle className={s.inkFill} cx="73.5" cy="95.2" r="1.35" />
        <line className={s.ink} strokeWidth="1.6" x1="35" y1="112.5" x2="60" y2="111.5" />
        <line className={s.ink} strokeWidth="1.6" x1="36.2" y1="119" x2="49.5" y2="118.4" />
        <path
          className={`${s.tint} ${s.ink}`}
          strokeWidth="1.8"
          d="M 32 182.5 L 32 187.5 Q 32 190.5 35.5 192 L 91 207 Q 96 208.5 102 207.5 L 199 191.5 Q 203 190.8 203 187.5 L 203 184.5"
        />
        <path
          className={`${s.surface} ${s.ink}`}
          strokeWidth="1.8"
          d="M 34 180.5 L 139 169.5 L 200 183.2 Q 204 184.2 200 185.6 L 101 202.2 Q 96 203 91 201.4 L 35 184.8 Q 31.5 183.6 34 180.5 Z"
        />
        <path
          className={`${s.tint} ${s.ink}`}
          strokeWidth="1.4"
          d="M 51 183.8 L 138.5 173.8 L 163 180.2 L 76.5 192.2 Z"
        />
        <path
          className={`${s.surface} ${s.ink}`}
          strokeWidth="1.35"
          d="M 114 190.2 L 147 185.6 L 162 189.8 L 129 195 Z"
        />
      </g>
      <path
        className={s.accent}
        strokeWidth="1.9"
        strokeDasharray="3.2 5.6"
        strokeLinecap="round"
        fill="none"
        d="M 90 76 C 130 44, 182 46, 226 71 C 268 94, 304 96, 337 85"
      />
      <g strokeLinecap="round" strokeLinejoin="round">
        <polygon className={`${s.tint} ${s.ink}`} strokeWidth="1.75" points="352,12 387,40 388,65 358,40" />
        <polygon className={`${s.surface} ${s.ink}`} strokeWidth="1.75" points="365,82 357,114 334,119" />
        <polygon className={`${s.tint} ${s.ink}`} strokeWidth="1.75" points="365,82 403,86 360,103" />
        <polygon className={`${s.surface} ${s.ink}`} strokeWidth="1.8" points="324,28 372,44 365,82" />
        <polygon className={`${s.surface} ${s.ink}`} strokeWidth="1.8" points="372,44 403,86 365,82" />
        <polygon className={`${s.surface} ${s.ink}`} strokeWidth="1.8" points="388,65 411,56.5 403,86" />
        <polygon className={`${s.tint} ${s.ink}`} strokeWidth="1.7" points="411,56.5 422,68 408,68.5" />
      </g>
      <path
        className={s.accent}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
        d="M 414 23 Q 414 31 421.5 31 Q 414 31 414 39 Q 414 31 406.5 31 Q 414 31 414 23 Z"
      />
    </svg>
  );
}
