import type { ReactNode } from "react";
import type { BrandIconVariant, ImPlatformBrandId } from "./types";

/**
 * Official-geometry IM platform glyphs normalized onto a crisp 24x24 optical grid.
 * Sources:
 * - Feishu/Lark: ByteDance origami wing geometry (IconPark Apache-2.0 proportions)
 * - WeChat: Simple Icons CC0 official dual speech bubbles
 * - WeCom: Tencent TDesign MIT official logo-wecom geometry
 * - DingTalk: Ant Design MIT official dingtalk-circle geometry
 * - QQ: Simple Icons CC0 official Tencent QQ penguin silhouette + official scarf/beak/feet accents
 * - Telegram / Discord / Slack: CC0 SVG Logos / Simple Icons geometry
 */

// Exact ByteDance Feishu / Lark origami bird facets derived from IconPark new-lark proportions (24x24).
const FEISHU_UPPER_WING =
  "M5.8 3.4h7.9c1.65 1.45 2.75 3.8 3.15 5.15-1.1.9-2.25 2.05-3.35 3.45-2-3.95-5.85-6.7-7.7-8.6z";
const FEISHU_RIGHT_BODY =
  "M8.4 14.5c2 0 4.05-1.05 5.6-2.85 3.85-4.55 6.55-3.3 8-2.65-2.65 1.45-1.9 5.75-5.5 8.9-2.1 1.8-4.4 2.55-6.75 2.55 3.2-.5 5.8-2.2 7.25-3.8-2.85.55-5.75-.4-8.6-2.15z";
const FEISHU_FRONT_WING =
  "M2 8.5v9.2c1.45 1.2 4.3 2.8 7.5 2.8 2.4 0 5.1-.65 7.45-3.15-2.6 1.25-5.55.95-8.45-.75C5.6 14.9 3.4 11.4 2 8.5z";

function renderFeishu(variant: BrandIconVariant): ReactNode {
  if (variant === "mono") {
    return (
      <g fill="currentColor">
        <path d={FEISHU_UPPER_WING} opacity={0.65} />
        <path d={FEISHU_RIGHT_BODY} opacity={0.85} />
        <path d={FEISHU_FRONT_WING} />
      </g>
    );
  }
  return (
    <g>
      {/* Upper back wing (official Feishu mint-teal) */}
      <path d={FEISHU_UPPER_WING} fill="#00D6B9" />
      {/* Right ascending beak & inner wing fold (deep Feishu cobalt) */}
      <path d={FEISHU_RIGHT_BODY} fill="#1456F0" />
      {/* Front-left sweeping body & lower wing (primary Feishu blue) */}
      <path d={FEISHU_FRONT_WING} fill="#3370FF" />
    </g>
  );
}

const WECHAT_PATH =
  "M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.047c.134 0 .24-.111.24-.247 0-.06-.023-.12-.038-.177l-.327-1.233a.582.582 0 0 1-.023-.156.49.49 0 0 1 .201-.398C23.024 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-6.656-6.088V8.89c-.135-.01-.27-.027-.407-.03zm-2.53 3.274c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.97-.982zm4.844 0c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.969-.982z";

function renderWeixin(variant: BrandIconVariant): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="translate(1 1) scale(0.9167)">
        <path d={WECHAT_PATH} fill="currentColor" />
      </g>
    );
  }
  return (
    <g transform="translate(1 1) scale(0.9167)">
      {/* White backing behind eyes so eyes stay crisp white on both light & dark themes */}
      <circle cx="5.785" cy="7.17" r="1.2" fill="#FFFFFF" />
      <circle cx="11.598" cy="7.17" r="1.2" fill="#FFFFFF" />
      <circle cx="14.408" cy="13.114" r="1.05" fill="#FFFFFF" />
      <circle cx="19.252" cy="13.114" r="1.05" fill="#FFFFFF" />
      <path d={WECHAT_PATH} fill="#07C160" />
    </g>
  );
}

