import { useMemo, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useNavigate } from "react-router-dom";
import type { ToolsetProviderRow } from "@hermes/protocol";
import { Alert, Button, Input, LoadingState } from "@hermes/shared-ui";
import { WebBrowserHubTabs } from "@/components/app-shell/config-hub-tabs";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import { InlineEnvKeyCard, resolveToolsetEnvCopy } from "@/components/settings/toolset-shared";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useToggleToolset, useToolsets } from "@/hooks/use-context-inventory";
import { useEnvVars } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  isPostSetupRunning,
  useRunToolsetPostSetup,
  useSelectToolsetProvider,
  useToolsetConfig,
  useToolsPostSetupStatus,
} from "@/hooks/use-toolset-config";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import s from "@/components/settings/capability-hub.module.css";

function isLocalBrowserRow(row: ToolsetProviderRow): boolean {
  if (row.managed_nous_feature) return false;
  const lower = `${row.name} ${row.badge} ${row.tag}`.toLowerCase();
  if (lower.includes("cloud") || lower.includes("subscription") || lower.includes("nous")) return false;
  return Boolean(row.post_setup) || lower.includes("local") || lower.includes("chromium") || lower.includes("lightpanda");
}

function formatBrowserProviderName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.toLowerCase() === "local chromium") return "本地内置 Chromium";
  return trimmed;
}

function browserStatusBadge(row: ToolsetProviderRow): string {
  if (row.status === "ready") return "已就绪";
  if (row.managed_nous_feature) return "订阅托管";
  const lower = `${row.name} ${row.badge} ${row.tag}`.toLowerCase();
  if (lower.includes("lightpanda")) return "免费 · 免安装 Chromium";
  if (lower.includes("recommended") || lower.includes("local")) return "推荐 · 免费";
  if (lower.includes("paid")) return "云端 · 需密钥";
  return "待配置";
}

function browserRowNote(row: ToolsetProviderRow): string {
  const lower = row.name.toLowerCase();
  if (row.managed_nous_feature) return "通过 Nous 订阅托管云浏览器，无需自备 API Key。";
  if (lower.includes("lightpanda")) return "轻量后台浏览器；速度快，但仅支持文本与网页结构，不支持网页截图。";
  if (lower.includes("local") || lower.includes("chromium")) return "完整支持截图、点击、填表与登录态复用，无需 API Key。";
  if (lower.includes("firecrawl")) return "与联网检索共享同一个 Firecrawl 密钥，免本地安装浏览器。";
  if (lower.includes("browserbase")) return "支持隐身模式、代理与会话保活；需填写 API Key 与 Project ID。";
  if (lower.includes("browser use") || lower.includes("browser-use")) return "Browser Use 托管云浏览器实例。";
  return row.tag || row.badge || "浏览器自动化后端";
}

let nextSetupRunSeq = 0;

export function BrowserSettingsRoute() {
  const profile = useActiveProfileName();
  return <BrowserSettingsRouteInner key={profile} profile={profile} />;
}

