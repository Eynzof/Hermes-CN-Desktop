import { useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import { useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { NavArtifactsIcon, NavExternalIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import {
  activeArtifactSelectionAtom,
  useArtifactCapabilities,
  useArtifactDetail,
  useArtifactsList,
  useSessionArtifacts,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { resolvePersistentSessionId, resolveSessionIdAliases } from "@/lib/session-map";
import { sessionProfileOf, useSessionProfilesVersion, wireProfile } from "@/lib/session-profile";
import { ARTIFACT_KIND_LABELS } from "@/components/artifacts/artifact-meta";
import { ArtifactRenderer } from "@/components/artifacts/artifact-renderer";
import s from "@/components/artifacts/artifacts.module.css";

export type RailArtifactScope = "session" | "all";

export interface ArtifactsTabProps {
  /** Active conversation session id (runtime or persistent). */
  sessionId: string;
  /** Optional explicit owner profile of this session; falls back to URL/session registry. */
  profile?: string | null;
}

function extractTaskRouteSessionId(pathname: string): string | null {
  const match = pathname.match(/^\/tasks\/([^/?#]+)/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function sessionMatchesRouteId(routeId: string, sessionId: string): boolean {
  if (routeId === sessionId) return true;
  const sessionAliases = new Set<string>(
    resolveSessionIdAliases(sessionId, { includeExpired: true }),
  );
  return resolveSessionIdAliases(routeId, { includeExpired: true }).some((alias) =>
    sessionAliases.has(alias),
  );
}

function useSessionOwnership(
  sessionId: string,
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

    const recorded = sessionProfileOf(sessionId);
    const routeSessionId = loc ? extractTaskRouteSessionId(loc.pathname) : null;
    const routeProfile = loc
      ? new URLSearchParams(loc.search).get("profile")?.trim() || null
      : null;

    if (routeSessionId) {
      if (sessionMatchesRouteId(routeSessionId, sessionId)) {
        return { ownerProfile: routeProfile || recorded || activeProfile, resolved: true };
      }
      if (recorded) return { ownerProfile: recorded, resolved: true };
      return { ownerProfile: activeProfile, resolved: false };
    }
    return { ownerProfile: recorded || activeProfile, resolved: true };
  }, [activeProfile, explicitProfile, loc, profilesVersion, sessionId]);
}

/**
 * Right-rail `PreviewRail` "产物" Tab.
 *
 * Works in both local and remote connection modes (never gated by
 * `localOnlyPanel`). Coordinates bidirectionally with inline `ArtifactCard`
 * clicks via `activeArtifactSelectionAtom`, supports toggling between
 * current-session artifacts and all artifacts in the library, and links out
 * to `/artifacts`.
 */
export function ArtifactsTab({ sessionId, profile }: ArtifactsTabProps) {
  const navigate = useNavigate();
  const [selection, setSelection] = useAtom(activeArtifactSelectionAtom);
  const [scope, setScope] = useState<RailArtifactScope>("session");
  const persistentSessionId = resolvePersistentSessionId(sessionId) ?? sessionId;
  const { ownerProfile, resolved: ownershipResolved } = useSessionOwnership(
    persistentSessionId,
    profile,
  );
  const capabilities = useArtifactCapabilities(ownerProfile);

  const sessionKey = `${ownerProfile}:${persistentSessionId}`;
  const prevSessionKeyRef = useRef(sessionKey);
  useEffect(() => {
    if (prevSessionKeyRef.current !== sessionKey) {
      prevSessionKeyRef.current = sessionKey;
      setScope("session");
      setSelection(null);
    }
  }, [sessionKey, setSelection]);

  // If the user clicks an inline ArtifactCard in chat while browsing "all",
  // bring focus back to "session" so the clicked card previews immediately.
  const lastInlineDraftIdRef = useRef<string | null>(selection?.inlineDraft?.id ?? null);
  useEffect(() => {
    const nextDraftId = selection?.inlineDraft?.id ?? null;
    if (nextDraftId && nextDraftId !== lastInlineDraftIdRef.current) {
      setScope("session");
    }
    lastInlineDraftIdRef.current = nextDraftId;
  }, [selection?.inlineDraft?.id]);

  const sessionListQuery = useSessionArtifacts(persistentSessionId, {
    enabled: ownershipResolved && capabilities.artifactsSupported,
    profile: ownerProfile,
  });

  const allListQuery = useArtifactsList(
    { limit: 100, profile: ownerProfile },
    { enabled: ownershipResolved && capabilities.artifactsSupported && scope === "all" },
  );

  const sessionItems = useMemo(
    () => sessionListQuery.data?.items ?? [],
    [sessionListQuery.data?.items],
  );
  const allItems = useMemo(
    () => allListQuery.data?.items ?? [],
    [allListQuery.data?.items],
  );

  const activeListQuery = scope === "all" ? allListQuery : sessionListQuery;
  const visibleItems = scope === "all" ? allItems : sessionItems;

  const selectionBelongsToSession =
    !selection?.profile || selection.profile.trim() === ownerProfile;
  const scopedSelection = selectionBelongsToSession ? selection : null;

  // Always honor an explicit `selection.slug` (e.g. clicking an inline
  // `PublishedArtifactCard` or `ArtifactCard`) even before the list query
  // finishes refetching the newly published item. Session switches clear stale
  // selections above, and switching scope back to "session" drops foreign slugs
  // in `handleScopeChange`.
  const matchedPersistedSlug = useMemo(() => {
    if (scopedSelection?.slug) {
      return scopedSelection.slug;
    }

    if (scope === "all") return null;

    const draft = scopedSelection?.inlineDraft;
    if (!draft) return null;
    const match = sessionItems.find(
      (item) => item.title === draft.title && item.kind === draft.kind,
    );
    return match?.slug ?? null;
  }, [scope, scopedSelection, sessionItems]);

  const activeInlineDraft =
    scope === "session" && !matchedPersistedSlug && scopedSelection?.inlineDraft
      ? scopedSelection.inlineDraft
      : null;

  const activeSlug = useMemo(() => {
    if (matchedPersistedSlug) return matchedPersistedSlug;
    if (activeInlineDraft) return null;
    return visibleItems[0]?.slug ?? null;
  }, [activeInlineDraft, matchedPersistedSlug, visibleItems]);

  const detailProfile =
    scopedSelection?.profile?.trim() ||
    activeInlineDraft?.profile?.trim() ||
    ownerProfile;

  const detailQuery = useArtifactDetail(activeSlug, {
    enabled: ownershipResolved && capabilities.artifactsSupported && Boolean(activeSlug),
    profile: detailProfile,
  });

  // When a newly published artifact is clicked before the list query has
  // refetched, trigger a one-shot background refresh so the picker catches up.
  const refetchedSlugKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const slug = scopedSelection?.slug;
    if (!slug || !ownershipResolved || !capabilities.artifactsSupported) return;
    if (visibleItems.some((item) => item.slug === slug)) return;
    const key = `${ownerProfile}:${scope}:${persistentSessionId}:${slug}`;
    if (refetchedSlugKeyRef.current === key) return;
    refetchedSlugKeyRef.current = key;
    void activeListQuery.refetch();
  }, [
    activeListQuery,
    capabilities.artifactsSupported,
    ownerProfile,
    ownershipResolved,
    persistentSessionId,
    scope,
    scopedSelection?.slug,
    visibleItems,
  ]);

  // Keep atom in sync when auto-selecting the first artifact in the active scope.
  useEffect(() => {
    if (!scopedSelection && activeSlug) {
      setSelection({ slug: activeSlug, profile: ownerProfile, view: "preview" });
    }
  }, [activeSlug, ownerProfile, scopedSelection, setSelection]);

  const handleScopeChange = (nextScope: RailArtifactScope) => {
    if (nextScope === scope) return;
    setScope(nextScope);
    if (nextScope === "all") {
      if (scopedSelection?.inlineDraft) {
        setSelection(
          scopedSelection.slug
            ? { slug: scopedSelection.slug, profile: ownerProfile, version: null, view: "preview", inlineDraft: null }
            : null,
        );
      }
      return;
    }
    // Switching back to current session: drop selections that belong to other sessions.
    if (
      scopedSelection?.slug &&
      !scopedSelection.inlineDraft &&
      !sessionItems.some((item) => item.slug === scopedSelection.slug)
    ) {
      setSelection(
        sessionItems[0]
          ? { slug: sessionItems[0].slug, profile: ownerProfile, version: null, view: "preview", inlineDraft: null }
          : null,
      );
    }
  };

  const openLibraryUrl = useMemo(() => {
    const params = new URLSearchParams();
    const targetProfile = wireProfile(detailProfile);
    if (targetProfile) params.set("profile", targetProfile);
    if (activeSlug) params.set("slug", activeSlug);
    const qs = params.toString();
    return qs ? `/artifacts?${qs}` : "/artifacts";
  }, [activeSlug, detailProfile]);

  const focusedFallbackOption =
    activeSlug &&
    detailQuery.data &&
    detailQuery.data.slug === activeSlug &&
    !visibleItems.some((item) => item.slug === activeSlug)
      ? detailQuery.data
      : null;

  const showPicker =
    visibleItems.length > 0 || Boolean(activeInlineDraft) || Boolean(focusedFallbackOption);

  return (
    <div className={s.root} data-testid="preview-rail-artifacts-tab" data-scope={scope}>
      <div className={s.railHeader}>
        <div className={s.railHeaderTop}>
          <div className={s.segmented} role="tablist" aria-label="产物范围切换">
            <button
              type="button"
              role="tab"
              aria-selected={scope === "session"}
              className={s.segBtn}
              data-active={scope === "session" ? "true" : undefined}
              disabled={capabilities.needsKernelUpgrade}
              onClick={() => handleScopeChange("session")}
            >
              当前会话
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "all"}
              className={s.segBtn}
              data-active={scope === "all" ? "true" : undefined}
              disabled={capabilities.needsKernelUpgrade}
              onClick={() => handleScopeChange("all")}
            >
              全部产物
            </button>
          </div>

          <button
            type="button"
            className={s.actionBtn}
            onClick={() => navigate(openLibraryUrl)}
          >
            <NavExternalIcon size={12} aria-hidden="true" />
            在产物库中查看
          </button>
        </div>

        {showPicker ? (
          <div className={s.railHeaderPicker}>
            <select
              className={s.railSelect}
              aria-label={scope === "all" ? "切换全部产物" : "切换当前会话产物"}
              value={activeSlug ?? "__inline__"}
              onChange={(event) => {
                const val = event.target.value;
                if (val === "__inline__") return;
                setSelection({
                  slug: val,
                  profile: ownerProfile,
                  version: null,
                  view: "preview",
                  inlineDraft: null,
                });
              }}
            >
              {activeInlineDraft ? (
                <option value="__inline__">{`[临时] ${activeInlineDraft.title}`}</option>
              ) : null}
              {focusedFallbackOption ? (
                <option value={focusedFallbackOption.slug}>
                  {`[${ARTIFACT_KIND_LABELS[focusedFallbackOption.kind]}] ${focusedFallbackOption.title} (v${focusedFallbackOption.current_version})`}
                </option>
              ) : null}
              {visibleItems.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {`[${ARTIFACT_KIND_LABELS[item.kind]}] ${item.title} (v${item.current_version})`}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {capabilities.needsKernelUpgrade && !activeInlineDraft ? (
        <div className={s.emptyState} data-testid="rail-artifacts-upgrade-notice">
          <NavArtifactsIcon size={24} aria-hidden="true" />
          <div>当前内核版本暂不支持产物资料库，请升级至最新 Hermes CN 内核。</div>
        </div>
      ) : activeInlineDraft ? (
        <ArtifactRenderer
          key={`inline:${detailProfile}:${activeInlineDraft.id}`}
          inlineDraft={activeInlineDraft}
          profile={detailProfile}
          view={scopedSelection?.view ?? "preview"}
          onViewChange={(view) =>
            setSelection((prev) =>
              prev
                ? { ...prev, profile: detailProfile, view }
                : { slug: null, profile: detailProfile, view, inlineDraft: activeInlineDraft },
            )
          }
          showBackToSession={false}
        />
      ) : activeListQuery.isLoading && !activeSlug ? (
        <LoadingState
          variant="block"
          label={scope === "all" ? "正在加载全部产物…" : "正在加载会话产物…"}
        />
      ) : activeListQuery.isError && !activeSlug ? (
        <div className={s.emptyState}>
          <div>
            加载产物列表失败：
            {activeListQuery.error instanceof Error ? activeListQuery.error.message : "未知错误"}
          </div>
        </div>
      ) : !activeSlug ? (
        scope === "all" ? (
          <div className={s.emptyState} data-testid="rail-artifacts-empty-all">
            <NavArtifactsIcon size={24} aria-hidden="true" />
            <div>产物库里还没有已收纳或已发布的产物。</div>
            <div>在对话中生成 HTML 页面、幻灯片、SVG 或长代码后会自动汇集到这里。</div>
          </div>
        ) : (
          <div className={s.emptyState} data-testid="rail-artifacts-empty-session">
            <NavArtifactsIcon size={24} aria-hidden="true" />
            <div>这个对话里还没有已收纳或已发布的产物。</div>
            <div>点击对话中的 HTML / 幻灯片 / SVG / 代码产物卡片即可在此预览。</div>
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => handleScopeChange("all")}
            >
              查看全部产物
            </button>
          </div>
        )
      ) : detailQuery.isLoading ? (
        <LoadingState variant="block" label="正在加载产物详情…" />
      ) : detailQuery.isError ? (
        <div className={s.emptyState}>
          <div>
            加载产物失败：
            {detailQuery.error instanceof Error ? detailQuery.error.message : "未知错误"}
          </div>
        </div>
      ) : detailQuery.data && detailQuery.data.slug === activeSlug ? (
        <ArtifactRenderer
          key={`${detailProfile}:${detailQuery.data.slug}`}
          artifact={detailQuery.data}
          profile={detailProfile}
          version={scopedSelection?.slug === detailQuery.data.slug ? scopedSelection.version : null}
          onVersionChange={(version) =>
            setSelection((prev) => ({
              slug: detailQuery.data.slug,
              profile: detailProfile,
              version,
              view: prev?.view ?? "preview",
            }))
          }
          view={scopedSelection?.slug === detailQuery.data.slug ? scopedSelection.view : "preview"}
          onViewChange={(view) =>
            setSelection((prev) => ({
              slug: detailQuery.data.slug,
              profile: detailProfile,
              version: prev?.version ?? null,
              view,
            }))
          }
          showBackToSession={false}
        />
      ) : null}
    </div>
  );
}
