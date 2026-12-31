import { useEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useNavigate } from "react-router-dom";
import type { ToolsetProviderRow } from "@hermes/protocol";
import { Alert, Button, Input, LoadingState } from "@hermes/shared-ui";
import { WebBrowserHubTabs } from "@/components/app-shell/config-hub-tabs";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { InlineEnvKeyCard, resolveToolsetEnvCopy } from "@/components/settings/toolset-shared";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useToggleToolset, useToolsets } from "@/hooks/use-context-inventory";
import { useEnvVars } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSelectToolsetProvider, useToolsetConfig } from "@/hooks/use-toolset-config";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

const WEB_PROVIDER_NOTES: Record<string, string> = {
  exa: "语义检索与正文提取，支持高精准网页搜索。",
  tavily: "面向 AI 的网页搜索与正文抽取服务。",
  firecrawl: "完整网页搜索与正文抓取，与云浏览器共享同一密钥。",
  parallel: "高并行网页搜索与正文提取服务。",
  keenable: "面向 AI 应用的独立网页索引与正文抓取。",
  perplexity: "Perplexity 网页搜索接口，支持高质量检索与内容提取。",
  "firecrawl-self-hosted": "自建本地或内网 Firecrawl 实例（如 http://localhost:3002）。",
  "brave-free": "免费层每月 2,000 次搜索；不含正文提取，需搭配其他正文提取服务。",
  brave: "Brave 独立网页索引；不含正文提取，需搭配其他正文提取服务。",
  ddgs: "免费网页搜索，无需 API Key。",
  searxng: "隐私友好的自托管元搜索引擎，填写实例地址即可。",
  "openai-native": "走 OpenAI 原生服务端搜索，需要已登录 ChatGPT / Codex 账号。",
  xai: "通过 Grok 网页检索，支持 xAI 账号或 API Key。",
};

function isKeylessWebRow(row: ToolsetProviderRow): boolean {
  const raw = `${row.name} ${row.badge} ${row.tag}`.toLowerCase();
  return (
    raw.includes("free") ||
    raw.includes("no key") ||
    raw.includes("keyless") ||
    raw.includes("key optional")
  );
}

function formatWebProviderName(row: ToolsetProviderRow): string {
  const raw = row.name.trim();
  const lower = raw.toLowerCase();
  if (row.managed_nous_feature) return "Firecrawl（Nous 托管）";
  if (lower.includes("firecrawl") && lower.includes("self-host")) return "Firecrawl（自托管）";
  const keyless = isKeylessWebRow(row);
  if (lower.startsWith("exa")) return keyless ? "Exa（免费免密钥）" : "Exa（API Key）";
  if (lower.startsWith("tavily")) return keyless ? "Tavily（免费免密钥）" : "Tavily（API Key）";
  if (lower.startsWith("parallel")) return keyless ? "Parallel（免费免密钥）" : "Parallel（API Key）";
  if (lower.startsWith("keenable")) return keyless ? "Keenable（免费免密钥）" : "Keenable（API Key）";
  if (lower.startsWith("brave")) return keyless ? "Brave（免费层）" : "Brave（API Key）";
  if (lower.includes("duckduckgo") || lower === "ddgs") return "DuckDuckGo（免密钥）";
  return raw;
}

