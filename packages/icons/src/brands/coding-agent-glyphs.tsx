import type { ReactNode } from "react";
import { renderModelBrandGlyph } from "./model-glyphs";
import type { BrandIconVariant, CodingAgentBrandId } from "./types";

/**
 * Official transparent-background 24x24 brand vectors for the 15 built-in CLI coding agents.
 * - 8 model-family brands delegate directly to `renderModelBrandGlyph()` (zero duplicate paths).
 * - 7 coding-agent-specific brands (`antigravity`, `opencode`, `pi`, `qoder`, `codebuddy`, `trae`, `cursor`)
 *   use crisp transparent inline SVGs normalized for both Light (#FFFFFF/#F5F6F8) and Dark (#141416/#202020) themes.
 */

export const CODING_AGENT_BRAND_LABELS: Readonly<Record<CodingAgentBrandId, string>> = {
  deepseek: "DeepSeek Harness",
  openai: "Codex",
  antigravity: "Antigravity CLI",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  pi: "Pi Coding Agent",
  zcode: "Z Code",
  qwen: "Qwen Code",
  kimi: "Kimi Code CLI",
  qoder: "Qoder CLI",
  codebuddy: "CodeBuddy CLI",
  trae: "TRAE CLI",
  minimax: "MiniMax Code CLI",
  cursor: "Cursor CLI",
};

const CODING_AGENT_BRAND_ALIASES: Readonly<Record<string, CodingAgentBrandId>> = {
  deepseek: "deepseek",
  dsh: "deepseek",
  openai: "openai",
  codex: "openai",
  antigravity: "antigravity",
  "antigravity-cli": "antigravity",
  agy: "antigravity",
  claude: "claude",
  "claude-code": "claude",
  gemini: "gemini",
  "gemini-cli": "gemini",
  opencode: "opencode",
  pi: "pi",
  zcode: "zcode",
  glm: "zcode",
  zai: "zcode",
  qwen: "qwen",
  "qwen-code": "qwen",
  kimi: "kimi",
  "kimi-code": "kimi",
  qoder: "qoder",
  qodercli: "qoder",
  codebuddy: "codebuddy",
  trae: "trae",
  traecli: "trae",
  minimax: "minimax",
  mcode: "minimax",
  cursor: "cursor",
  "cursor-agent": "cursor",
};

export function resolveCodingAgentBrand(
  input: string | null | undefined,
): CodingAgentBrandId | null {
  if (!input) return null;
  const key = input.trim().toLowerCase();
  if (!key) return null;
  return CODING_AGENT_BRAND_ALIASES[key] ?? null;
}

// Official Google Antigravity A-arch silhouette (@lobehub/icons-static-svg).
const ANTIGRAVITY_PATH =
  "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z";

// Normalized from web/src/assets/provider-icons/opencode-go.svg onto 24x24 using currentColor + opacity.
const OPENCODE_FRAME_PATH = "M16 6H8v12h8V6zm4 16H4V2h16v20z";
const OPENCODE_INNER_PATH = "M16 18H8v-8h8v8z";

// Official Pi Coding Agent (pi.dev) 4x4 geometric π mark mapped to 2..22 on 24x24.
const PI_TOP_PATH = "M17 12H12V7H2V2H17V12Z";
const PI_FOOT_PATH = "M22 22H17V12H22V22Z";
const PI_LEFT_PATH = "M7 22H2V7H7V12H12V17H7V22Z";

