import { useCallback, useMemo } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { CtrlCloseIcon, NavExternalIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import type {
  RecommendationSlotId,
  RemotePlacementAction,
  RemotePlacementItem,
  RemotePlacementPreset,
} from "@hermes/protocol";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import { detectClientAnnouncementPlatform } from "@/lib/announcements-feed";
import { DESKTOP_VERSION } from "@/lib/build-info";
import { openExternalUrl } from "@/lib/external-links";
import {
  dismissedRecommendationsAtom,
  hideCommunityRecommendationsAtom,
  selectPlacementForSlot,
} from "@/lib/recommendations";
import {
  remoteConfigRecommendationsAtom,
  resolveRemoteConfigChannel,
} from "@/lib/remote-config";
import { reportPromoClick } from "@/lib/telemetry";
import s from "./placement-slot.module.css";

export interface PlacementSlotProps {
  slot: RecommendationSlotId;
  /** Whether this capability is already configured (evaluated by `onlyWhenUnconfigured`). */
  configured?: boolean;
  /** Optional Core version override (defaults to `window.__HERMES_RUNTIME__.kernelVersion`). */
  coreVersion?: string | null;
  /** Optional platform+arch override (defaults to `detectClientAnnouncementPlatform()`). */
  platform?: string | null;
  /** Safe draft-only handler for `apply_preset` actions (NEVER auto-submits or writes `.env`). */
  onApplyPreset?: (preset: RemotePlacementPreset, item: RemotePlacementItem) => void;
  /** Optional custom route navigator. */
  onNavigate?: (target: string) => void;
  /** Compact variant suitable for sidebars/banners like `models.header_banner`. */
  variant?: "card" | "compact";
  className?: string;
}

function defaultBadgeLabel(badge: RemotePlacementItem["badge"]): string | undefined {
  switch (badge) {
    case "partner":
      return "社区生态伙伴";
    case "community_pick":
      return "社区推荐";
    case "recommended":
      return "推荐";
    case "official":
      return "官方";
    default:
      return undefined;
  }
}

function fallbackIconDomain(slot: RecommendationSlotId): "web" | "browser" | "voice" {
  if (slot.startsWith("voice.")) return "voice";
  if (slot.startsWith("browser.")) return "browser";
  return "web";
}

function RouterAwarePlacementSlot(props: PlacementSlotProps) {
  const navigate = useNavigate();
  const handleNavigate = useCallback(
    (target: string) => {
      if (props.onNavigate) {
        props.onNavigate(target);
      } else {
        navigate(target);
      }
    },
    [navigate, props.onNavigate],
  );
  return <PlacementSlotInner {...props} onNavigate={handleNavigate} />;
}

function PlacementSlotInner({
  slot,
  configured = false,
  coreVersion,
  platform: platformOverride,
  onApplyPreset,
  onNavigate,
  variant = "card",
  className,
}: PlacementSlotProps) {
  const { feed, verified } = useAtomValue(remoteConfigRecommendationsAtom);
  const [hideAll, setHideAll] = useAtom(hideCommunityRecommendationsAtom);
  const [dismissed, dismissItem] = useAtom(dismissedRecommendationsAtom);

  const resolvedCoreVersion =
    coreVersion !== undefined
      ? coreVersion
      : typeof window !== "undefined"
        ? window.__HERMES_RUNTIME__?.kernelVersion ?? null
        : null;

  const platform = useMemo(
    () => (platformOverride !== undefined ? platformOverride : detectClientAnnouncementPlatform()),
    [platformOverride],
  );
  const channel = useMemo(() => resolveRemoteConfigChannel(), []);

  const item = useMemo(
    () =>
      selectPlacementForSlot(feed.placements, slot, {
        hideAll,
        configured,
        appVersion: DESKTOP_VERSION,
        coreVersion: resolvedCoreVersion,
        platform,
        channel,
        dismissed,
        allowApplyPreset: verified,
      }),
    [channel, configured, dismissed, feed.placements, hideAll, platform, resolvedCoreVersion, slot, verified],
  );

  if (!item) return null;

  const badgeText = item.badgeLabel || defaultBadgeLabel(item.badge);
  const iconDomain = fallbackIconDomain(slot);
  const resolvedBrand = item.icon
    ? resolveCapabilityBrand(item.icon, false, iconDomain)
    : "generic";
  const showIcon = Boolean(item.icon) && resolvedBrand !== "generic";

  const triggerAction = (action: RemotePlacementAction) => {
    if (action.type === "external_link") {
      reportPromoClick(item.vendorId);
      void openExternalUrl(action.url);
      return;
    }
    if (action.type === "route") {
      if (onNavigate) {
        onNavigate(action.target);
      } else if (typeof window !== "undefined") {
        window.location.hash = `#${action.target}`;
      }
      return;
    }
    if (action.type === "apply_preset") {
      // Safety boundary: `apply_preset` ONLY delegates to the page's draft-only callback.
      // It never commits config or writes `.env` automatically.
      onApplyPreset?.(action.preset, item);
    }
  };

  const renderActionButton = (action: RemotePlacementAction, isPrimary: boolean) => {
    if (action.type === "apply_preset" && !onApplyPreset) return null;
    const isExternal = action.type === "external_link";
    return (
      <Button
        key={`${action.type}:${action.label}`}
        type="button"
        variant={isPrimary && action.type === "apply_preset" ? "solid" : "outline"}
        tone={isPrimary && action.type === "apply_preset" ? "accent" : "neutral"}
        size={variant === "compact" ? "xs" : "sm"}
        trailingIcon={isExternal ? <NavExternalIcon size={12} /> : undefined}
        onClick={() => triggerAction(action)}
      >
        {action.label}
      </Button>
    );
  };

  return (
    <section
      className={className ? `${s.card} ${className}` : s.card}
      data-slot={slot}
      data-placement-id={item.id}
      data-variant={variant}
      data-testid={`placement-slot-${slot}`}
      aria-label={`${item.title} 社区推荐`}
    >
      <button
        type="button"
        className={s.dismissButton}
        aria-label="隐藏这条推荐"
        title="隐藏这条推荐"
        data-testid={`placement-dismiss-${item.id}`}
        onClick={() => dismissItem({ id: item.id, revision: item.revision })}
      >
        <CtrlCloseIcon size={12} aria-hidden="true" />
      </button>

      <div className={s.body}>
        <div className={s.main}>
          {showIcon ? (
            <CapabilityBrandIcon
              brand={resolvedBrand}
              fallback={iconDomain === "voice" ? "voice" : iconDomain === "browser" ? "browser" : "network"}
              size={variant === "compact" ? 20 : 24}
            />
          ) : null}
          <div className={s.meta}>
            <div className={s.head}>
              <strong className={s.title}>{item.title}</strong>
              {badgeText ? <span className={s.badge}>{badgeText}</span> : null}
              {item.domainLabel ? <span className={s.domain}>{item.domainLabel}</span> : null}
            </div>
            <p className={s.summary}>{item.summary}</p>
          </div>
        </div>

        <div className={s.actions}>
          {renderActionButton(item.primaryAction, true)}
          {item.secondaryAction ? renderActionButton(item.secondaryAction, false) : null}
        </div>
      </div>

      <div className={s.footer}>
        <button
          type="button"
          className={s.hideAllButton}
          data-testid={`placement-hide-all-${slot}`}
          onClick={() => setHideAll(true)}
        >
          关闭所有社区推荐
        </button>
      </div>
    </section>
  );
}

/**
 * Dismissible capability recommendation slot (`<PlacementSlot />`).
 * Safe to render inside or outside React Router / TanStack Query contexts.
 */
export function PlacementSlot(props: PlacementSlotProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterAwarePlacementSlot {...props} />;
  }
  return <PlacementSlotInner {...props} />;
}