function webProviderNote(row: ToolsetProviderRow): string {
  if (row.managed_nous_feature) {
    return "通过 Nous 订阅托管网页搜索与正文提取，无需自备 API Key。";
  }
  const backend = (row.web_backend ?? "").toLowerCase();
  const keyless = isKeylessWebRow(row);
  if (backend === "exa") {
    return keyless
      ? "语义检索与正文提取，无需填写 API Key 即可试用（有频率限制）。"
      : "语义检索与正文提取，填写个人 API Key 可获更高额度与稳定速率。";
  }
  if (backend === "tavily") {
    return keyless
      ? "AI 搜索与正文抽取，免密钥即开即用（适合轻度查询）。"
      : "AI 搜索与正文抽取，填写个人 API Key 享更高额度与稳定并发。";
  }
  if (backend === "parallel") {
    return keyless
      ? "高并行搜索与正文提取，匿名免费试用，无需 API Key。"
      : "高并行搜索与正文提取，填写 API Key 解锁完整配额。";
  }
  if (backend === "keenable") {
    return keyless
      ? "面向 AI 的独立网页索引与正文抓取，无需 API Key 即可免费试用。"
      : "面向 AI 的独立网页索引与正文抓取，填写 API Key 享更高额度与稳定速率。";
  }
  if (backend && WEB_PROVIDER_NOTES[backend]) return WEB_PROVIDER_NOTES[backend];
  const lower = row.name.toLowerCase();
  if (lower.includes("brave")) return WEB_PROVIDER_NOTES["brave-free"];
  if (lower.includes("self-host")) return WEB_PROVIDER_NOTES["firecrawl-self-hosted"];
  if (lower.includes("nous")) return "通过 Nous 订阅托管网页搜索与正文提取。";
  return row.tag || row.badge || "网页检索与正文提取服务";
}

function matchesWebBackend(rowBackend: string | null | undefined, activeBackend: string): boolean {
  if (!rowBackend) return false;
  if (rowBackend === activeBackend) return true;
  if (activeBackend === "brave" && rowBackend === "brave-free") return true;
  if (activeBackend === "brave-free" && rowBackend === "brave") return true;
  return false;
}

export function pickActiveRowForStep(
  rows: ToolsetProviderRow[],
  activeBackend?: string | null,
  viaNous?: boolean,
): ToolsetProviderRow | undefined {
  if (viaNous) {
    const nousRows = rows.filter((row) => row.managed_nous_feature === "web");
    if (nousRows.length === 0) return undefined;
    return (
      nousRows.find((row) => row.is_active) ??
      nousRows.find((row) => row.status === "ready") ??
      nousRows[0]
    );
  }
  if (!activeBackend || activeBackend === "auto") {
    const nonNous = rows.filter((row) => !row.managed_nous_feature);
    return (
      nonNous.find((row) => row.is_active && row.status === "ready") ??
      nonNous.find((row) => row.status === "ready") ??
      nonNous.find((row) => row.is_active)
    );
  }
  const matches = rows.filter(
    (row) => !row.managed_nous_feature && matchesWebBackend(row.web_backend, activeBackend),
  );
  if (matches.length === 0) return undefined;
  return (
    matches.find((row) => row.is_active) ??
    matches.find((row) => row.status === "ready") ??
    matches[0]
  );
}

function capabilityBadge(row: ToolsetProviderRow): string {
  if (row.managed_nous_feature) return "订阅托管";
  const caps = row.capabilities ?? [];
  const hasSearch = caps.includes("search");
  const hasExtract = caps.includes("extract");
  const capPrefix = hasSearch && hasExtract ? "搜+读" : hasSearch ? "仅搜索" : hasExtract ? "仅正文" : "";
  const raw = `${row.badge} ${row.tag}`.toLowerCase();
  let tier = "";
  if (raw.includes("self-host")) tier = "自托管";
  else if (raw.includes("no key") || raw.includes("keyless") || raw.includes("key optional")) tier = "免密钥";
  else if (raw.includes("free")) tier = "免费";
  else if (raw.includes("native") || raw.includes("codex")) tier = "Codex";
  else if (raw.includes("paid")) tier = "需密钥";
  return [capPrefix, tier].filter(Boolean).join(" · ") || "可选";
}

