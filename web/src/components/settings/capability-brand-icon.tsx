import { AiVoiceIcon, ImDesktopIcon, ImNetworkIcon } from "@hermes/icons";
import agentkeyIcon from "@/assets/provider-icons/agentkey.png";
import geminiIcon from "@/assets/provider-icons/gemini.svg";
import minimaxIcon from "@/assets/provider-icons/minimax.svg";
import openaiIcon from "@/assets/provider-icons/openai.svg";
import openrouterIcon from "@/assets/provider-icons/openrouter.svg";
import xaiIcon from "@/assets/provider-icons/xai.svg";
import braveIcon from "@/assets/capability-icons/brave.svg";
import browserbaseIcon from "@/assets/capability-icons/browserbase.svg";
import browseruseIcon from "@/assets/capability-icons/browseruse.png";
import chromiumIcon from "@/assets/capability-icons/chromium.svg";
import deepinfraIcon from "@/assets/capability-icons/deepinfra.svg";
import duckduckgoIcon from "@/assets/capability-icons/duckduckgo.svg";
import edgeIcon from "@/assets/capability-icons/edge.svg";
import elevenlabsIcon from "@/assets/capability-icons/elevenlabs.svg";
import exaIcon from "@/assets/capability-icons/exa.svg";
import falIcon from "@/assets/capability-icons/fal.svg";
import firecrawlIcon from "@/assets/capability-icons/firecrawl.svg";
import groqIcon from "@/assets/capability-icons/groq.svg";
import keenableIcon from "@/assets/capability-icons/keenable.png";
import kreaIcon from "@/assets/capability-icons/krea.svg";
import lightpandaIcon from "@/assets/capability-icons/lightpanda.png";
import metaIcon from "@/assets/capability-icons/meta.svg";
import mistralIcon from "@/assets/capability-icons/mistral.svg";
import nousIcon from "@/assets/capability-icons/nous.svg";
import parallelIcon from "@/assets/capability-icons/parallel.png";
import perplexityIcon from "@/assets/capability-icons/perplexity.svg";
import searxngIcon from "@/assets/capability-icons/searxng.svg";
import tavilyIcon from "@/assets/capability-icons/tavily.svg";
import s from "./capability-hub.module.css";

export type CapabilityBrandId =
  | "agentkey"
  | "brave"
  | "browserbase"
  | "browseruse"
  | "chromium"
  | "deepinfra"
  | "duckduckgo"
  | "edge"
  | "elevenlabs"
  | "exa"
  | "fal"
  | "firecrawl"
  | "gemini"
  | "groq"
  | "keenable"
  | "krea"
  | "lightpanda"
  | "meta"
  | "minimax"
  | "mistral"
  | "nous"
  | "openai"
  | "openrouter"
  | "parallel"
  | "perplexity"
  | "searxng"
  | "tavily"
  | "xai"
  | "local-browser"
  | "local-voice"
  | "generic";

const ICON_ASSETS: Partial<Record<CapabilityBrandId, { src: string; mono?: boolean }>> = {
  agentkey: { src: agentkeyIcon, mono: true },
  brave: { src: braveIcon },
  browserbase: { src: browserbaseIcon },
  browseruse: { src: browseruseIcon },
  chromium: { src: chromiumIcon },
  deepinfra: { src: deepinfraIcon },
  duckduckgo: { src: duckduckgoIcon },
  edge: { src: edgeIcon },
  elevenlabs: { src: elevenlabsIcon, mono: true },
  exa: { src: exaIcon },
  fal: { src: falIcon },
  firecrawl: { src: firecrawlIcon },
  gemini: { src: geminiIcon },
  groq: { src: groqIcon, mono: true },
  keenable: { src: keenableIcon },
  krea: { src: kreaIcon, mono: true },
  lightpanda: { src: lightpandaIcon },
  meta: { src: metaIcon },
  minimax: { src: minimaxIcon },
  mistral: { src: mistralIcon },
  nous: { src: nousIcon, mono: true },
  openai: { src: openaiIcon, mono: true },
  openrouter: { src: openrouterIcon, mono: true },
  parallel: { src: parallelIcon },
  perplexity: { src: perplexityIcon },
  searxng: { src: searxngIcon },
  tavily: { src: tavilyIcon },
  xai: { src: xaiIcon, mono: true },
};

export function resolveCapabilityBrand(
  raw: string | null | undefined,
  managedNous?: boolean,
  domain?: "web" | "browser" | "image" | "voice",
): CapabilityBrandId {
  if (managedNous) return "nous";
  const key = (raw ?? "").trim().toLowerCase();
  if (!key) return "generic";
  if (key.includes("agentkey")) return "agentkey";
  if (key.includes("brave")) return "brave";
  if (key.includes("perplexity")) return "perplexity";
  if (key.includes("duckduckgo") || key === "ddgs" || key.includes("ddgs")) return "duckduckgo";
  if (key.includes("firecrawl")) return "firecrawl";
  if (key.includes("tavily")) return "tavily";
  if (key.includes("parallel")) return "parallel";
  if (key.includes("keenable")) return "keenable";
  if (key.includes("searx")) return "searxng";
  if (key.includes("exa")) return "exa";
  if (key.includes("lightpanda")) return "lightpanda";
  if (key.includes("browserbase")) return "browserbase";
  if (key.includes("browser-use") || key.includes("browser use") || key.includes("browseruse")) return "browseruse";
  if (key.includes("chromium") || key.includes("local browser") || (domain === "browser" && key.includes("local"))) {
    return "chromium";
  }
  if (domain === "voice" && (key === "local" || key.includes("本地") || key.includes("neutts"))) {
    return "local-voice";
  }
  if (key.includes("fal")) return "fal";
  if (key.includes("krea")) return "krea";
  if (key.includes("openrouter")) return "openrouter";
  if (key.includes("deepinfra")) return "deepinfra";
  if (key.includes("meta")) return "meta";
  if (key.includes("nous")) return "nous";
  if (key.includes("openai") || key.includes("codex") || key.includes("chatgpt")) return "openai";
  if (key.includes("xai") || key.includes("grok")) return "xai";
  if (key.includes("groq")) return "groq";
  if (key.includes("elevenlabs")) return "elevenlabs";
  if (key.includes("edge")) return "edge";
  if (key.includes("minimax")) return "minimax";
  if (key.includes("gemini") || key.includes("google")) return "gemini";
  if (key.includes("mistral")) return "mistral";
  if (key.includes("neutts")) return "local-voice";
  return "generic";
}

export function CapabilityBrandIcon({
  brand,
  fallback = "network",
  size = 20,
}: {
  brand: CapabilityBrandId;
  fallback?: "network" | "browser" | "voice";
  size?: 16 | 20 | 24;
}) {
  const asset = ICON_ASSETS[brand];
  if (asset) {
    return (
      <span className={s.brandIconWrap} data-size={size} aria-hidden="true">
        <img
          src={asset.src}
          alt=""
          width={size}
          height={size}
          className={s.brandIconImg}
          data-mono={asset.mono ? "true" : undefined}
        />
      </span>
    );
  }
  const iconSize = size === 24 ? 16 : 16;
  return (
    <span className={s.brandIconWrap} data-size={size} aria-hidden="true">
      {fallback === "browser" ? (
        <ImDesktopIcon size={iconSize} />
      ) : fallback === "voice" ? (
        <AiVoiceIcon size={iconSize} />
      ) : (
        <ImNetworkIcon size={iconSize} />
      )}
    </span>
  );
}
