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
import nousIcon from "@/assets/capability-icons/nous.svg";
import parallelIcon from "@/assets/capability-icons/parallel.png";
import perplexityIcon from "@/assets/capability-icons/perplexity.svg";
import searxngIcon from "@/assets/capability-icons/searxng.svg";
import tavilyIcon from "@/assets/capability-icons/tavily.svg";
import baiduIcon from "@/assets/provider-icons/baidu.svg";
import bailianIcon from "@/assets/provider-icons/bailian.svg";
import hunyuanIcon from "@/assets/provider-icons/hunyuan.svg";
import nvidiaIcon from "@/assets/provider-icons/nvidia.svg";
import opencodeIcon from "@/assets/provider-icons/opencode-go.svg";
import openrouterIcon from "@/assets/provider-icons/openrouter.svg";
import siliconflowIcon from "@/assets/provider-icons/siliconflow.svg";
import stepfunIcon from "@/assets/provider-icons/stepfun.svg";
import volcengineIcon from "@/assets/provider-icons/volcengine.png";
import xiaomiMimoIcon from "@/assets/provider-icons/xiaomi-mimo.svg";
import type { CatalogAssetBrandId } from "./catalog-icon-types";

export interface CatalogAssetIconSpec {
  src: string;
  accent: string;
  /** True for dark monochrome marks that should invert cleanly on dark themes. */
  mono?: boolean;
  /** True when the tile should use neutral slate surface instead of saturated tint. */
  neutral?: boolean;
}

export const CATALOG_ASSET_ICONS: Readonly<Record<CatalogAssetBrandId, CatalogAssetIconSpec>> = {
  brave: { src: braveIcon, accent: "#FB542B" },
  browserbase: { src: browserbaseIcon, accent: "#F9461C" },
  browseruse: { src: browseruseIcon, accent: "#2563EB" },
  chromium: { src: chromiumIcon, accent: "#4285F4" },
  deepinfra: { src: deepinfraIcon, accent: "#6366F1" },
  duckduckgo: { src: duckduckgoIcon, accent: "#DE5833" },
  edge: { src: edgeIcon, accent: "#0078D7" },
  elevenlabs: { src: elevenlabsIcon, accent: "#6366F1", mono: true, neutral: true },
  exa: { src: exaIcon, accent: "#1F40ED" },
  fal: { src: falIcon, accent: "#A855F7" },
  firecrawl: { src: firecrawlIcon, accent: "#FF4D00" },
  groq: { src: groqIcon, accent: "#F55036", mono: true },
  keenable: { src: keenableIcon, accent: "#0EA5E9" },
  krea: { src: kreaIcon, accent: "#8B5CF6", mono: true, neutral: true },
  lightpanda: { src: lightpandaIcon, accent: "#14B8A6" },
  nous: { src: nousIcon, accent: "#C95722", mono: true, neutral: true },
  nvidia: { src: nvidiaIcon, accent: "#76B900" },
  opencode: { src: opencodeIcon, accent: "#0EA5E9", mono: true },
  openrouter: { src: openrouterIcon, accent: "#6366F1", mono: true, neutral: true },
  parallel: { src: parallelIcon, accent: "#2563EB" },
  perplexity: { src: perplexityIcon, accent: "#20808D" },
  searxng: { src: searxngIcon, accent: "#3050FF" },
  tavily: { src: tavilyIcon, accent: "#468BFF" },
  baidu: { src: baiduIcon, accent: "#2932E1" },
  bailian: { src: bailianIcon, accent: "#615CED", mono: true },
  hunyuan: { src: hunyuanIcon, accent: "#006EFF" },
  siliconflow: { src: siliconflowIcon, accent: "#6D28D9" },
  stepfun: { src: stepfunIcon, accent: "#2563EB" },
  volcengine: { src: volcengineIcon, accent: "#2D5BFF" },
  "xiaomi-mimo": { src: xiaomiMimoIcon, accent: "#FF6900", mono: true },
};