// Official Alibaba Qoder isometric Q-ribbon (@lobehub/icons-static-svg).
const QODER_ACCENT_PATH =
  "M23.376 14.458v-4.056c0-2.304-1.003-4.154-2.748-5.075L11.612.574l-.046.086-.045.086c1.68.886 2.644 2.673 2.644 4.902v4.056a7.928 7.928 0 01-.014.454l-.005.061c-.005.081-.01.164-.018.245a4.897 4.897 0 01-.011.1l-.01.076c-.008.068-.015.135-.025.203l-.018.113-.01.058a9.99 9.99 0 01-.098.513l-.007.03a7.209 7.209 0 01-.074.294l-.024.086c-.027.099-.056.197-.087.296l-.027.085a9.592 9.592 0 01-.111.323l-.033.085-.018.046c-.032.082-.064.166-.098.248-.019.048-.04.096-.061.145l-.007.017a6 6 0 01-.084.187c-.024.056-.05.11-.077.165-.03.061-.058.122-.089.182a9.423 9.423 0 01-.176.332c-.03.056-.062.111-.094.167-.031.053-.062.108-.095.16-.033.055-.066.11-.101.164-.033.053-.065.104-.1.155-.034.055-.07.107-.111.169l-.099.144a15.193 15.193 0 01-.34.457c-.04.05-.08.102-.121.151l-.107.128-.007.008a6.987 6.987 0 01-.262.298l-.149.16-.116.12a9.562 9.562 0 01-.204.198l-.03.03-.072.069a9.05 9.05 0 01-.263.235l-.025.022-.029.026-.042.035a11.7 11.7 0 01-.22.18l-.07.055-.018.013a8.904 8.904 0 01-.194.146c-.029.02-.057.042-.086.063a7.7 7.7 0 01-.22.152l-.057.04a8.865 8.865 0 01-.293.185l-.062.037a10.424 10.424 0 01-.307.173l-.037.02-.196.103-.108.052-.012.006a6.196 6.196 0 01-.315.143c-.065.028-.13.054-.196.08l-.035.014-.086.034c-.07.026-.143.05-.215.075l-.039.014-.064.023a8.056 8.056 0 01-.323.097l-.63.173a7.285 7.285 0 01-.33.08l-.07.015c-.053.012-.104.023-.157.032l-.065.011-.085.015a2.332 2.332 0 01-.194.027l-.085.01a4.715 4.715 0 01-.16.018l-.034.003a4.861 4.861 0 01-.246.016h-.033a2.714 2.714 0 01-.155.005h-.106a3.384 3.384 0 01-.225-.007H4.86l-.15-.012-.066-.006a5.586 5.586 0 01-.187-.02l-.04-.005a5.14 5.14 0 01-.219-.035l-.054-.01a6.943 6.943 0 01-.347-.082l-.03-.008-.038-.01a5.034 5.034 0 01-.269-.086l-.063-.023a4.216 4.216 0 01-.188-.073l-.071-.031-.016-.007a4.959 4.959 0 01-.16-.074l-.026-.013a.164.164 0 00-.014-.007l-.671-.351.486.486h.016l8.995 4.742.093.048.03.014.02.01c.056.026.111.052.169.076l.016.008.073.032.195.076.022.008a.718.718 0 01.03.012l.014.004a4.693 4.693 0 00.323.1l.027.007c.073.02.147.038.22.055l.018.004.027.006.066.013.088.016c.075.014.15.026.226.038l.042.004c.064.009.128.016.193.022l.126.012.06.003.05.002.098.005c.046.002.094.002.14.003h.12c.05 0 .1-.002.161-.005h.033l.07-.004a6.17 6.17 0 00.184-.014l.033-.003a.753.753 0 00.058-.005l.108-.012.081-.01.08-.01.129-.021.082-.014.071-.012c.054-.01.107-.021.16-.033l.066-.013.059-.013c.096-.022.192-.046.287-.073l.63-.172a7.354 7.354 0 00.397-.122l.04-.015c.075-.025.149-.051.222-.078.032-.011.062-.024.093-.037l.03-.012c.067-.027.135-.054.2-.082l.128-.056.195-.09.021-.01.102-.05c.068-.034.135-.069.202-.105l.037-.02.073-.038c.08-.044.16-.092.24-.139l.026-.015a8.086 8.086 0 00.322-.2l.065-.045 1.98.902a1.748 1.748 0 002.472-1.59v-7.33l.004.004z";

