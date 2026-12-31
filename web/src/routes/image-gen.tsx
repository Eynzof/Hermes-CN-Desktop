import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useStore } from "jotai";
import { useNavigate } from "react-router-dom";
import type { ToolsetProviderRow } from "@hermes/protocol";
import { Alert, Button, Input, LoadingState } from "@hermes/shared-ui";
import { MediaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import { InlineEnvKeyCard, resolveToolsetEnvCopy } from "@/components/settings/toolset-shared";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useEnvVars } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import {
  useSelectToolsetModel,
  useSelectToolsetProvider,
  useToolsetConfig,
  useToolsetModels,
} from "@/hooks/use-toolset-config";
import { IMAGE_GEN_OFF, IMAGE_GEN_OPENAI, imageGenStateFromConfig, isOtherBackend } from "@/lib/image-gen-config";
import { customProviderPresetsFromConfig } from "@/lib/provider-catalog";
import { runtime } from "@/lib/runtime";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { SectionShell } from "./section-shell";
import { ImageGenPanel } from "./settings-image-gen-panel";
import s from "@/components/settings/capability-hub.module.css";

type ImageGenChannelMode = "off" | "custom" | "toolset";

const CJK_RE = /[\u4e00-\u9fff]/;

const IMAGE_SPEED_LABELS: Record<string, string> = {
  instant: "秒出",
  "ultra fast": "极快",
  "very fast": "极快",
  turbo: "极快",
  fast: "快速",
  quick: "快速",
  balanced: "均衡",
  medium: "均衡",
  moderate: "均衡",
  normal: "标准",
  standard: "标准",
  slow: "精绘",
  "high quality": "精绘",
};

const IMAGE_STRENGTH_LABELS: Record<string, string> = {
  sharp: "锐利清晰",
  photorealistic: "写实摄影",
  photorealism: "写实摄影",
  realistic: "画面真实",
  natural: "自然质感",
  portraits: "人像出色",
  portrait: "人像出色",
  "text rendering": "文字渲染准确",
  typography: "文字排版",
  text: "擅长文字",
  editing: "支持编辑",
  edit: "支持编辑",
  inpainting: "局部重绘",
  "multi-reference": "多参考图",
  reference: "参考图一致",
  "style transfer": "风格迁移",
  "high quality": "画质精细",
  detailed: "细节丰富",
  artistic: "艺术感强",
  illustration: "插画风格",
  anime: "动漫二次元",
  logos: "标志设计",
  logo: "标志设计",
  "graphic design": "平面设计",
  posters: "海报设计",
  diagrams: "图表绘制",
  layout: "构图稳定",
  composition: "构图稳定",
  lighting: "光影出色",
  cinematic: "电影质感",
  "concept art": "概念原画",
  product: "商品摄影",
  versatile: "用途广泛",
  general: "通用均衡",
  "general purpose": "通用均衡",
  "all-round": "全能均衡",
  "all-rounder": "全能均衡",
  flagship: "旗舰效果",
  "best quality": "顶级画质",
  fast: "生成快速",
  speed: "速度快",
  cheap: "性价比高",
  affordable: "价格实惠",
  budget: "经济实惠",
  drafts: "草图迭代",
  iteration: "快速迭代",
  prototyping: "原型预览",
  creative: "创意表现",
  consistent: "角色一致",
  "3d": "3D 渲染",
};

