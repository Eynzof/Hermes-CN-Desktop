import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { ToolsetProviderRow } from "@hermes/protocol";
import { Alert, Button, Input, LoadingState } from "@hermes/shared-ui";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { InlineEnvKeyCard } from "@/components/settings/toolset-shared";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useToggleToolset, useToolsets } from "@/hooks/use-context-inventory";
import { useEnvVars } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSelectToolsetProvider, useToolsetConfig } from "@/hooks/use-toolset-config";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

const WEB_PROVIDER_NOTES: Record<string, string> = {
  exa: "语义检索 + 原文提取；提供匿名免费额度，填写 EXA_API_KEY 可解除限速。",
  tavily: "AI 搜索与正文抽取；选定后支持免 Key，填写 TAVILY_API_KEY 提额。",
  firecrawl: "完整搜索与网页抓取；与云浏览器共享 FIRECRAWL_API_KEY。",
  parallel: "高并行搜索与网页提取，提供匿名免费层与 SDK 密钥层。",
  keenable: "面向 AI 应用的独立网页索引与正文抓取。",
  perplexity: "Perplexity Search API，支持高质量网页检索与内容提取。",
  "firecrawl-self-hosted": "自建 Docker Firecrawl 实例（如 http://localhost:3002）。",
  "brave-free": "免费层每月 2,000 次搜索；不含正文提取，需搭配其他正文后端。",
  brave: "Brave Search API 独立索引；不含正文提取，需搭配其他正文后端。",
  ddgs: "通过 ddgs Python 包免费搜索，无需 API Key。",
  searxng: "隐私友好的自托管元搜索引擎，填写实例 URL 即可。",
  "openai-native": "走 Codex Responses 原生服务端搜索，需要已登录 ChatGPT / Codex。",
  xai: "通过 Grok 代理式网页检索，支持 xAI OAuth 或 XAI_API_KEY。",
};

function webProviderNote(row: ToolsetProviderRow): string {
  if (row.managed_nous_feature) {
    return "走 Nous 工具网关托管 Firecrawl，免自备 Key（需登录 Nous 订阅）。";
  }
  const backend = (row.web_backend ?? "").toLowerCase();
  if (backend && WEB_PROVIDER_NOTES[backend]) return WEB_PROVIDER_NOTES[backend];
  const lower = row.name.toLowerCase();
  if (lower.includes("brave")) return WEB_PROVIDER_NOTES["brave-free"];
  if (lower.includes("self-host")) return WEB_PROVIDER_NOTES["firecrawl-self-hosted"];
  if (lower.includes("nous")) return "走 Nous 工具网关托管网页搜索与正文提取。";
  return row.tag || row.badge || "网页检索与抓取后端";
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
  else if (raw.includes("no key") || raw.includes("keyless") || raw.includes("key optional")) tier = "免Key";
  else if (raw.includes("free")) tier = "免费";
  else if (raw.includes("native") || raw.includes("codex")) tier = "Codex";
  else if (raw.includes("paid")) tier = "需Key";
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
    const map = new Map<string, { key: string; prompt?: string; url?: string | null; isSet: boolean }>();
    for (const row of [activeSearchRow, activeExtractRow]) {
      for (const env of row?.env_vars ?? []) {
        const isSet = Boolean(envVars?.[env.key]?.is_set ?? env.is_set);
        map.set(env.key, { key: env.key, prompt: env.prompt, url: env.url, isSet });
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
      setActionSaved(
        capability === "search"
          ? `已将网页搜索切换为 ${providerName}`
          : `已将正文提取切换为 ${providerName}`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "切换后端失败");
    }
  };

  const patchWebFlag = async (key: string, value: boolean | number) => {
    setActionError("");
    try {
      await patchConfig.mutateAsync({ web: { [key]: value } });
      setActionSaved("网页高级参数已保存");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "保存失败");
    }
  };

  const isLoading = configLoading || webToolset.isLoading;

  return (
    <SectionShell
      title="联网检索"
      sub="配置网页搜索与正文提取通道"
    >
      {isLoading ? (
        <LoadingState variant="page" label="正在加载联网检索配置…" />
      ) : (
        <div className={s.page}>
          <section className={s.card}>
            <div className={s.row}>
              <div className={s.rowText}>
                <div className={s.rowLabel}>
                  <span>启用联网检索工具集</span>
                  <code className={s.mono}>web</code>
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
                  前往「模型 → 账号订阅」
                </Button>
              )}
            >
              <p>所选托管通道需要登录 Nous 订阅（<code>needs_nous_auth</code>）后方可生效。</p>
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
                    正文同步用 {activeSearchRow.name}
                  </Button>
                ) : null}
                <span className={s.badge} data-tone={searchReady ? "ok" : "warn"}>
                  {activeSearchRow
                    ? (isSearchAuto ? `${activeSearchRow.name}（自动）` : activeSearchRow.name)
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
                        <span className={s.choiceName} title={row.name}>{row.name}</span>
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
                  ? (isExtractAuto ? `${activeExtractRow.name}（自动）` : activeExtractRow.name)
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
                        <span className={s.choiceName} title={row.name}>{row.name}</span>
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
                  <p className={s.cardSub}>保存在当前档案的 <code>.env</code> 文件中，保存后立即同步能力状态。</p>
                </div>
              </div>
              {activeEnvItems.map((env) => (
                <InlineEnvKeyCard
                  key={env.key}
                  envKey={env.key}
                  label={env.prompt}
                  isSet={env.isSet}
                  redactedValue={envVars?.[env.key]?.redacted_value}
                  url={env.url}
                  toolsetName="web"
                />
              ))}
            </section>
          ) : null}

          <details className={s.collapse}>
            <summary className={s.collapseSummary}>
              <span>高级网页参数（免密钥通道 / 正文字符上限 / 缓存策略）</span>
              <span>展开</span>
            </summary>
            <div className={s.collapseBody}>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>启用免密钥备用通道</span>
                    <code className={s.mono}>web.keyless_fallback</code>
                  </div>
                  <div className={s.rowSub}>未配置付费 API Key 时允许走免密钥搜索/提取通道。</div>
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
                    <code className={s.mono}>web.keyless_rescue</code>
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
                    <code className={s.mono}>web.extract_char_limit</code>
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
                    <code className={s.mono}>web.cache_enabled</code>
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