// Tencent TDesign logo-wecom sub-paths (speech bubble + 4 interlocking collaboration nodes).
const WECOM_BUBBLE =
  "M17.326 8.158l-.003-.007a6.6 6.6 0 0 0-1.178-1.674c-1.266-1.307-3.067-2.19-5.102-2.417a9.3 9.3 0 0 0-2.124 0h-.001c-2.061.228-3.882 1.107-5.14 2.405a6.7 6.7 0 0 0-1.194 1.682A5.7 5.7 0 0 0 2 10.657c0 1.106.332 2.218.988 3.201l.006.01c.391.594 1.092 1.39 1.637 1.83l.983.793l-.208.875l.527-.267l.708-.358l.761.225c.467.137.955.227 1.517.29h.005q.515.06 1.026.059c.355 0 .724-.02 1.095-.06a9 9 0 0 0 1.346-.258c.095.7.43 1.337.932 1.81c-.658.208-1.352.358-2.061.436c-.442.048-.883.072-1.312.072q-.627 0-1.253-.072a10.7 10.7 0 0 1-1.861-.36l-2.84 1.438s-.29.131-.44.131c-.418 0-.702-.285-.702-.704c0-.252.067-.598.128-.84l.394-1.653c-.728-.586-1.563-1.544-2.052-2.287A7.76 7.76 0 0 1 0 10.658a7.7 7.7 0 0 1 .787-3.39a8.7 8.7 0 0 1 1.551-2.19c1.61-1.665 3.878-2.73 6.359-3.006a11.3 11.3 0 0 1 2.565 0c2.47.275 4.712 1.353 6.323 3.017a8.6 8.6 0 0 1 1.539 2.192c.466.945.769 1.937.769 2.978a3.06 3.06 0 0 0-2-.005c-.001-.644-.189-1.329-.564-2.09z";
const WECOM_NODE_TOP =
  "M21.451 15.135l-.024-.024l-.024-.018l-.024-.018l-.096-.095a4.24 4.24 0 0 1-1.169-2.192q0-.038-.006-.075l-.006-.056l-.035-.144a1.3 1.3 0 0 0-.358-.61a1.386 1.386 0 0 0-1.957 0a1.4 1.4 0 0 0 0 1.963c.191.191.418.311.668.371c.024.012.06.012.084.012q.019 0 .041.006q.023.005.042.006a4.24 4.24 0 0 1 2.231 1.186c.048.048.096.095.131.143a.323.323 0 0 0 .466 0a.35.35 0 0 0 .036-.455z";
const WECOM_NODE_RIGHT =
  "M20.401 19.505l-.025.025c-.119.096-.31.096-.453-.036a.326.326 0 0 1 0-.467c.047-.036.094-.083.141-.13l.002-.002a4.27 4.27 0 0 0 1.187-2.28q.005-.024.006-.043c0-.024 0-.06.012-.084a1.386 1.386 0 0 1 2.326-.67a1.4 1.4 0 0 1 0 1.964c-.167.18-.382.299-.608.359l-.143.036l-.057.005q-.035.006-.075.007a4.2 4.2 0 0 0-2.183 1.173l-.095.096q-.009.01-.018.024t-.018.024z";
const WECOM_NODE_BOTTOM =
  "M16.009 18.452l.024.024l.024.018q.015.009.024.018l.096.096a4.25 4.25 0 0 1 1.169 2.19q0 .04.006.076q.005.03.006.057l.035.143c.06.228.18.443.358.611c.537.539 1.42.539 1.957 0a1.4 1.4 0 0 0 0-1.964a1.4 1.4 0 0 0-.668-.371c-.024-.012-.06-.012-.084-.012q-.018 0-.041-.006l-.042-.006a4.25 4.25 0 0 1-2.231-1.185a1.4 1.4 0 0 1-.131-.144a.323.323 0 0 0-.466 0a.325.325 0 0 0-.036.455z";
const WECOM_NODE_LEFT =
  "M17.048 14.094l.024-.024a.32.32 0 0 1 .453.035a.326.326 0 0 1 0 .467c-.047.036-.094.083-.141.13l-.002.002a4.27 4.27 0 0 0-1.187 2.281l-.006.042c0 .024 0 .06-.012.084a1.386 1.386 0 0 1-2.326.67a1.4 1.4 0 0 1 0-1.963c.166-.18.381-.3.608-.36l.143-.035q.026 0 .056-.006q.037-.005.075-.006a4.2 4.2 0 0 0 2.183-1.174l.096-.095l.018-.025z";