const QODER_PRIMARY_PATH =
  "M11.617.576a3.904 3.904 0 00-.093-.047c-.016-.009-.033-.016-.05-.024a5.854 5.854 0 00-.166-.077l-.09-.04a4.094 4.094 0 00-.194-.074c-.017-.006-.035-.015-.053-.02l-.013-.005a5.18 5.18 0 00-.277-.088l-.07-.019a4.034 4.034 0 00-.219-.053c-.015-.003-.03-.008-.044-.012L10.253.1l-.057-.011a5.177 5.177 0 00-.225-.036L9.928.047a5.972 5.972 0 00-.191-.022L9.669.02a1.33 1.33 0 00-.058-.005L9.515.009a4.058 4.058 0 00-.111-.005C9.354 0 9.304 0 9.254 0h-.109c-.052 0-.106.004-.16.004L8.884.01A5.32 5.32 0 008.7.022l-.083.006h-.008c-.05.005-.1.013-.15.019l-.12.014c-.056.008-.112.018-.169.028-.037.006-.074.011-.11.018a7.054 7.054 0 00-.572.133l-.63.172c-.111.031-.22.064-.33.1-.037.011-.072.025-.108.037a12.91 12.91 0 00-.345.126c-.067.027-.133.054-.2.083l-.128.055a11.916 11.916 0 00-.318.15 7.376 7.376 0 00-.311.163c-.082.045-.16.092-.24.14a9.424 9.424 0 00-.35.218l-.016.01-.06.04a9.242 9.242 0 00-.51.37 12.54 12.54 0 00-.315.254l-.043.034-.01.007-.045.041c-.09.078-.18.158-.268.24l-.106.101c-.07.067-.139.135-.207.204l-.056.054-.063.067-.153.164-.12.133-.148.17c-.024.03-.049.057-.073.086l-.043.053a5.96 5.96 0 00-.123.155l-.118.151c-.04.053-.08.106-.118.16l-.075.101-.038.056-.107.155-.11.164a9.91 9.91 0 00-.168.265c-.012.02-.023.043-.037.063a12.43 12.43 0 00-.192.335l-.09.168c-.019.034-.04.07-.057.105-.011.022-.02.043-.032.065l-.092.188-.08.167a19.15 19.15 0 00-.083.192c-.017.038-.035.076-.05.115-.008.016-.014.034-.021.051-.035.083-.067.167-.1.253l-.051.134c-.04.11-.077.22-.113.33l-.02.057c0 .002 0 .005-.002.007l-.008.026c-.032.1-.06.2-.09.301l-.023.089c-.027.1-.052.2-.075.301l-.007.03a7.63 7.63 0 00-.057.267l-.008.048c-.015.074-.026.148-.038.223L.082 8.4c-.011.078-.02.156-.029.234-.006.051-.013.103-.017.154a6.57 6.57 0 00-.02.26c-.003.044-.007.086-.009.13-.004.128-.007.257-.007.386v4.056c0 1.478.42 2.741 1.138 3.692A4.75 4.75 0 002.73 18.67l9.015 4.753c-1.656-.874-2.728-2.685-2.73-5.051v-4.056c0-.13.004-.26.01-.39.002-.043.006-.085.01-.128.005-.088.01-.174.019-.261l.017-.155c.01-.077.018-.155.029-.234l.026-.164c.013-.074.025-.15.039-.223.02-.105.04-.21.064-.313l.008-.031c.023-.1.048-.201.075-.301l.023-.088c.028-.1.058-.202.09-.302l.008-.025.021-.063c.036-.11.073-.22.113-.33l.052-.134c.031-.085.065-.169.1-.253.022-.056.047-.111.07-.166a13.856 13.856 0 01.164-.358c.03-.063.06-.126.092-.188l.088-.172a9.22 9.22 0 01.187-.338l.096-.164c.034-.057.069-.112.104-.168l.1-.159a10.49 10.49 0 01.567-.786l.123-.155.116-.139c.05-.057.098-.115.148-.171a14.092 14.092 0 01.272-.297 9.706 9.706 0 01.432-.425c.088-.083.177-.163.268-.241l.054-.048a10.08 10.08 0 01.553-.435l.092-.068c.075-.053.15-.105.226-.156.019-.013.038-.028.06-.04a9.18 9.18 0 01.362-.227c.08-.047.16-.094.241-.139l.11-.058a7.643 7.643 0 01.521-.256l.126-.056a7.509 7.509 0 01.546-.208l.107-.037c.11-.036.22-.069.33-.1l.63-.172c.095-.026.191-.05.287-.072l.097-.02c.062-.014.125-.029.187-.04l.114-.018c.055-.01.11-.02.166-.028.04-.006.08-.01.12-.014.053-.007.105-.014.157-.019l.083-.006c.061-.005.123-.01.184-.013.034-.003.067-.003.101-.004l.16-.006h.11a3.187 3.187 0 01.261.008l.153.01.067.007c.064.006.128.013.192.022l.043.005a5.232 5.232 0 01.281.047l.141.03c.073.016.146.035.218.053l.07.019c.094.026.187.055.278.087l.067.025a4.326 4.326 0 01.449.19l.143.072L11.617.576z";

