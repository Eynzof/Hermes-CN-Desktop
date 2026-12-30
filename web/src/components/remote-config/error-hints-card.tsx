import { useCallback, useMemo } from "react";
import { useAtomValue } from "jotai";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { CtrlArrowRightIcon, NavExternalIcon, SysInfoIcon } from "@hermes/icons";
import {
  ALLOWED_REMOTE_INTERNAL_ROUTES,
  isPublicHttpsUrl,
  type RemoteErrorHintEntry,
} from "@hermes/protocol";
import { Button } from "@hermes/shared-ui";
import { matchRemoteErrorHints, type RemoteErrorContext } from "@/lib/error-hints";
import { openExternalUrl } from "@/lib/external-links";
import {
  isCommunityFeaturesEnabled,
  remoteConfigExtensionsAtom,
} from "@/lib/remote-config";
import s from "./error-hints-card.module.css";

const ALLOWED_ROUTE_SET: ReadonlySet<string> = new Set(ALLOWED_REMOTE_INTERNAL_ROUTES);

export function extractHttpStatusCode(message?: string | null): number | null {
  if (!message) return null;
  const trimmed = message.trim();
  if (!trimmed) return null;

  const leading = /^([45]\d{2})(?=$|[\s:),.\]-])/.exec(trimmed);
  if (leading) return Number(leading[1]);

  const labeled =
    /(?:^|[\s:([{-])(?:http(?:\s+status)?|status(?:\s*_?\s*code)?|error(?:\s+code)?|code)\s*[:=#]?\s*([45]\d{2})(?=$|[\s:),.\]-])/i.exec(
      trimmed,
    );
  if (labeled) return Number(labeled[1]);

  return null;
}

export function inferRemoteErrorSource(message?: string | null): RemoteErrorContext["source"] {
  const text = (message ?? "").toLowerCase();
  if (/\bmcp\b|model context protocol/.test(text)) return "mcp";
  if (
    /\b(?:feishu|lark|dingtalk|wecom|telegram|discord|slack|whatsapp|weixin)\b|飞书|钉钉|企微|企业微信/.test(
      text,
    )
  ) {
    return "im";
  }
  // HTTP 502 Bad Gateway / 504 Gateway Timeout come from upstream provider/proxy responses,
  // not local runtime gateway faults.
  const withoutHttpGatewayPhrases = text.replace(/\b(?:bad\s+gateway|gateway\s+time-?out)\b/g, "");
  if (
    /\b(?:websocket|session store|sqlite)\b|database is locked|disk full|\blocal\s+gateway\b|\bgateway\b.*(?:disconnect|clos|not connected|connection failed|unreachable|restart|is running)|连接已断开|内核|网关/.test(
      withoutHttpGatewayPhrases,
    )
  ) {
    return "runtime";
  }
  return "provider";
}

export interface ErrorHintsCardProps {
  source: RemoteErrorContext["source"];
  statusCode?: number | null;
  message?: string | null;
  /** Maximum number of matched hints to render (defaults to 2). */
  maxHints?: number;
  /** Optional custom route navigator. */
  onNavigate?: (target: string) => void;
  /** Optional timestamp override for deterministic expiry tests. */
  now?: number;
  className?: string;
}

function RouterAwareErrorHintsCard(props: ErrorHintsCardProps) {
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
  return <ErrorHintsCardInner {...props} onNavigate={handleNavigate} />;
}

function ErrorHintsCardInner({
  source,
  statusCode,
  message,
  maxHints = 2,
  onNavigate,
  now,
  className,
}: ErrorHintsCardProps) {
  const extensions = useAtomValue(remoteConfigExtensionsAtom);

  const hints = useMemo<RemoteErrorHintEntry[]>(() => {
    if (!isCommunityFeaturesEnabled() || !extensions?.verified || !extensions.errorHints) {
      return [];
    }
    const resolvedStatus = statusCode ?? extractHttpStatusCode(message);
    const matched = matchRemoteErrorHints({
      source,
      statusCode: resolvedStatus,
      message,
      now,
    });
    return matched.slice(0, Math.max(1, maxHints));
  }, [extensions, maxHints, message, now, source, statusCode]);

  if (hints.length === 0) return null;

  const handleRoute = (target: string) => {
    if (!ALLOWED_ROUTE_SET.has(target)) return;
    if (onNavigate) {
      onNavigate(target);
    } else if (typeof window !== "undefined") {
      window.location.hash = `#${target}`;
    }
  };

  return (
    <div
      className={className ? `${s.root} ${className}` : s.root}
      data-testid="error-hints-card"
      data-source={source}
    >
      {hints.map((hint) => {
        const routeAction =
          hint.routeAction && ALLOWED_ROUTE_SET.has(hint.routeAction.target)
            ? hint.routeAction
            : undefined;
        const safeLinks = (hint.links ?? []).filter((link) => isPublicHttpsUrl(link.url));
        const hasActions = Boolean(routeAction || safeLinks.length > 0);

        return (
          <section
            key={hint.id}
            className={s.card}
            data-testid={`error-hint-${hint.id}`}
            aria-label={`排查建议：${hint.title}`}
          >
            <div className={s.head}>
              <SysInfoIcon size={16} className={s.icon} aria-hidden="true" />
              <span className={s.eyebrow}>排查建议</span>
              <strong className={s.title}>{hint.title}</strong>
            </div>
            <ol className={s.steps}>
              {hint.steps.map((step, index) => (
                <li key={`${hint.id}-step-${index}`}>{step}</li>
              ))}
            </ol>
            {hasActions ? (
              <div className={s.actions}>
                {routeAction ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    trailingIcon={<CtrlArrowRightIcon size={12} />}
                    onClick={() => handleRoute(routeAction.target)}
                  >
                    {routeAction.label}
                  </Button>
                ) : null}
                {safeLinks.map((link) => (
                  <Button
                    key={`${hint.id}-link-${link.url}`}
                    type="button"
                    variant="ghost"
                    size="xs"
                    trailingIcon={<NavExternalIcon size={12} />}
                    onClick={() => void openExternalUrl(link.url)}
                  >
                    {link.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/**
 * Dynamic verified Chinese troubleshooting guidance card (`ErrorHintsCard`).
 * Strictly plain text, fail-closed when unverified or on Enterprise/Pure builds,
 * and safe inside or outside React Router contexts.
 */
export function ErrorHintsCard(props: ErrorHintsCardProps) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterAwareErrorHintsCard {...props} />;
  }
  return <ErrorHintsCardInner {...props} />;
}