function renderWecom(variant: BrandIconVariant): ReactNode {
  if (variant === "mono") {
    return (
      <g
        transform="translate(0.6 0.6) scale(0.95)"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={0.45}
        strokeLinejoin="round"
      >
        <path d={WECOM_BUBBLE} />
        <path d={WECOM_NODE_TOP} />
        <path d={WECOM_NODE_RIGHT} />
        <path d={WECOM_NODE_BOTTOM} />
        <path d={WECOM_NODE_LEFT} />
      </g>
    );
  }
  return (
    <g transform="translate(0.6 0.6) scale(0.95)" strokeLinejoin="round">
      <path d={WECOM_BUBBLE} fill="#267EF0" stroke="#267EF0" strokeWidth={0.55} />
      <path d={WECOM_NODE_TOP} fill="#267EF0" stroke="#267EF0" strokeWidth={0.35} />
      <path d={WECOM_NODE_RIGHT} fill="#FFB800" stroke="#FFB800" strokeWidth={0.35} />
      <path d={WECOM_NODE_BOTTOM} fill="#07C160" stroke="#07C160" strokeWidth={0.35} />
      <path d={WECOM_NODE_LEFT} fill="#267EF0" stroke="#267EF0" strokeWidth={0.35} />
    </g>
  );
}

// Ant Design MIT dingtalk-circle-filled wing & cutout paths (1024x1024 coordinate space).
const DINGTALK_WING =
  "M739 449.3c-1 4.2-3.5 10.4-7 17.8h.1l-.4.7c-20.3 43.1-73.1 127.7-73.1 127.7s-.1-.2-.3-.5l-15.5 26.8h74.5L575.1 810l32.3-128h-58.6l20.4-84.7c-16.5 3.9-35.9 9.4-59 16.8c0 0-31.2 18.2-89.9-35c0 0-39.6-34.7-16.6-43.4c9.8-3.7 47.4-8.4 77-12.3c40-5.4 64.6-8.2 64.6-8.2S422 517 392.7 512.5c-29.3-4.6-66.4-53.1-74.3-95.8c0 0-12.2-23.4 26.3-12.3s197.9 43.2 197.9 43.2s-207.4-63.3-221.2-78.7s-40.6-84.2-37.1-126.5c0 0 1.5-10.5 12.4-7.7c0 0 153.3 69.7 258.1 107.9c104.8 37.9 195.9 57.3 184.2 106.7z";
const DINGTALK_CIRCLE_CUTOUT = `M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448s448-200.6 448-448S759.4 64 512 64z${DINGTALK_WING}`;

function renderDingtalk(variant: BrandIconVariant): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="scale(0.0234375)">
        <path d={DINGTALK_CIRCLE_CUTOUT} fill="currentColor" fillRule="evenodd" />
      </g>
    );
  }
  return (
    <g>
      <circle cx="12" cy="12" r="10.5" fill="#0089FF" />
      <g transform="scale(0.0234375)">
        <path d={DINGTALK_WING} fill="#FFFFFF" />
      </g>
    </g>
  );
}

const QQ_SILHOUETTE =
  "M21.395 15.035a40 40 0 0 0-.803-2.264l-1.079-2.695c.001-.032.014-.562.014-.836C19.526 4.632 17.351 0 12 0S4.474 4.632 4.474 9.241c0 .274.013.804.014.836l-1.08 2.695a39 39 0 0 0-.802 2.264c-1.021 3.283-.69 4.643-.438 4.673.54.065 2.103-2.472 2.103-2.472 0 1.469.756 3.387 2.394 4.771-.612.188-1.363.479-1.845.835-.434.32-.379.646-.301.778.343.578 5.883.369 7.482.189 1.6.18 7.14.389 7.483-.189.078-.132.132-.458-.301-.778-.483-.356-1.233-.646-1.846-.836 1.637-1.384 2.393-3.302 2.393-4.771 0 0 1.563 2.537 2.103 2.472.251-.03.581-1.39-.438-4.673";