// Official Tencent CodeBuddy transparent silhouette (zero opaque square backdrop).
const CODEBUDDY_HEAD_PATH =
  "M18.777 1.647c.28-.02.536.114.972.51 1.018.926 2.437 2.828 3.318 4.452l.34.631.482.24.11.06v3.638a5.206 5.206 0 00-5.32-1.23c-.491.166-1.021.471-2.08 1.082l-6.09 3.516c-1.057.61-1.586.916-1.975 1.259a5.208 5.208 0 00-1.493 5.572c.165.49.471 1.02 1.082 2.08l.315.543h-3.26c-.685 0-1.34-.135-1.939-.377-.169-.956-.009-1.789.469-2.335.158-.18.164-.189.13-.493a11.846 11.846 0 01-.057-1.711l.02-.444-.667-1.18C2.1 15.622 1.445 14.078 1.192 12.9c-.133-.647-.125-.934.04-1.146.1-.128.427-.261.822-.334.994-.175 3.162-.017 5.575.41l.25.043.551-.487c.915-.81 1.522-1.264 2.641-1.962 1.167-.73 2.484-1.331 3.967-1.807l.476-.152.261-.688c.937-2.471 1.896-4.293 2.58-4.9.235-.21.25-.22.422-.23z";
const CODEBUDDY_EYES_PATH =
  "M12.139 18.2a1.203 1.203 0 011.642.44l1.296 2.243a1.204 1.204 0 01-2.083 1.203l-1.296-2.243a1.203 1.203 0 01.44-1.644zM18.629 14.452a1.203 1.203 0 011.642.44l1.295 2.244a1.203 1.203 0 11-2.083 1.203l-1.295-2.243a1.203 1.203 0 01.44-1.644z";

// Official ByteDance TRAE geometric frame + twin diamonds (@lobehub/icons-static-svg).
const TRAE_PATH =
  "M24 20.541H3.428v-3.426H0V3.4h24V20.54zM3.428 17.115h17.144V6.827H3.428v10.288zm8.573-5.196l-2.425 2.424-2.424-2.424 2.424-2.424 2.425 2.424zm6.857-.001l-2.424 2.423-2.425-2.423 2.425-2.425 2.424 2.425z";

function renderAntigravity(variant: BrandIconVariant, uid: string): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="translate(0.6 0.6) scale(0.95)">
        <path d={ANTIGRAVITY_PATH} fill="currentColor" />
      </g>
    );
  }
  const gradId = `${uid}-agy`;
  return (
    <g transform="translate(0.6 0.6) scale(0.95)">
      <defs>
        <linearGradient id={gradId} x1="12%" x2="88%" y1="92%" y2="8%">
          <stop offset="0%" stopColor="#3186FF" />
          <stop offset="36%" stopColor="#00B95C" />
          <stop offset="68%" stopColor="#FBBC04" />
          <stop offset="100%" stopColor="#FC413D" />
        </linearGradient>
      </defs>
      <path d={ANTIGRAVITY_PATH} fill={`url(#${gradId})`} />
    </g>
  );
}

function renderOpenCode(variant: BrandIconVariant): ReactNode {
  return (
    <g>
      <path d={OPENCODE_FRAME_PATH} fill="currentColor" fillRule="evenodd" />
      <path
        d={OPENCODE_INNER_PATH}
        fill="currentColor"
        fillOpacity={variant === "mono" ? 0.28 : 0.34}
      />
    </g>
  );
}

function renderPi(): ReactNode {
  return (
    <g>
      <path d={PI_TOP_PATH} fill="currentColor" />
      <path d={PI_FOOT_PATH} fill="currentColor" />
      <path d={PI_LEFT_PATH} fill="currentColor" />
    </g>
  );
}