function formatImageModelSpeed(speed: string): string {
  const trimmed = speed.trim();
  if (!trimmed || CJK_RE.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (IMAGE_SPEED_LABELS[lower]) return IMAGE_SPEED_LABELS[lower];
  const range = trimmed.match(/^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*s$/i);
  if (range) return `${range[1]}–${range[2]} 秒`;
  const approx = trimmed.match(/^~?\s*(\d+(?:\.\d+)?)\s*s$/i);
  if (approx) return `约 ${approx[1]} 秒`;
  return trimmed;
}

function formatImageModelStrengths(strengths: string): string {
  const trimmed = strengths.trim();
  if (!trimmed || CJK_RE.test(trimmed)) return trimmed;
  const parts = trimmed.split(/\s*[,;/·]\s*/).filter(Boolean);
  return parts
    .map((part) => IMAGE_STRENGTH_LABELS[part.toLowerCase()] ?? part)
    .join("、");
}

function formatImageModelPrice(price: string): string {
  const trimmed = price.trim();
  if (!trimmed || CJK_RE.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  if (lower === "free") return "免费";
  if (lower === "included") return "含于订阅";
  if (lower === "varies" || lower === "variable") return "按规格计费";
  return trimmed
    .replace(/\bper\s+image\b|\/image\b|\/img\b/gi, "/张")
    .replace(/\/MP\b/gi, "/百万像素")
    .replace(/\bapprox\.?\b/gi, "约 ")
    .replace(/\bcheap\b/gi, "低价");
}

function isOpenAiImageRow(row: ToolsetProviderRow): boolean {
  const lower = row.name.toLowerCase();
  return lower === "openai" || (lower.includes("openai") && !lower.includes("codex"));
}

function imageGenStatusBadge(row: ToolsetProviderRow): string {
  if (row.status === "ready") return "已就绪";
  if (row.managed_nous_feature) return "订阅托管";
  const raw = `${row.badge} ${row.tag}`.toLowerCase();
  if (raw.includes("free") || raw.includes("codex")) return "免Key";
  if (raw.includes("paid")) return "需Key";
  return "待配置";
}

function imageGenProviderNote(row: ToolsetProviderRow): string {
  const lower = row.name.toLowerCase();
  if (row.managed_nous_feature) return "一份 Nous 订阅同时托管 FAL、Krea 与 Nous Portal 生图模型。";
  if (lower.includes("fal")) return "FLUX 2 / Nano Banana 2 / Seedream 5 / Ideogram / Recraft / Qwen Image 等全量目录。";
  if (lower.includes("krea")) return "Krea 3（生图与编辑）及 Krea 2 系列模型。";
  if (lower.includes("openrouter")) return "通过 OpenRouter 统一调用多厂商旗舰生图模型。";
  if (lower.includes("codex")) return "复用已登录的 ChatGPT / Codex 订阅直接生图，无需额外 API Key。";
  if (lower.includes("xai") || lower.includes("grok")) return "使用 XAI_API_KEY 或 xAI OAuth 调用 Grok Imagine 系列。";
  if (lower.includes("deepinfra")) return "OpenAI 兼容生图接口，实时拉取 FLUX / Qwen-Image 目录。";
  if (lower.includes("meta")) return "Meta Model API 生图通道。";
  return row.tag || row.badge || "专业生图服务后端";
}

export function ImageGenRoute() {
  const profile = useActiveProfileName();
  return <ImageGenRouteInner key={profile} profile={profile} />;
}

function ImageGenRouteInner({ profile }: { profile: string }) {
  const navigate = useNavigate();
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );

  const { data: config, isLoading: configLoading } = useConfig(true, profile);
  const { data: envVars } = useEnvVars(profile);
  const { catalog } = useProviderCatalog();
  const patchConfig = usePatchConfig(profile);
  const imageToolset = useToolsetConfig("image_gen", runtime.isBackendReady(), profile);
  const selectProvider = useSelectToolsetProvider("image_gen", profile);
  const selectModel = useSelectToolsetModel("image_gen", profile);

  const savedImageState = useMemo(() => imageGenStateFromConfig(config), [config]);
  const derivedChannelMode: ImageGenChannelMode = useMemo(() => {
    if (savedImageState.backend === IMAGE_GEN_OFF) return "off";
    if (isOtherBackend(savedImageState.backend)) return "toolset";
    return "custom";
  }, [savedImageState.backend]);

  const [channelOverride, setChannelOverride] = useState<ImageGenChannelMode | null>(null);
  const channelMode = channelOverride ?? derivedChannelMode;

  const customProviders = useMemo(
    () => customProviderPresetsFromConfig(config, catalog.providers).filter((p) => p.id.startsWith("custom:")),
    [catalog.providers, config],
  );

  // P0 Guardrail T2: keep OpenAI/custom relay on Desktop `image_gen.openai.*`, and route
  // non-OpenAI specialized backends (FAL, Krea, OpenRouter, Codex, xAI, DeepInfra, Meta, Nous)
  // through Core toolset `/provider` + `/models` + `/model`.
  const specializedProviders = useMemo(
    () => (imageToolset.data?.providers ?? []).filter((row) => !isOpenAiImageRow(row)),
    [imageToolset.data?.providers],
  );

  const activeToolsetRow = specializedProviders.find((row) => row.is_active);
  const [pendingProviderName, setPendingProviderName] = useState<string | null>(null);
  const modelsQuery = useToolsetModels(
    "image_gen",
    activeToolsetRow?.name,
    channelMode === "toolset" && Boolean(activeToolsetRow) && !pendingProviderName,
    profile,
  );
  const toolsetBusy =
    Boolean(pendingProviderName) ||
    selectProvider.isPending ||
    selectModel.isPending ||
    Boolean(imageToolset.isFetching) ||
    Boolean(modelsQuery.isFetching);

  const [modelSearch, setModelSearch] = useState("");
  const [needsNousNotice, setNeedsNousNotice] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSaved, setActionSaved] = useState("");

  const visibleModels = useMemo(() => {
    const list = modelsQuery.data?.models ?? [];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.display.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.strengths.toLowerCase().includes(q),
    );
  }, [modelSearch, modelsQuery.data?.models]);

  const handleChannelPick = async (next: ImageGenChannelMode) => {
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    setActionSaved("");
    setNeedsNousNotice(false);
    setChannelOverride(next);
    if (next === "off") {
      try {
        await patchConfig.mutateAsync({ image_gen: { provider: "" } });
        if (!isScopeActive(startGen)) return;
        setChannelOverride(null);
        setActionSaved("已关闭固定生图后端（恢复默认回退）");
      } catch (err) {
        if (!isScopeActive(startGen)) return;
        setActionError(formatOperationError(err, "保存生图设置"));
      }
    }
  };

  const handleSelectToolsetProvider = async (providerName: string) => {
    if (toolsetBusy) return;
    const startGen = getProfileSwitchGeneration();
    setPendingProviderName(providerName);
    setActionError("");
    setActionSaved("");
    setNeedsNousNotice(false);
    try {
      const res = await selectProvider.mutateAsync({ provider: providerName });
      if (!isScopeActive(startGen)) return;
      if (res.needs_nous_auth) setNeedsNousNotice(true);
      await imageToolset.refetch();
      if (!isScopeActive(startGen)) return;
      setChannelOverride(null);
      setActionSaved(`已将专业生图服务切换为 ${providerName}`);
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setActionError(formatOperationError(err, "切换生图后端"));
    } finally {
      if (isScopeActive(startGen)) setPendingProviderName(null);
    }
  };

  const handleSelectToolsetModel = async (modelId: string, expectedProvider: string) => {
    if (toolsetBusy || !activeToolsetRow || !activeToolsetRow.is_active || activeToolsetRow.name !== expectedProvider) {
      return;
    }
    const startGen = getProfileSwitchGeneration();
    setActionError("");
    setActionSaved("");
    try {
      if (!isOtherBackend(savedImageState.backend)) {
        const res = await selectProvider.mutateAsync({ provider: activeToolsetRow.name });
        if (!isScopeActive(startGen)) return;
        if (res.needs_nous_auth) setNeedsNousNotice(true);
      }
      await selectModel.mutateAsync({ model: modelId, provider: activeToolsetRow.name });
      if (!isScopeActive(startGen)) return;
      setChannelOverride(null);
      setActionSaved(`已选定生图模型：${modelId}`);
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setActionError(formatOperationError(err, "切换生图模型"));
    }
  };

  return (
    <SectionShell
      title="图片生成"
      sub="配置图片生成服务通道与默认模型"
      tabs={<MediaHubTabs active="image-gen" />}
    >
      {configLoading || !config ? (
        <LoadingState variant="page" label="正在加载图片生成配置…" />
      ) : (
        <div className={s.page}>
          <PlacementSlot slot="image_gen.top" requireVerified configured={derivedChannelMode !== "off"} />
          <section className={s.card}>
            <h3 className={s.cardTitle}>生图服务通道</h3>
            <div className={s.choiceGrid3}>
              <button
                type="button"
                className={s.choiceCard}
                data-active={channelMode === "off" ? "true" : undefined}
                onClick={() => void handleChannelPick("off")}
              >
                <div className={s.choiceHead}>
                  <span className={s.choiceName}>不启用 / 默认</span>
                </div>
                <p className={s.choiceDesc}>关闭固定配置，或按环境变量自动回退。</p>
              </button>

              <button
                type="button"
                className={s.choiceCard}
                data-active={channelMode === "custom" ? "true" : undefined}
                onClick={() => void handleChannelPick("custom")}
              >
                <div className={s.choiceHead}>
                  <span className={s.choiceBrand}>
                    <CapabilityBrandIcon brand="openai" size={20} />
                    <span className={s.choiceName}>中转站 / OpenAI</span>
                  </span>
                  <span className={s.badge}>OpenAI 兼容</span>
                </div>
                <p className={s.choiceDesc}>沿用「主模型」里的自定义中转站或 OpenAI 官方 Key。</p>
              </button>

              <button
                type="button"
                className={s.choiceCard}
                data-active={channelMode === "toolset" ? "true" : undefined}
                onClick={() => void handleChannelPick("toolset")}
              >
                <div className={s.choiceHead}>
                  <span className={s.choiceBrand}>
                    <CapabilityBrandIcon brand="fal" size={20} />
                    <span className={s.choiceName}>专业生图服务</span>
                  </span>
                  <span className={s.badge}>{specializedProviders.length || 8} 家后端</span>
                </div>
                <p className={s.choiceDesc}>支持 FAL、Krea、OpenRouter、Codex、xAI、DeepInfra、Meta AI、Nous 等服务。</p>
              </button>
            </div>

            {actionError ? <div className={s.feedbackErr} role="alert">{actionError}</div> : null}
            {actionSaved ? <div className={s.feedbackOk}>{actionSaved}</div> : null}

            {channelMode === "custom" ? (
              <div style={{ marginTop: 8 }}>
                <ImageGenPanel
                  config={config}
                  customProviders={customProviders}
                  envVars={envVars ?? {}}
                />
                {savedImageState.backend === IMAGE_GEN_OPENAI && !envVars?.OPENAI_API_KEY?.is_set ? (
                  <div style={{ marginTop: 12 }}>
                    <InlineEnvKeyCard envKey="OPENAI_API_KEY" label="OpenAI API Key" isSet={false} />
                  </div>
                ) : null}
              </div>
            ) : null}

            {channelMode === "toolset" ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 8 }}>
                {imageToolset.isLoading ? (
                  <LoadingState variant="inline" label="正在读取专业生图后端目录…" />
                ) : imageToolset.isError ? (
                  <Alert
                    tone="danger"
                    title="无法读取专业生图后端目录"
                    actions={(
                      <Button type="button" variant="outline" size="sm" onClick={() => void imageToolset.refetch()}>
                        重试
                      </Button>
                    )}
                  >
                    <p>{imageToolset.error instanceof Error ? imageToolset.error.message : "请确认内核已就绪。"}</p>
                  </Alert>
                ) : (
                  <>
                    <div className={s.sectionHeading}>
                      <span>选择专业生图后端（{specializedProviders.length} 家）</span>
                    </div>
                    <div className={s.choiceGrid}>
                      {specializedProviders.map((row) => {
                        const active = Boolean(row.is_active);
                        const brand = resolveCapabilityBrand(row.name, Boolean(row.managed_nous_feature), "image");
                        return (
                          <button
                            key={row.name}
                            type="button"
                            className={s.choiceCard}
                            data-active={active ? "true" : undefined}
                            disabled={toolsetBusy}
                            onClick={() => void handleSelectToolsetProvider(row.name)}
                          >
                            <div className={s.choiceHead}>
                              <span className={s.choiceBrand}>
                                <CapabilityBrandIcon brand={brand} />
                                <span className={s.choiceName} title={row.name}>{row.name}</span>
                              </span>
                              <span className={s.badge} data-tone={row.status === "ready" ? "ok" : undefined}>
                                {imageGenStatusBadge(row)}
                              </span>
                            </div>
                            <p className={s.choiceDesc}>{imageGenProviderNote(row)}</p>
                          </button>
                        );
                      })}
                    </div>

                    {!activeToolsetRow ? (
                      <p className={s.cardSub}>
                        尚未启用任何专业生图后端，请先点击上方一家服务卡片启用，再配置密钥与生图模型。
                      </p>
                    ) : null}

                    {(activeToolsetRow?.env_vars ?? []).map((env) => {
                      const info = envVars?.[env.key];
                      const copy = resolveToolsetEnvCopy(env, info);
                      return (
                        <InlineEnvKeyCard
                          key={env.key}
                          envKey={env.key}
                          label={copy.label}
                          description={copy.description}
                          isSet={Boolean(info?.is_set ?? env.is_set)}
                          redactedValue={info?.redacted_value}
                          url={env.url}
                          toolsetName="image_gen"
                        />
                      );
                    })}

                    {needsNousNotice || (activeToolsetRow?.managed_nous_feature && activeToolsetRow.status !== "ready") ? (
                      <Alert
                        tone="warning"
                        layout="inline"
                        actions={(
                          <Button type="button" variant="solid" tone="accent" size="xs" onClick={() => navigate("/subscriptions")}>
                            前往「模型 → 账号订阅」
                          </Button>
                        )}
                      >
                        <p>所选托管生图服务需要已登录的对应订阅账号。</p>
                      </Alert>
                    ) : null}

                    {modelsQuery.isLoading ? (
                      <LoadingState variant="inline" label="正在读取生图模型目录…" />
                    ) : modelsQuery.data?.has_models && modelsQuery.data.models.length > 0 ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div className={s.cardHead}>
                          <div className={s.cardHeadMeta}>
                            <strong className={s.cardTitle}>
                              {activeToolsetRow?.name} 模型目录（共 {modelsQuery.data.models.length} 款）
                            </strong>
                          </div>
                          {modelsQuery.data.models.length > 6 ? (
                            <Input
                              aria-label="筛选生图模型"
                              placeholder="筛选模型名或特性…"
                              value={modelSearch}
                              onChange={(event) => setModelSearch(event.target.value)}
                              style={{ width: 220 }}
                            />
                          ) : null}
                        </div>
                        <div className={s.scrollBox}>
                          <div className={s.choiceGrid}>
                            {visibleModels.map((model) => {
                              const selected =
                                (modelsQuery.data?.current ?? modelsQuery.data?.default) === model.id;
                              return (
                                <button
                                  key={model.id}
                                  type="button"
                                  className={s.choiceCard}
                                  data-active={selected ? "true" : undefined}
                                  disabled={toolsetBusy}
                                  onClick={() => void handleSelectToolsetModel(model.id, activeToolsetRow?.name ?? "")}
                                >
                                  <div className={s.choiceHead}>
                                    <span className={s.choiceName} title={model.id}>{model.display}</span>
                                    {model.speed ? (
                                      <span className={`${s.badge} ${s.mono}`}>
                                        {formatImageModelSpeed(model.speed)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className={s.choiceDesc}>
                                    {[
                                      model.strengths ? formatImageModelStrengths(model.strengths) : "",
                                      model.price ? formatImageModelPrice(model.price) : "",
                                    ]
                                      .filter(Boolean)
                                      .join(" · ") || model.id}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </section>
        </div>
      )}
    </SectionShell>
  );
}