function renderQq(variant: BrandIconVariant): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="translate(1.2 0.8) scale(0.9)">
        <path d={QQ_SILHOUETTE} fill="currentColor" />
      </g>
    );
  }
  return (
    <g transform="translate(1.2 0.8) scale(0.9)">
      {/* Penguin body with subtle slate rim so dark head & flippers remain crisp on dark themes */}
      <path
        d={QQ_SILHOUETTE}
        fill="#1F2329"
        stroke="#6B7280"
        strokeOpacity={0.7}
        strokeWidth={0.65}
        strokeLinejoin="round"
      />
      {/* Orange feet */}
      <ellipse cx="8.2" cy="22.4" rx="3.4" ry="1.35" fill="#FFA800" />
      <ellipse cx="15.8" cy="22.4" rx="3.4" ry="1.35" fill="#FFA800" />
      {/* White oval belly */}
      <ellipse cx="12" cy="16.3" rx="4.7" ry="4.9" fill="#FFFFFF" />
      {/* Iconic red scarf + fluttering tail */}
      <path
        d="M5.2 10.7c2.1 1.7 4.4 2.5 6.8 2.5s4.7-.8 6.8-2.5l.6 1.8c-2.2 1.7-4.7 2.6-7.4 2.6s-5.2-.9-7.4-2.6l.6-1.8z"
        fill="#EB1923"
      />
      <path
        d="M7.1 13.1l2.7.8-.4 4.1c-.1.4-.5.6-.9.5l-1.5-.6c-.3-.1-.5-.5-.4-.8l.5-4z"
        fill="#EB1923"
      />
      {/* Expressive eyes */}
      <ellipse cx="9.6" cy="6.6" rx="1.45" ry="1.95" fill="#FFFFFF" />
      <ellipse cx="14.4" cy="6.6" rx="1.45" ry="1.95" fill="#FFFFFF" />
      <circle cx="9.9" cy="6.8" r="0.72" fill="#18181B" />
      <circle cx="14.1" cy="6.8" r="0.72" fill="#18181B" />
      {/* Orange beak */}
      <path
        d="M8.5 9.2c1.1-.8 2.3-1.2 3.5-1.2s2.4.4 3.5 1.2c.4.3.3.9-.2 1.1-1 .5-2.1.8-3.3.8s-2.3-.3-3.3-.8c-.5-.2-.6-.8-.2-1.1z"
        fill="#FFA800"
      />
    </g>
  );
}

const TELEGRAM_MONO =
  "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z";

const TELEGRAM_PLANE =
  "M57.94 126.648q55.98-24.384 74.64-32.152c35.56-14.786 42.94-17.354 47.76-17.441c1.06-.017 3.42.245 4.96 1.49c1.28 1.05 1.64 2.47 1.82 3.467c.16.996.38 3.266.2 5.038c-1.92 20.24-10.26 69.356-14.5 92.026c-1.78 9.592-5.32 12.808-8.74 13.122c-7.44.684-13.08-4.912-20.28-9.63c-11.26-7.386-17.62-11.982-28.56-19.188c-12.64-8.328-4.44-12.906 2.76-20.386c1.88-1.958 34.64-31.748 35.26-34.45c.08-.338.16-1.598-.6-2.262c-.74-.666-1.84-.438-2.64-.258c-1.14.256-19.12 12.152-54 35.686c-5.1 3.508-9.72 5.218-13.88 5.128c-4.56-.098-13.36-2.584-19.9-4.708c-8-2.606-14.38-3.984-13.82-8.41c.28-2.304 3.46-4.662 9.52-7.072";

function renderTelegram(variant: BrandIconVariant, uid: string): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="translate(1.5 1.5) scale(0.875)">
        <path d={TELEGRAM_MONO} fill="currentColor" />
      </g>
    );
  }
  const gradId = `${uid}-tg`;
  return (
    <g>
      <defs>
        <linearGradient id={gradId} x1="50%" x2="50%" y1="0%" y2="100%">
          <stop offset="0%" stopColor="#2AABEE" />
          <stop offset="100%" stopColor="#229ED9" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="10.5" fill={`url(#${gradId})`} />
      <g transform="translate(1.5 1.5) scale(0.08203125)">
        <path d={TELEGRAM_PLANE} fill="#FFFFFF" />
      </g>
    </g>
  );
}

