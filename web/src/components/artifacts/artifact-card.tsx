import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { useInRouterContext, useLocation } from "react-router-dom";
import {
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  DocBundleIcon,
  DocCodeIcon,
  DocHtmlIcon,
  DocImageIcon,
  DocMarkdownIcon,
  DocSlidesIcon,
  DocSvgIcon,
  NavExternalIcon,
} from "@hermes/icons";
import type { ArtifactKind } from "@hermes/protocol";
import {
  createArtifact,
  isHttpNotFoundError,
  type ActiveArtifactSelection,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { resolvePersistentSessionId, resolveSessionIdAliases } from "@/lib/session-map";
import { sessionProfileOf, useSessionProfilesVersion } from "@/lib/session-profile";
import {
  artifactAutoOpenPreferenceAtom,
  isSessionRailManuallyDismissed,
  previewRailDismissedSessionsAtom,
} from "@/stores/preview-rail";
import { ARTIFACT_KIND_LABELS } from "./artifact-meta";
import {
  isAutoOpenRenderableArtifact,
  type DetectedArtifactBlock,
} from "./artifact-detection";
import s from "./artifacts.module.css";

export interface ArtifactChatContextValue {
  /** Persistent session ID for idempotent `source: "auto"` persistence. */
  sessionId?: string;
  sessionTitle?: string;
  /** Immutable owner profile of the session; falls back to URL/session-profile registry. */
  profile?: string | null;
  /** Opens right-rail `PreviewRail` on the `artifacts` tab with the selected artifact. */
  openArtifact: (selection: ActiveArtifactSelection) => void;
}

export function extractTaskRouteSessionId(pathname: string): string | null {
  const match = pathname.match(/^\/tasks\/([^/?#]+)/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function sessionMatchesRouteId(routeId: string, sessionId: string): boolean {
  if (routeId === sessionId) return true;
  const sessionAliases = new Set<string>(
    resolveSessionIdAliases(sessionId, { includeExpired: true }),
  );
  return resolveSessionIdAliases(routeId, { includeExpired: true }).some((alias) =>
    sessionAliases.has(alias),
  );
}

function readWindowRouteLocation(): { pathname: string; search: string } {
  if (typeof window === "undefined") return { pathname: "", search: "" };
  const hash = window.location.hash;
  if (hash.startsWith("#/")) {
    const raw = hash.slice(1);
    const q = raw.indexOf("?");
    return q >= 0
      ? { pathname: raw.slice(0, q), search: raw.slice(q) }
      : { pathname: raw, search: "" };
  }
  return { pathname: window.location.pathname, search: window.location.search };
}

export function useSessionOwnership(
  sessionId: string | undefined,
  explicitProfile?: string | null,
): { ownerProfile: string; resolved: boolean } {
  const profilesVersion = useSessionProfilesVersion();
  const activeProfile = useActiveProfileName();
  const inRouter = useInRouterContext();
  const loc = inRouter ? useLocation() : null;
  return useMemo(() => {
    void profilesVersion;
    const explicit = explicitProfile?.trim();
    if (explicit) return { ownerProfile: explicit, resolved: true };

    const recorded = sessionId ? sessionProfileOf(sessionId) : undefined;
    const routeLoc = loc ?? readWindowRouteLocation();
    const routeSessionId = extractTaskRouteSessionId(routeLoc.pathname);
    const routeProfile = routeLoc.search
      ? new URLSearchParams(routeLoc.search).get("profile")?.trim() || null
      : null;

    if (routeSessionId && sessionId) {
      if (!sessionMatchesRouteId(routeSessionId, sessionId)) {
        // Router URL still points to another session during a one-click session switch:
        // defer queries and auto-POST even if `sessionId` is already cached in the registry
        // (e.g. a shared ID present in both `work` and `default`), until route aligns.
        return { ownerProfile: activeProfile, resolved: false };
      }
      return { ownerProfile: routeProfile || recorded || activeProfile, resolved: true };
    }
    return { ownerProfile: recorded || activeProfile, resolved: true };
  }, [activeProfile, explicitProfile, loc, profilesVersion, sessionId]);
}

export const ArtifactChatContext = createContext<ArtifactChatContextValue | null>(null);

// Module-level deduplication cache keyed by `${sessionId}:${contentHash}`.
// Guarantees each detected chat artifact persists at most once per session
// without spamming `POST /api/artifacts` across re-renders, while still letting
// subsequent clicks jump straight to the persisted slug.
const persistedSlugByKey = new Map<string, string>();
const inFlightPersistKeys = new Set<string>();
const autoOpenedArtifactKeys = new Set<string>();
let artifactsEndpointUnavailable = false;

export function resetArtifactCardPersistenceCacheForTests(): void {
  persistedSlugByKey.clear();
  inFlightPersistKeys.clear();
  autoOpenedArtifactKeys.clear();
  artifactsEndpointUnavailable = false;
}

function IconForKind({ kind }: { kind: ArtifactKind }) {
  switch (kind) {
    case "page":
      return <DocHtmlIcon size={16} aria-hidden="true" />;
    case "slides":
      return <DocSlidesIcon size={16} aria-hidden="true" />;
    case "svg":
      return <DocSvgIcon size={16} aria-hidden="true" />;
    case "markdown":
      return <DocMarkdownIcon size={16} aria-hidden="true" />;
    case "image":
      return <DocImageIcon size={16} aria-hidden="true" />;
    case "files":
      return <DocBundleIcon size={16} aria-hidden="true" />;
    default:
      return <DocCodeIcon size={16} aria-hidden="true" />;
  }
}

export interface ArtifactCardProps {
  artifact: DetectedArtifactBlock;
  streaming?: boolean;
  /** True when the parent Markdown message underwent live streaming in this mount. */
  fromLiveStream?: boolean;
}

/**
 * Compact inline chat card for threshold-exceeding HTML/JSX/Mermaid/SVG/Slides/Code fences.
 *
 * Enforces anti-hijack etiquette: NEVER opens while streaming or on cold history
 * mounts. When a live generation finishes for a renderable page/diagram artifact
 * and the persistent auto-open preference is enabled, expands `PreviewRail` once
 * unless the user manually collapsed the right rail during this session.
 */
export function ArtifactCard({
  artifact,
  streaming = false,
  fromLiveStream = false,
}: ArtifactCardProps) {
  const chatCtx = useContext(ArtifactChatContext);
  const autoOpenEnabled = useAtomValue(artifactAutoOpenPreferenceAtom);
  const dismissedSessions = useAtomValue(previewRailDismissedSessionsAtom);
  const { ownerProfile, resolved: ownershipResolved } = useSessionOwnership(
    chatCtx?.sessionId,
    chatCtx?.profile,
  );
  const [expanded, setExpanded] = useState(false);
  const sawStreamingRef = useRef(Boolean(streaming || artifact.incomplete || fromLiveStream));
  if (streaming || artifact.incomplete || fromLiveStream) {
    sawStreamingRef.current = true;
  }
  const persistKey =
    chatCtx?.sessionId && ownershipResolved
      ? `${ownerProfile}:${chatCtx.sessionId}:${artifact.contentHash}`
      : null;
  const [persistedState, setPersistedState] = useState<{ key: string; slug: string } | null>(null);
  const persistedSlug =
    persistedState && persistedState.key === persistKey
      ? persistedState.slug
      : persistKey
        ? (persistedSlugByKey.get(persistKey) ?? null)
        : null;

  // Silent idempotent auto-persistence after the message finishes streaming.
  useEffect(() => {
    if (streaming || artifact.incomplete || !chatCtx?.sessionId || !ownershipResolved || !persistKey) {
      return;
    }
    if (artifactsEndpointUnavailable) return;

    const existing = persistedSlugByKey.get(persistKey);
    if (existing) {
      if (persistedSlug !== existing) setPersistedState({ key: persistKey, slug: existing });
      return;
    }
    if (inFlightPersistKeys.has(persistKey)) return;

    let cancelled = false;
    inFlightPersistKeys.add(persistKey);

    void createArtifact(
      {
        title: artifact.title,
        kind: artifact.kind,
        source: "auto",
        session_id: chatCtx.sessionId,
        session_title: chatCtx.sessionTitle ?? null,
        profile: ownerProfile,
        entry_file: artifact.entryFile,
        content: artifact.content,
        language:
          artifact.kind === "code" ||
          artifact.language === "jsx" ||
          artifact.language === "tsx" ||
          artifact.language === "mermaid"
            ? artifact.language || null
            : null,
        content_hash: artifact.contentHash,
      },
      ownerProfile,
    )
      .then((detail) => {
        persistedSlugByKey.set(persistKey, detail.slug);
        if (!cancelled) setPersistedState({ key: persistKey, slug: detail.slug });
      })
      .catch((error) => {
        // Older kernels (e.g. cn.13 returning 404) stop issuing redundant POSTs
        // and silently fall back to inline preview without breaking chat UX.
        if (isHttpNotFoundError(error)) {
          artifactsEndpointUnavailable = true;
        }
      })
      .finally(() => {
        inFlightPersistKeys.delete(persistKey);
      });

    return () => {
      cancelled = true;
    };
  }, [
    artifact.content,
    artifact.contentHash,
    artifact.entryFile,
    artifact.incomplete,
    artifact.kind,
    artifact.language,
    artifact.title,
    chatCtx?.sessionId,
    chatCtx?.sessionTitle,
    ownerProfile,
    ownershipResolved,
    persistKey,
    persistedSlug,
    streaming,
  ]);

  const isGenerating = streaming && artifact.incomplete;
  const kindLabel =
    artifact.language === "mermaid"
      ? "Mermaid"
      : artifact.language === "jsx" || artifact.language === "tsx"
        ? artifact.language.toUpperCase()
        : ARTIFACT_KIND_LABELS[artifact.kind];

  const buildSelection = useCallback((): ActiveArtifactSelection => {
    const slug = persistedSlug ?? (persistKey ? persistedSlugByKey.get(persistKey) ?? null : null);
    const persistentSessionId =
      resolvePersistentSessionId(chatCtx?.sessionId) ?? chatCtx?.sessionId ?? null;
    return {
      slug,
      profile: ownerProfile,
      sessionId: persistentSessionId,
      view: artifact.kind === "code" ? "source" : "preview",
      inlineDraft: {
        id: artifact.contentHash,
        title: artifact.title,
        kind: artifact.kind,
        content: artifact.content,
        language: artifact.language || null,
        entryFile: artifact.entryFile,
        sessionId: chatCtx?.sessionId ?? null,
        profile: ownerProfile,
        contentHash: artifact.contentHash,
      },
    };
  }, [
    artifact.content,
    artifact.contentHash,
    artifact.entryFile,
    artifact.kind,
    artifact.language,
    artifact.title,
    chatCtx?.sessionId,
    ownerProfile,
    persistKey,
    persistedSlug,
  ]);

  // Optional auto-open ONLY after a live stream completes for a renderable
  // page/diagram artifact, and NEVER after manual dismissal in this session.
  useEffect(() => {
    if (!chatCtx || !ownershipResolved || streaming || artifact.incomplete) return;
    if (!sawStreamingRef.current) return;
    if (!autoOpenEnabled || !isAutoOpenRenderableArtifact(artifact)) return;
    const rawSessionId = chatCtx.sessionId ?? undefined;
    const persistentSessionId = resolvePersistentSessionId(rawSessionId) ?? rawSessionId ?? null;
    if (
      isSessionRailManuallyDismissed(rawSessionId, dismissedSessions) ||
      isSessionRailManuallyDismissed(persistentSessionId, dismissedSessions)
    ) {
      return;
    }
    const autoKey = `${ownerProfile}:${persistentSessionId ?? "none"}:${artifact.contentHash}`;
    if (autoOpenedArtifactKeys.has(autoKey)) return;
    autoOpenedArtifactKeys.add(autoKey);
    chatCtx.openArtifact(buildSelection());
  }, [
    artifact,
    autoOpenEnabled,
    buildSelection,
    chatCtx,
    dismissedSessions,
    ownerProfile,
    ownershipResolved,
    streaming,
  ]);

  const handleOpenPreview = () => {
    if (!chatCtx) {
      setExpanded((v) => !v);
      return;
    }
    chatCtx.openArtifact(buildSelection());
  };

  return (
    <div
      className={s.inlineCard}
      data-testid="chat-artifact-card"
      data-artifact-kind={artifact.kind}
      data-streaming={isGenerating ? "true" : undefined}
    >
      <div className={s.inlineCardHead}>
        <button
          type="button"
          className={s.inlineCardTrigger}
          onClick={handleOpenPreview}
          aria-label={`打开产物预览：${artifact.title}`}
        >
          <span className={s.inlineCardIcon}>
            <IconForKind kind={artifact.kind} />
          </span>
          <span className={s.inlineCardInfo}>
            <span className={s.inlineCardTitleRow}>
              <span className={s.inlineCardTitle}>{artifact.title}</span>
              <span className={s.assetBadge}>{kindLabel}</span>
              {isGenerating ? <span className={s.assetBadge}>正在生成…</span> : null}
            </span>
            <span className={s.inlineCardMeta}>
              <span>{artifact.entryFile}</span>
              <span>·</span>
              <span>{artifact.lineCount} 行</span>
              <span>·</span>
              <span>{artifact.charCount} 字符</span>
              {persistedSlug ? (
                <>
                  <span>·</span>
                  <span>已收纳</span>
                </>
              ) : null}
            </span>
          </span>
        </button>

        <div className={s.inlineCardActions}>
          {chatCtx ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={handleOpenPreview}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              {artifact.language === "mermaid" ? "画布放大" : "右栏预览"}
            </button>
          ) : null}
          <button
            type="button"
            className={s.actionBtn}
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? (
              <>
                <CtrlChevronUpIcon size={12} aria-hidden="true" />
                收起源码
              </>
            ) : (
              <>
                <CtrlChevronDownIcon size={12} aria-hidden="true" />
                展开源码
              </>
            )}
          </button>
        </div>
      </div>

      {expanded ? (
        <pre className={s.inlineCardSource}>
          <code>{artifact.content}</code>
        </pre>
      ) : null}
    </div>
  );
}