function renderQoder(variant: BrandIconVariant): ReactNode {
  return (
    <g transform="translate(0.8 0.8) scale(0.933)">
      <path
        d={QODER_ACCENT_PATH}
        fill={variant === "mono" ? "currentColor" : "var(--h-brand-qoder, #149E52)"}
        fillOpacity={variant === "mono" ? 0.45 : 1}
      />
      <path d={QODER_PRIMARY_PATH} fill="currentColor" />
    </g>
  );
}

function renderCodeBuddy(variant: BrandIconVariant, uid: string): ReactNode {
  if (variant === "mono") {
    return (
      <g transform="translate(0.8 0.4) scale(0.933)">
        <path d={CODEBUDDY_HEAD_PATH} fill="currentColor" />
        <path d={CODEBUDDY_EYES_PATH} fill="currentColor" />
      </g>
    );
  }
  const gradId = `${uid}-cb`;
  return (
    <g transform="translate(0.8 0.4) scale(0.933)">
      <defs>
        <linearGradient id={gradId} x1="15%" x2="85%" y1="15%" y2="85%">
          <stop offset="0%" stopColor="#6C4DFF" />
          <stop offset="100%" stopColor="#1B9E92" />
        </linearGradient>
      </defs>
      <path d={CODEBUDDY_HEAD_PATH} fill={`url(#${gradId})`} />
      <path d={CODEBUDDY_EYES_PATH} fill={`url(#${gradId})`} />
    </g>
  );
}

function renderTrae(variant: BrandIconVariant): ReactNode {
  return (
    <g transform="translate(0.8 0.8) scale(0.933)">
      <path
        d={TRAE_PATH}
        fill={variant === "mono" ? "currentColor" : "var(--h-brand-trae, #0A7A42)"}
        fillRule="evenodd"
      />
    </g>
  );
}

function renderCursor(): ReactNode {
  // Isometric 3D Cursor cube composed of currentColor facets with distinct luminance steps.
  return (
    <g>
      {/* Top cap facet */}
      <path d="M12 1.5L21.09 6.75H2.91L12 1.5Z" fill="currentColor" fillOpacity={0.36} />
      {/* Left vertical facet */}
      <path
        d="M2.91 6.75L12 12V22.5L2.91 17.25V6.75Z"
        fill="currentColor"
        fillOpacity={0.56}
      />
      {/* Bottom-right outer shadow facet */}
      <path d="M21.09 6.75V17.25L12 22.5L21.09 6.75Z" fill="currentColor" fillOpacity={0.26} />
      {/* Forward pointer top wing (highest contrast) */}
      <path d="M2.91 6.75H21.09L12 12L2.91 6.75Z" fill="currentColor" fillOpacity={0.96} />
      {/* Forward pointer right wing */}
      <path d="M21.09 6.75L12 22.5V12L21.09 6.75Z" fill="currentColor" fillOpacity={0.78} />
    </g>
  );
}

export function renderCodingAgentBrandGlyph(
  brand: CodingAgentBrandId,
  variant: BrandIconVariant,
  uid: string,
): ReactNode {
  switch (brand) {
    case "deepseek":
      return renderModelBrandGlyph("deepseek", variant, uid);
    case "openai":
      return renderModelBrandGlyph("openai", variant, uid);
    case "claude":
      return renderModelBrandGlyph("claude", variant, uid);
    case "gemini":
      return renderModelBrandGlyph("gemini", variant, uid);
    case "zcode":
      return renderModelBrandGlyph("glm", variant, uid);
    case "qwen":
      return renderModelBrandGlyph("qwen", variant, uid);
    case "kimi":
      return renderModelBrandGlyph("kimi", variant, uid);
    case "minimax":
      return renderModelBrandGlyph("minimax", variant, uid);
    case "antigravity":
      return renderAntigravity(variant, uid);
    case "opencode":
      return renderOpenCode(variant);
    case "pi":
      return renderPi();
    case "qoder":
      return renderQoder(variant);
    case "codebuddy":
      return renderCodeBuddy(variant, uid);
    case "trae":
      return renderTrae(variant);
    case "cursor":
      return renderCursor();
  }
}
