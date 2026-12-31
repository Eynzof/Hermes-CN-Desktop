import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ModelBrandIcon, resolveModelBrand } from "@hermes/icons";
import type { OAuthProvider, ProviderProbeResult } from "@hermes/protocol";
import { providerIconBrand } from "@/components/brand/brand-icons";
import { localNetworkPermissionHint } from "@/lib/local-network-hint";
import {
  apiModeBadgeLabel,
  apiModeDisplayName,
  isPromotionActive,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import { getProviderIconUrl } from "@/lib/provider-icons";
import {
  getSubscriptionDisplayMeta,
  isSubscriptionProviderExpired,
} from "@/lib/subscription-providers";
import { useRemoteProviderIcon } from "@/routes/settings-models-helpers";
import s from "@/routes/settings.module.css";

export function SortableProviderPresetCard({
  provider,
  active,
  configured,
  envPending = false,
  current,
  canReorder,
  showPromoBadges = true,
  onSelect,
  onKeyDown,
}: {
  provider: ProviderPreset;
  active: boolean;
  configured: boolean;
  envPending?: boolean;
  current: boolean;
  canReorder: boolean;
  showPromoBadges?: boolean;
  onSelect: (providerId: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>, providerId: string) => void;
}) {
  const {
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: provider.id,
    disabled: !canReorder,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  const badge =
    showPromoBadges && isPromotionActive(provider.promotion)
      ? provider.promotion.badge
      : undefined;
  const protoTag = apiModeBadgeLabel(provider.apiMode);
  const tooltip = [
    `${provider.name} · ${provider.vendor}`,
    provider.isCustom ? provider.vendor : "",
    apiModeDisplayName(provider.apiMode),
    provider.id === "nous"
      ? (configured ? "已登录" : "未登录")
      : (configured ? "已保存密钥" : envPending ? "读取密钥状态中…" : "未设置密钥"),
    canReorder ? "可拖动排序" : "清空搜索后可拖动排序",
  ].filter(Boolean).join(" · ");

  return (
    <div
      ref={setNodeRef}
      style={style}
      id={`provider-${provider.id}`}
      className={s.presetCard}
      data-active={active}
      data-current={current || undefined}
      data-dragging={isDragging ? "true" : undefined}
      role="button"
      tabIndex={0}
      title={tooltip}
      onClick={() => onSelect(provider.id)}
      onKeyDown={(event) => onKeyDown(event, provider.id)}
      {...(canReorder ? listeners : {})}
    >
      <ProviderCardIcon provider={provider} />
      <span className={s.presetCardName}>{provider.name}</span>
      <span className={s.presetCardMeta}>
        {protoTag && (
          <span className={s.presetCardProtoTag} title={apiModeDisplayName(provider.apiMode)}>
            {protoTag}
          </span>
        )}
        {badge && (
          <span className={s.presetCardBadge} data-badge={badge} aria-hidden>
            合作
          </span>
        )}
        {current
          ? <span className={s.presetCardCurrent}>当前</span>
          : configured && <span className={s.presetCardDot} aria-label={provider.id === "nous" ? "已登录" : "已保存密钥"} />}
      </span>
    </div>
  );
}

export function SubscriptionProviderCard({
  provider,
  active,
  current,
  onSelect,
  onKeyDown,
}: {
  provider: OAuthProvider;
  active: boolean;
  current: boolean;
  onSelect: (providerId: string) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>, providerId: string) => void;
}) {
  const display = getSubscriptionDisplayMeta(provider);
  const expired = isSubscriptionProviderExpired(provider);
  const connected = provider.status.logged_in && !expired;
  const statusText = current
    ? "当前默认"
    : connected
      ? "已连接"
      : expired
        ? "已过期"
        : "未登录";
  const accountEmail = provider.status.account_email || provider.status.email;
  const tooltip = [
    `${display.title} · 账号订阅（OAuth）`,
    statusText,
    accountEmail ?? "",
  ].filter(Boolean).join(" · ");

  return (
    <div
      id={`provider-${provider.id}`}
      className={s.presetCard}
      data-active={active}
      data-current={current || undefined}
      data-subscription="true"
      role="button"
      tabIndex={0}
      title={tooltip}
      onClick={() => onSelect(provider.id)}
      onKeyDown={(event) => onKeyDown(event, provider.id)}
    >
      <span className={s.presetCardIcon} aria-hidden>
        <ModelBrandIcon model={display.brandModel} provider={provider.id} size={16} />
      </span>
      <span className={s.presetCardName}>{display.title}</span>
      <span className={s.presetCardMeta}>
        {current ? (
          <span className={s.presetCardCurrent}>当前默认</span>
        ) : connected ? (
          <span className={s.presetCardProtoTag}>已连接</span>
        ) : (
          <span className={s.presetCardProtoTag}>{expired ? "已过期" : "未登录"}</span>
        )}
      </span>
    </div>
  );
}

function providerInitial(provider: ProviderPreset): string {
  const source = provider.name.trim() || provider.id;
  const first = Array.from(source)[0] ?? "?";
  return /[a-z]/.test(first) ? first.toUpperCase() : first;
}

export function ProviderCardIcon({ provider }: { provider: ProviderPreset }) {
  const officialBrand = providerIconBrand(provider.icon);
  const localIconUrl = getProviderIconUrl(provider.icon);
  const remoteIconDataUrl = useRemoteProviderIcon(
    !officialBrand && !localIconUrl ? provider.iconUrl : undefined,
  );
  if (officialBrand) {
    return (
      <span className={s.presetCardIcon} aria-hidden>
        <ModelBrandIcon brand={officialBrand} size={16} />
      </span>
    );
  }
  const iconUrl = localIconUrl ?? remoteIconDataUrl;
  if (iconUrl) {
    return (
      <img
        className={s.presetCardIconImg}
        src={iconUrl}
        alt=""
        aria-hidden
        draggable={false}
      />
    );
  }
  const brand = resolveModelBrand({
    model: provider.models?.[0]?.id,
    provider: provider.id || provider.name,
    baseUrl: provider.baseUrl,
  });
  if (brand !== "unknown") {
    return (
      <span className={s.presetCardIcon} aria-hidden>
        <ModelBrandIcon brand={brand} size={16} />
      </span>
    );
  }
  return (
    <span className={s.presetCardIcon} aria-hidden>
      {providerInitial(provider)}
    </span>
  );
}

export function ProbeResultRow({
  probe,
  baseUrl,
}: {
  probe: { status: "ok" | "error" | "pending"; result?: ProviderProbeResult; message?: string };
  baseUrl?: string;
}) {
  if (probe.status === "pending") return null;
  const result = probe.result;
  if (probe.status === "ok" && result?.ok) {
    return (
      <div className={s.desc} data-testid="models-probe-result" data-status="ok" style={{ marginTop: 8 }}>
        ✓ 连接成功 · 延迟 {result.latency_ms} ms · 可用模型 {result.model_count} 个
      </div>
    );
  }
  const errorText = result?.error || probe.message || "未知错误";
  const kindLabel: Record<string, string> = {
    auth: "API Key 无效或没有权限",
    timeout: "请求超时",
    http: "HTTP 错误",
    network: "网络连接失败",
    unknown: "未知错误",
  };
  const kind = kindLabel[result?.error_kind ?? ""] ?? "请求失败";
  const lanHint = localNetworkPermissionHint(errorText, baseUrl);
  return (
    <div className={s.desc} style={{ marginTop: 8, color: "var(--h-color-danger-fg)" }}>
      ✗ {kind}{result?.status_code ? ` · HTTP ${result.status_code}` : ""}
      {lanHint && <div style={{ marginTop: 4 }}>{lanHint}</div>}
    </div>
  );
}