export function WebSearchRoute() {
  const navigate = useNavigate();
  const profile = useActiveProfileName();
  const { data: config, isLoading: configLoading } = useConfig();
  const { data: envVars } = useEnvVars();
  const { data: toolsets } = useToolsets(runtime.isBackendReady(), profile);
  const webToolset = useToolsetConfig("web", runtime.isBackendReady(), profile);
  const toggleToolset = useToggleToolset(profile);
  const selectProvider = useSelectToolsetProvider("web", profile);
  const patchConfig = usePatchConfig(profile);

  const [needsNousNotice, setNeedsNousNotice] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSaved, setActionSaved] = useState("");
  const [charLimitDraft, setCharLimitDraft] = useState<string | null>(null);
  const [pendingPreset, setPendingPreset] = useState<{
    providerName: string;
    capability: "search" | "extract";
    sourceTitle: string;
  } | null>(null);
  const prevProfileRef = useRef(profile);

  useEffect(() => {
    if (prevProfileRef.current === profile) return;
    prevProfileRef.current = profile;
    setNeedsNousNotice(false);
    setActionError("");
    setActionSaved("");
    setCharLimitDraft(null);
    setPendingPreset(null);
  }, [profile]);

  const webEnabled = toolsets?.find((item) => item.name === "web")?.enabled ?? true;
  const matrix = webToolset.data;
  const providers = useMemo(() => matrix?.providers ?? [], [matrix?.providers]);

  const searchProviders = useMemo(
    () => providers.filter((row) => !row.capabilities || row.capabilities.includes("search")),
    [providers],
  );
  const extractProviders = useMemo(
    () => providers.filter((row) => row.capabilities?.includes("extract")),
    [providers],
  );

  const isSearchAuto = !matrix?.search_via_nous && (!matrix?.active_search_backend || matrix.active_search_backend === "auto");
  const isExtractAuto = !matrix?.extract_via_nous && (!matrix?.active_extract_backend || matrix.active_extract_backend === "auto");

  const activeSearchRow = pickActiveRowForStep(
    searchProviders,
    matrix?.active_search_backend,
    matrix?.search_via_nous,
  );
  const activeExtractRow = pickActiveRowForStep(
    extractProviders,
    matrix?.active_extract_backend,
    matrix?.extract_via_nous,
  );

  const searchReady = activeSearchRow?.status === "ready";
  const extractReady = activeExtractRow?.status === "ready";
  const canSyncExtract = Boolean(
    activeSearchRow &&
    activeSearchRow.capabilities?.includes("extract") &&
    activeSearchRow.name !== activeExtractRow?.name,
  );

  const activeEnvItems = useMemo(() => {
    const map = new Map<string, { key: string; prompt?: string; url?: string | null; is_set: boolean }>();
    for (const row of [activeSearchRow, activeExtractRow]) {
      for (const env of row?.env_vars ?? []) {
        const isSet = Boolean(envVars?.[env.key]?.is_set ?? env.is_set);
        map.set(env.key, { key: env.key, prompt: env.prompt, url: env.url, is_set: isSet });
      }
    }
    return Array.from(map.values());
  }, [activeExtractRow, activeSearchRow, envVars]);

  const webCfg = (config?.web ?? {}) as Record<string, any>;
  const keylessFallback = Boolean(webCfg.keyless_fallback);
  const keylessRescue = webCfg.keyless_rescue !== false;
  const cacheEnabled = webCfg.cache_enabled !== false;
  const savedCharLimit = String(webCfg.extract_char_limit ?? 24000);
  const effectiveCharLimit = charLimitDraft ?? savedCharLimit;

  const handleSelect = async (providerName: string, capability: "search" | "extract") => {
    setActionError("");
    setActionSaved("");
    setNeedsNousNotice(false);
    setPendingPreset(null);
    try {
      const res = await selectProvider.mutateAsync({ provider: providerName, capability });
      if (res.needs_nous_auth) setNeedsNousNotice(true);
      const displayLabel = (() => {
        const matched = providers.find((row) => row.name === providerName);
        return matched ? formatWebProviderName(matched) : providerName;
      })();
      setActionSaved(
        capability === "search"
          ? `已将网页搜索切换为 ${displayLabel}`
          : `已将正文提取切换为 ${displayLabel}`,
      );
    } catch (err) {
      setActionError(formatOperationError(err, "切换联网检索后端"));
    }
  };

  const patchWebFlag = async (key: string, value: boolean | number) => {
    setActionError("");
    try {
      await patchConfig.mutateAsync({ web: { [key]: value } });
      setActionSaved("网页高级参数已保存");
    } catch (err) {
      setActionError(formatOperationError(err, "保存网页高级参数"));
    }
  };

  const isLoading = configLoading || webToolset.isLoading;

  return (
    <SectionShell
      title="联网检索"
      sub="配置网页搜索与正文提取通道"
      tabs={<WebBrowserHubTabs active="web" />}
    >
      {isLoading ? (
        <LoadingState variant="page" label="正在加载联网检索配置…" />
      ) : (
        <div className={s.page}>
          <section className={s.card}>
            <div className={s.row}>
              <div className={s.rowText}>
                <div className={s.rowLabel}>
                  <span>启用联网检索</span>
                </div>
                <div className={s.rowSub}>分别选择搜索与正文提取通道，并在当前页完成密钥配置。</div>
              </div>
              <div className={s.rowActions}>
                <span className={s.badge} data-tone={searchReady && extractReady ? "ok" : "warn"}>
                  搜索：{searchReady ? "就绪" : "待配置"} · 正文：{extractReady ? "就绪" : "待配置"}
                </span>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="启用联网检索工具集"
                  data-on={webEnabled ? "true" : undefined}
                  disabled={toggleToolset.isPending}
                  onClick={() => toggleToolset.mutate({ name: "web", enabled: !webEnabled })}
                />
              </div>
            </div>
          </section>

          <section className={s.card} data-testid="web-network-proxy-entry">
            <div className={s.row}>
              <div className={s.rowText}>
                <div className={s.rowLabel}>
                  <span>全局网络代理</span>
                </div>
                <div className={s.rowSub}>
                  联网检索与模型调用共用桌面端全局代理设置，可在连接页面配置代理并测试连通性。
                </div>
              </div>
              <div className={s.rowActions}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => navigate("/connection#network-proxy")}
                >
                  前往网络代理设置
                </Button>
              </div>
            </div>
          </section>

          <PlacementSlot
            slot="web_search.top"
            configured={searchReady && extractReady}
            onApplyPreset={(preset, item) => {
              if (preset.kind === "web_toolset") {
                const target = providers.find(
                  (row) =>
                    row.web_backend?.toLowerCase() === preset.providerName.toLowerCase() ||
                    row.name.toLowerCase() === preset.providerName.toLowerCase(),
                );
                setActionError("");
                setActionSaved("");
                if (target) {
                  // Draft-only safety boundary: never commit PUT /api/tools/toolsets/web/provider
                  // automatically on recommendation click; require explicit user confirmation.
                  setPendingPreset({
                    providerName: target.name,
                    capability: preset.capability,
                    sourceTitle: item.title,
                  });
                } else {
                  setActionError(`当前内核未提供推荐的联网通道「${preset.providerName}」。`);
                }
              }
            }}
          />

          {pendingPreset ? (
            <Alert
              tone="info"
              layout="inline"
              data-testid="web-preset-draft-banner"
              actions={(
                <div className={s.rowActions}>
                  <Button
                    type="button"
                    variant="solid"
                    tone="accent"
                    size="xs"
                    data-testid="web-preset-confirm"
                    disabled={selectProvider.isPending}
                    onClick={() => {
                      const draft = pendingPreset;
                      setPendingPreset(null);
                      void handleSelect(draft.providerName, draft.capability);
                    }}
                  >
                    确认切换并保存
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid="web-preset-cancel"
                    onClick={() => setPendingPreset(null)}
                  >
                    取消
                  </Button>
                </div>
              )}
            >
              <p>
                已预选推荐通道 <strong>{pendingPreset.providerName}</strong>（
                {pendingPreset.capability === "search" ? "网页搜索" : "正文提取"}
                ，来自「{pendingPreset.sourceTitle}」），尚未写入配置。点击「确认切换并保存」生效。
              </p>
            </Alert>
          ) : null}

          {needsNousNotice ? (
            <Alert
              tone="warning"
              layout="inline"
              actions={(
                <Button type="button" variant="solid" tone="accent" size="xs" onClick={() => navigate("/subscriptions")}>
                  前往「账号订阅」
                </Button>
              )}
            >
              <p>所选托管通道需要先登录 Nous 订阅后才能生效。</p>
            </Alert>
          ) : null}

          {webToolset.isError ? (
            <Alert
              tone="danger"
              title="无法读取联网后端目录"
              actions={(
                <Button type="button" variant="outline" size="sm" onClick={() => void webToolset.refetch()}>
                  重试
                </Button>
              )}
            >
              <p>{webToolset.error instanceof Error ? webToolset.error.message : "请确认内核已就绪。"}</p>
            </Alert>
          ) : null}

          {actionError ? <div className={s.feedbackErr} role="alert">{actionError}</div> : null}
          {actionSaved ? <div className={s.feedbackOk}>{actionSaved}</div> : null}

          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>1. 网页搜索（Search）</h3>
                <p className={s.cardSub}>
                  共 {searchProviders.length} 个可选通道；标有「搜+读」的后端可同时提供正文提取。
                </p>
              </div>
              <div className={s.rowActions}>
                {canSyncExtract && activeSearchRow ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={selectProvider.isPending}
                    onClick={() => void handleSelect(activeSearchRow.name, "extract")}
                  >
                    正文同步用 {formatWebProviderName(activeSearchRow)}
                  </Button>
                ) : null}
                <span className={s.badge} data-tone={searchReady ? "ok" : "warn"}>
                  {activeSearchRow
                    ? (isSearchAuto
                        ? `${formatWebProviderName(activeSearchRow)}（自动）`
                        : formatWebProviderName(activeSearchRow))
                    : "未选择"}
                </span>
              </div>
            </div>
            <div className={s.choiceGrid}>
              {searchProviders.map((row) => {
                const active = activeSearchRow?.name === row.name;
                const brand = resolveCapabilityBrand(row.web_backend || row.name, Boolean(row.managed_nous_feature), "web");
                return (
                  <button
                    key={`search-${row.name}`}
                    type="button"
                    className={s.choiceCard}
                    data-active={active ? "true" : undefined}
                    disabled={selectProvider.isPending}
                    onClick={() => void handleSelect(row.name, "search")}
                  >
                    <div className={s.choiceHead}>
                      <span className={s.choiceBrand}>
                        <CapabilityBrandIcon brand={brand} fallback="network" />
                        <span className={s.choiceName} title={row.name}>{formatWebProviderName(row)}</span>
                      </span>
                      <span className={s.badge} data-tone={row.status === "ready" ? "ok" : undefined}>
                        {capabilityBadge(row)}
                      </span>
                    </div>
                    <p className={s.choiceDesc}>{webProviderNote(row)}</p>
                  </button>
                );
              })}
            </div>
          </section>

          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>2. 正文提取（Extract）</h3>
                <p className={s.cardSub}>
                  仅列出支持正文提取的 {extractProviders.length} 个通道；仅搜索后端（Brave / ddgs / SearXNG 等）不会混入此列表。
                </p>
              </div>
              <span className={s.badge} data-tone={extractReady ? "ok" : "warn"}>
                {activeExtractRow
                  ? (isExtractAuto
                      ? `${formatWebProviderName(activeExtractRow)}（自动）`
                      : formatWebProviderName(activeExtractRow))
                  : (keylessFallback ? "免密钥兜底" : "未配置")}
              </span>
            </div>
            <div className={s.choiceGrid}>
              {extractProviders.map((row) => {
                const active = activeExtractRow?.name === row.name;
                const brand = resolveCapabilityBrand(row.web_backend || row.name, Boolean(row.managed_nous_feature), "web");
                return (
                  <button
                    key={`extract-${row.name}`}
                    type="button"
                    className={s.choiceCard}
                    data-active={active ? "true" : undefined}
                    disabled={selectProvider.isPending}
                    onClick={() => void handleSelect(row.name, "extract")}
                  >
                    <div className={s.choiceHead}>
                      <span className={s.choiceBrand}>
                        <CapabilityBrandIcon brand={brand} fallback="network" />
                        <span className={s.choiceName} title={row.name}>{formatWebProviderName(row)}</span>
                      </span>
                      <span className={s.badge} data-tone={row.status === "ready" ? "ok" : undefined}>
                        {capabilityBadge(row)}
                      </span>
                    </div>
                    <p className={s.choiceDesc}>{webProviderNote(row)}</p>
                  </button>
                );
              })}
            </div>
          </section>

          {activeEnvItems.length > 0 ? (
            <section className={s.card}>
              <div className={s.cardHead}>
                <div className={s.cardHeadMeta}>
                  <h3 className={s.cardTitle}>当前通道所需凭证</h3>
                  <p className={s.cardSub}>密钥保存在当前档案中，保存后立即生效。</p>
                </div>
              </div>
              {activeEnvItems.map((env) => {
                const info = envVars?.[env.key];
                const copy = resolveToolsetEnvCopy(env, info);
                return (
                  <InlineEnvKeyCard
                    key={env.key}
                    envKey={env.key}
                    label={copy.label}
                    description={copy.description}
                    isSet={env.is_set}
                    redactedValue={info?.redacted_value}
                    url={env.url}
                    toolsetName="web"
                  />
                );
              })}
            </section>
          ) : null}

          <details className={s.collapse}>
            <summary className={s.collapseSummary}>
              <span>高级网页参数</span>
              <span>展开</span>
            </summary>
            <div className={s.collapseBody}>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>启用免密钥备用通道</span>
                  </div>
                  <div className={s.rowSub}>未配置付费 API Key 时允许走免密钥搜索或正文提取通道。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="启用免密钥备用通道"
                  data-on={keylessFallback ? "true" : undefined}
                  onClick={() => void patchWebFlag("keyless_fallback", !keylessFallback)}
                />
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>调用失败时尝试免密钥通道</span>
                  </div>
                  <div className={s.rowSub}>主通道限速或报错时自动兜底重试。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="调用失败时尝试免密钥通道"
                  data-on={keylessRescue ? "true" : undefined}
                  onClick={() => void patchWebFlag("keyless_rescue", !keylessRescue)}
                />
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>每页正文提取字符上限</span>
                  </div>
                  <div className={s.rowSub}>单次正文提取返回给模型的最大字符数。</div>
                </div>
                <div className={s.rowActions}>
                  <Input
                    type="number"
                    min={2000}
                    max={200000}
                    aria-label="每页正文提取字符上限"
                    value={effectiveCharLimit}
                    onChange={(event) => setCharLimitDraft(event.target.value)}
                    style={{ width: 120 }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={patchConfig.isPending || effectiveCharLimit === savedCharLimit}
                    onClick={() => {
                      const num = Number(effectiveCharLimit);
                      if (!Number.isFinite(num) || num < 2000) {
                        setActionError("正文提取字符上限不能小于 2000。");
                        return;
                      }
                      void patchWebFlag("extract_char_limit", Math.trunc(num)).then(() =>
                        setCharLimitDraft(null),
                      );
                    }}
                  >
                    保存
                  </Button>
                </div>
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>启用网页缓存</span>
                  </div>
                  <div className={s.rowSub}>减少重复抓取相同链接的耗时与额度消耗。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="启用网页缓存"
                  data-on={cacheEnabled ? "true" : undefined}
                  onClick={() => void patchWebFlag("cache_enabled", !cacheEnabled)}
                />
              </div>
            </div>
          </details>
        </div>
      )}
    </SectionShell>
  );
}