function BrowserSettingsRouteInner({ profile }: { profile: string }) {
  const navigate = useNavigate();
  const { data: config, isLoading: configLoading } = useConfig(true, profile);
  const { data: envVars } = useEnvVars();
  const { data: toolsets } = useToolsets(runtime.isBackendReady(), profile);
  const browserToolset = useToolsetConfig("browser", runtime.isBackendReady(), profile);
  const toggleToolset = useToggleToolset(profile);
  const selectProvider = useSelectToolsetProvider("browser", profile);
  const runPostSetup = useRunToolsetPostSetup("browser", profile);
  const patchConfig = usePatchConfig(profile);

  const [setupRunSeq, setSetupRunSeq] = useState(0);
  const watchingSetup = setupRunSeq > 0;
  const [needsNousNotice, setNeedsNousNotice] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSaved, setActionSaved] = useState("");
  const [cdpDraft, setCdpDraft] = useState<string | null>(null);
  const [pendingPreset, setPendingPreset] = useState<{
    providerName: string;
    sourceTitle: string;
  } | null>(null);

  const setupStatus = useToolsPostSetupStatus(watchingSetup, setupRunSeq);
  const setupRunning = isPostSetupRunning(setupStatus.data);

  const browserEnabled = toolsets?.find((item) => item.name === "browser")?.enabled ?? true;
  const providers = useMemo(() => browserToolset.data?.providers ?? [], [browserToolset.data?.providers]);
  const localRows = useMemo(() => providers.filter(isLocalBrowserRow), [providers]);
  const cloudRows = useMemo(() => providers.filter((row) => !isLocalBrowserRow(row)), [providers]);
  const activeRow = providers.find((row) => row.is_active) ?? providers[0];

  const isLightpanda = Boolean(activeRow?.name.toLowerCase().includes("lightpanda"));
  const browserCfg = (config?.browser ?? {}) as Record<string, any>;
  const useRealProfile = Boolean(browserCfg.use_real_profile);
  const realProfileAutoclose = Boolean(browserCfg.real_profile_autoclose);
  const headed = Boolean(browserCfg.headed);
  const allowPrivateUrls = Boolean(browserCfg.allow_private_urls);
  const savedCdpUrl = typeof browserCfg.cdp_url === "string" ? browserCfg.cdp_url : "";
  const effectiveCdp = cdpDraft ?? savedCdpUrl;

  const handleSelect = async (providerName: string) => {
    setActionError("");
    setActionSaved("");
    setNeedsNousNotice(false);
    try {
      const res = await selectProvider.mutateAsync({ provider: providerName });
      if (res.needs_nous_auth) setNeedsNousNotice(true);
      setActionSaved(`已将浏览器后端切换为 ${formatBrowserProviderName(providerName)}`);
    } catch (err) {
      setActionError(formatOperationError(err, "切换浏览器后端"));
    }
  };

  const handlePostSetup = async (key: string) => {
    setActionError("");
    setActionSaved("");
    try {
      await runPostSetup.mutateAsync(key);
      nextSetupRunSeq += 1;
      setSetupRunSeq(nextSetupRunSeq);
    } catch (err) {
      setActionError(formatOperationError(err, "启动安装"));
    }
  };

  const patchBrowserField = async (key: string, value: boolean | string) => {
    setActionError("");
    try {
      await patchConfig.mutateAsync({ browser: { [key]: value } });
      setActionSaved("浏览器参数已保存");
    } catch (err) {
      setActionError(formatOperationError(err, "保存浏览器参数"));
    }
  };

  const renderProviderCard = (row: ToolsetProviderRow) => {
    const active = activeRow?.name === row.name;
    const brand = resolveCapabilityBrand(row.name, Boolean(row.managed_nous_feature), "browser");
    return (
      <button
        key={row.name}
        type="button"
        className={s.choiceCard}
        data-active={active ? "true" : undefined}
        disabled={selectProvider.isPending || browserToolset.isLoading}
        onClick={() => void handleSelect(row.name)}
      >
        <div className={s.choiceHead}>
          <span className={s.choiceBrand}>
            <CapabilityBrandIcon brand={brand} fallback="browser" />
            <span className={s.choiceName} title={row.name}>
              {formatBrowserProviderName(row.name)}
            </span>
          </span>
          <span className={s.badge} data-tone={row.status === "ready" ? "ok" : undefined}>
            {browserStatusBadge(row)}
          </span>
        </div>
        <p className={s.choiceDesc}>{browserRowNote(row)}</p>
      </button>
    );
  };

  const setupLogText = setupStatus.data?.lines?.length
    ? setupStatus.data.lines.join("\n")
    : setupStatus.data?.output || "";

  return (
    <SectionShell
      title="浏览器自动化"
      sub="配置本地浏览器或云端浏览器自动化引擎"
      tabs={<WebBrowserHubTabs active="browser" />}
    >
      {configLoading && browserToolset.isLoading ? (
        <LoadingState variant="page" label="正在加载浏览器配置…" />
      ) : (
        <div className={s.page}>
          <section className={s.card}>
            <div className={s.row}>
              <div className={s.rowText}>
                <div className={s.rowLabel}>
                  <span>启用浏览器自动化</span>
                </div>
                <div className={s.rowSub}>选择本地浏览器或云浏览器引擎，管理运行依赖与本机档案复用。</div>
              </div>
              <div className={s.rowActions}>
                <span
                  className={s.badge}
                  data-tone={browserToolset.isLoading ? undefined : activeRow?.status === "ready" ? "ok" : "warn"}
                >
                  {browserToolset.isLoading
                    ? "正在检测引擎…"
                    : activeRow
                      ? `${formatBrowserProviderName(activeRow.name)} · ${activeRow.status === "ready" ? "就绪" : "待配置"}`
                      : "未选择"}
                </span>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="启用浏览器自动化工具集"
                  data-on={browserEnabled ? "true" : undefined}
                  disabled={toggleToolset.isPending}
                  onClick={() => toggleToolset.mutate({ name: "browser", enabled: !browserEnabled })}
                />
              </div>
            </div>
          </section>

          {browserToolset.isError ? (
            <Alert
              tone="danger"
              title="无法读取浏览器后端目录"
              actions={(
                <Button type="button" variant="outline" size="sm" onClick={() => void browserToolset.refetch()}>
                  重试
                </Button>
              )}
            >
              <p>{browserToolset.error instanceof Error ? browserToolset.error.message : "请确认内核已就绪。"}</p>
            </Alert>
          ) : null}

          {actionError ? <div className={s.feedbackErr} role="alert">{actionError}</div> : null}
          {actionSaved ? <div className={s.feedbackOk}>{actionSaved}</div> : null}

          <PlacementSlot
            slot="browser.cloud"
            requireVerified
            configured={cloudRows.some((row) => row.is_active && row.status === "ready")}
            onApplyPreset={(preset, item) => {
              if (preset.kind !== "browser_toolset") return;
              setActionError("");
              setActionSaved("");
              if (browserToolset.isLoading) {
                setActionError("浏览器引擎仍在检测中，请稍后再试。");
                return;
              }
              const target = providers.find(
                (row) => row.name.toLowerCase() === preset.providerName.toLowerCase(),
              );
              if (target) {
                // Draft-only safety boundary: never commit provider selection automatically.
                setPendingPreset({ providerName: target.name, sourceTitle: item.title });
              } else {
                setActionError(`当前内核未提供推荐的云浏览器通道「${preset.providerName}」。`);
              }
            }}
          />

          {pendingPreset ? (
            <Alert
              tone="info"
              layout="inline"
              data-testid="browser-preset-draft-banner"
              actions={(
                <div className={s.rowActions}>
                  <Button
                    type="button"
                    variant="solid"
                    tone="accent"
                    size="xs"
                    disabled={selectProvider.isPending || browserToolset.isLoading}
                    onClick={() => {
                      const next = pendingPreset;
                      setPendingPreset(null);
                      void handleSelect(next.providerName);
                    }}
                  >
                    确认切换
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setPendingPreset(null)}
                  >
                    取消
                  </Button>
                </div>
              )}
            >
              <p>
                已预选来自「{pendingPreset.sourceTitle}」的推荐方案：将云浏览器通道切换为{" "}
                <strong>{formatBrowserProviderName(pendingPreset.providerName)}</strong>。确认后生效。
              </p>
            </Alert>
          ) : null}

          {browserToolset.isLoading ||
          localRows.length > 0 ||
          cloudRows.length > 0 ||
          activeRow?.post_setup ||
          isLightpanda ||
          needsNousNotice ||
          (activeRow?.env_vars?.length ?? 0) > 0 ? (
            <section className={s.card}>
              {browserToolset.isLoading ? (
                <LoadingState variant="inline" label="正在检测本地与云端浏览器引擎…" />
              ) : (
                <>
                  {localRows.length > 0 ? (
                    <>
                      <h3 className={s.cardTitle}>本地免费方案</h3>
                      <div className={s.choiceGrid2}>{localRows.map(renderProviderCard)}</div>
                    </>
                  ) : null}

                  {cloudRows.length > 0 ? (
                    <>
                      <h3 className={s.cardTitle} style={{ marginTop: 8 }}>云浏览器方案（免本地安装）</h3>
                      <div className={s.choiceGrid2}>{cloudRows.map(renderProviderCard)}</div>
                    </>
                  ) : null}

                  {activeRow?.post_setup ? (
                    <div className={s.inlineKeyBox}>
                      <div className={s.inlineKeyHead}>
                        <div className={s.rowText}>
                          <strong>本地运行依赖</strong>
                          <div className={s.rowSub}>
                            {activeRow.status === "ready"
                              ? "托管浏览器依赖已就绪，可直接执行网页操作。"
                              : "尚未检测到本地托管浏览器依赖，点击右侧按钮自动安装。"}
                          </div>
                        </div>
                        <div className={s.rowActions}>
                          <Button
                            type="button"
                            variant="solid"
                            tone="accent"
                            size="sm"
                            loading={runPostSetup.isPending || setupRunning}
                            disabled={activeRow.status === "ready" || runPostSetup.isPending || setupRunning}
                            onClick={() => void handlePostSetup(activeRow.post_setup!)}
                          >
                            {activeRow.status === "ready" ? "已安装就绪" : setupRunning ? "安装中…" : "一键安装依赖"}
                          </Button>
                          <Button type="button" variant="outline" size="sm" onClick={() => navigate("/env")}>
                            本机环境详情
                          </Button>
                        </div>
                      </div>
                      {watchingSetup && setupLogText ? (
                        <pre className={s.terminalLog}>{setupLogText}</pre>
                      ) : null}
                    </div>
                  ) : null}

                  {isLightpanda ? (
                    <Alert tone="warning" layout="inline">
                      <p>
                        Lightpanda 仅支持文本与 DOM 抓取，<b>不支持网页截图与视觉点击</b>。需要截图或登录交互请改用本地 Chromium 或云浏览器。
                      </p>
                    </Alert>
                  ) : null}

                  {needsNousNotice || (activeRow?.managed_nous_feature && activeRow.status !== "ready") ? (
                    <Alert
                      tone="warning"
                      layout="inline"
                      actions={(
                        <Button type="button" variant="solid" tone="accent" size="xs" onClick={() => navigate("/subscriptions")}>
                          前往「账号订阅」
                        </Button>
                      )}
                    >
                      <p>当前所选 Nous 托管浏览器需要已登录且具备工具额度的 Nous 订阅。</p>
                    </Alert>
                  ) : null}

                  {(activeRow?.env_vars ?? []).map((env) => {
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
                        toolsetName="browser"
                      />
                    );
                  })}
                </>
              )}
            </section>
          ) : null}

          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardHeadMeta}>
                <h3 className={s.cardTitle}>复用本机真实浏览器档案</h3>
                <p className={s.cardSub}>让 Hermes 复用已登录的 Chrome / Edge 档案访问内网或需登录站点。</p>
              </div>
            </div>
            <div>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>使用已有浏览器档案</span>
                  </div>
                  <div className={s.rowSub}>复用本机浏览器 Cookie 与登录态。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="使用已有浏览器档案"
                  data-on={useRealProfile ? "true" : undefined}
                  disabled={configLoading}
                  onClick={() => void patchBrowserField("use_real_profile", !useRealProfile)}
                />
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>自动关闭占用中的原浏览器进程</span>
                  </div>
                  <div className={s.rowSub}>避免因浏览器目录被占用导致启动失败。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="自动关闭占用中的原浏览器进程"
                  data-on={realProfileAutoclose ? "true" : undefined}
                  disabled={configLoading}
                  onClick={() => void patchBrowserField("real_profile_autoclose", !realProfileAutoclose)}
                />
              </div>
            </div>
          </section>

          <details className={s.collapse}>
            <summary className={s.collapseSummary}>
              <span>高级浏览器参数</span>
              <span>展开</span>
            </summary>
            <div className={s.collapseBody}>
              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>显示浏览器窗口</span>
                  </div>
                  <div className={s.rowSub}>开启后可在屏幕上观察浏览器实时操作过程。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="显示浏览器窗口"
                  data-on={headed ? "true" : undefined}
                  disabled={configLoading}
                  onClick={() => void patchBrowserField("headed", !headed)}
                />
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>允许访问私有 / 局域网网址</span>
                  </div>
                  <div className={s.rowSub}>访问 127.0.0.1 或内网测试站点时开启。</div>
                </div>
                <button
                  type="button"
                  className={s.toggle}
                  aria-label="允许访问私有 URL"
                  data-on={allowPrivateUrls ? "true" : undefined}
                  disabled={configLoading}
                  onClick={() => void patchBrowserField("allow_private_urls", !allowPrivateUrls)}
                />
              </div>

              <div className={s.row}>
                <div className={s.rowText}>
                  <div className={s.rowLabel}>
                    <span>远程调试地址（CDP）</span>
                  </div>
                  <div className={s.rowSub}>连接已开启远程调试端口的浏览器（如 http://127.0.0.1:9222）。</div>
                </div>
                <div className={s.rowActions}>
                  <Input
                    aria-label="CDP 远程调试地址"
                    placeholder="http://127.0.0.1:9222"
                    value={effectiveCdp}
                    onChange={(event) => setCdpDraft(event.target.value)}
                    style={{ width: 220 }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    disabled={configLoading || patchConfig.isPending || effectiveCdp === savedCdpUrl}
                    onClick={() =>
                      void patchBrowserField("cdp_url", effectiveCdp.trim()).then(() => setCdpDraft(null))
                    }
                  >
                    保存
                  </Button>
                </div>
              </div>
            </div>
          </details>
        </div>
      )}
    </SectionShell>
  );
}