const DISCORD_PATH =
  "M216.856 16.597A208.5 208.5 0 0 0 164.042 0c-2.275 4.113-4.933 9.645-6.766 14.046q-29.538-4.442-58.533 0c-1.832-4.4-4.55-9.933-6.846-14.046a207.8 207.8 0 0 0-52.855 16.638C5.618 67.147-3.443 116.4 1.087 164.956c22.169 16.555 43.653 26.612 64.775 33.193A161 161 0 0 0 79.735 175.3a136.4 136.4 0 0 1-21.846-10.632a109 109 0 0 0 5.356-4.237c42.122 19.702 87.89 19.702 129.51 0a132 132 0 0 0 5.355 4.237a136 136 0 0 1-21.886 10.653c4.006 8.02 8.638 15.67 13.873 22.848c21.142-6.58 42.646-16.637 64.815-33.213c5.316-56.288-9.08-105.09-38.056-148.36M85.474 135.095c-12.645 0-23.015-11.805-23.015-26.18s10.149-26.2 23.015-26.2s23.236 11.804 23.015 26.2c.02 14.375-10.148 26.18-23.015 26.18m85.051 0c-12.645 0-23.014-11.805-23.014-26.18s10.148-26.2 23.014-26.2c12.867 0 23.236 11.804 23.015 26.2c0 14.375-10.148 26.18-23.015 26.18";

function renderDiscord(variant: BrandIconVariant): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="translate(1 3.45) scale(0.0859375)">
        <path d={DISCORD_PATH} fill="currentColor" />
      </g>
    );
  }
  return (
    <g transform="translate(1 3.45) scale(0.0859375)">
      <ellipse cx="85.5" cy="108.9" rx="23.5" ry="26.5" fill="#FFFFFF" />
      <ellipse cx="170.5" cy="108.9" rx="23.5" ry="26.5" fill="#FFFFFF" />
      <path d={DISCORD_PATH} fill="#5865F2" />
    </g>
  );
}

function renderSlack(variant: BrandIconVariant): ReactNode {
  const red = variant === "mono" ? "currentColor" : "#E01E5A";
  const blue = variant === "mono" ? "currentColor" : "#36C5F0";
  const green = variant === "mono" ? "currentColor" : "#2EB67D";
  const yellow = variant === "mono" ? "currentColor" : "#ECB22E";
  return (
    <g transform="translate(1.5 1.5) scale(0.08203125)">
      <path
        fill={red}
        d="M53.841 161.32c0 14.832-11.987 26.82-26.819 26.82S.203 176.152.203 161.32c0-14.831 11.987-26.818 26.82-26.818H53.84zm13.41 0c0-14.831 11.987-26.818 26.819-26.818s26.819 11.987 26.819 26.819v67.047c0 14.832-11.987 26.82-26.82 26.82c-14.83 0-26.818-11.988-26.818-26.82z"
      />
      <path
        fill={blue}
        d="M94.07 53.638c-14.832 0-26.82-11.987-26.82-26.819S79.239 0 94.07 0s26.819 11.987 26.819 26.819v26.82zm0 13.613c14.832 0 26.819 11.987 26.819 26.819s-11.987 26.819-26.82 26.819H26.82C11.987 120.889 0 108.902 0 94.069c0-14.83 11.987-26.818 26.819-26.818z"
      />
      <path
        fill={green}
        d="M201.55 94.07c0-14.832 11.987-26.82 26.818-26.82s26.82 11.988 26.82 26.82s-11.988 26.819-26.82 26.819H201.55zm-13.41 0c0 14.832-11.988 26.819-26.82 26.819c-14.831 0-26.818-11.987-26.818-26.82V26.82C134.502 11.987 146.489 0 161.32 0s26.819 11.987 26.819 26.819z"
      />
      <path
        fill={yellow}
        d="M161.32 201.55c14.832 0 26.82 11.987 26.82 26.818s-11.988 26.82-26.82 26.82c-14.831 0-26.818-11.988-26.818-26.82V201.55zm0-13.41c-14.831 0-26.818-11.988-26.818-26.82c0-14.831 11.987-26.818 26.819-26.818h67.25c14.832 0 26.82 11.987 26.82 26.819s-11.988 26.819-26.82 26.819z"
      />
    </g>
  );
}

export function renderImPlatformGlyph(
  platform: ImPlatformBrandId,
  variant: BrandIconVariant,
  uid: string,
): ReactNode {
  switch (platform) {
    case "feishu":
      return renderFeishu(variant);
    case "weixin":
      return renderWeixin(variant);
    case "wecom":
      return renderWecom(variant);
    case "dingtalk":
      return renderDingtalk(variant);
    case "qq":
      return renderQq(variant);
    case "telegram":
      return renderTelegram(variant, uid);
    case "discord":
      return renderDiscord(variant);
    case "slack":
      return renderSlack(variant);
  }
}
