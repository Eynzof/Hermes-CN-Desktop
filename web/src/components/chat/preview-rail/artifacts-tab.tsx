import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { DocCodeIcon, NavArtifactsIcon, NavExternalIcon, UiEyeIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import {
  activeArtifactSelectionAtom,
  useArtifactCapabilities,
  useArtifactContent,
  useArtifactDetail,
  useArtifactsList,
  useSessionArtifacts,
  type ActiveArtifactSelection,
} from "@/hooks/use-artifacts";
import { artifactAutoOpenPreferenceAtom } from "@/stores/preview-rail";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { wireProfile } from "@/lib/session-profile";
import {
  sessionMatchesRouteId,
  useSessionOwnership,
} from "@/components/artifacts/artifact-card";
import { ARTIFACT_KIND_LABELS } from "@/components/artifacts/artifact-meta";
import { ArtifactRenderer } from "@/components/artifacts/artifact-renderer";
import { MermaidCanvasView } from "./file-preview-tab-rich";
import s from "@/components/artifacts/artifacts.module.css";

const LazyCodeRenderer = lazy(() =>
  import("@/components/artifacts/code-renderer").then((m) => ({ default: m.CodeRenderer })),
);

function isMermaidEntry(language?: string | null, entryFile?: string | null): boolean {
  if (language?.trim().toLowerCase() === "mermaid") return true;
  return /\.(?:mmd|mermaid)$/i.test(entryFile?.trim() ?? "");
}

export type RailArtifactScope = "session" | "all";

export interface ArtifactsTabProps {
  /** Active conversation session id (runtime or persistent). */
  sessionId: string;
  /** Optional explicit owner profile of this session; falls back to URL/session registry. */
  profile?: string | null;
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
  const [autoOpenEnabled, setAutoOpenEnabled] = useAtom(artifactAutoOpenPreferenceAtom);
  const [scope, setScope] = useState<RailArtifactScope>("session");
  const persistentSessionId = resolvePersistentSessionId(sessionId) ?? sessionId;
  const { ownerProfile, resolved: ownershipResolved } = useSessionOwnership(
    persistentSessionId,
    profile,
  );
  const capabilities = useArtifactCapabilities(ownerProfile, ownershipResolved);

  // Synchronously drop stale cross-session/cross-profile selections during render
  // (before detailQuery or ArtifactRenderer runs) so switching sessions never fires
  // a stale `B v2` request while waiting for an effect to clear the atom.
  const sessionKey = `${ownerProfile}:${persistentSessionId}`;
  const [sessionGuard, setSessionGuard] = useState<{
    key: string;
    ignoredSelection: ActiveArtifactSelection | null;
  }>({ key: sessionKey, ignoredSelection: null });

  const sessionChanged = sessionGuard.key !== sessionKey;
  if (sessionChanged) {
    setSessionGuard({ key: sessionKey, ignoredSelection: selection });
    setScope("session");
  }

  const effectiveScope: RailArtifactScope = sessionChanged ? "session" : scope;
  const ignoredSelection = sessionChanged ? selection : sessionGuard.ignoredSelection;
  const selectionIgnoredBySwitch = Boolean(selection && selection === ignoredSelection);
  const selectionSessionId =
    selection?.sessionId?.trim() || selection?.inlineDraft?.sessionId?.trim() || null;
  const selectionProfile =
    selection?.profile?.trim() || selection?.inlineDraft?.profile?.trim() || null;
  const selectionSessionMatches =
    !selectionSessionId || sessionMatchesRouteId(selectionSessionId, persistentSessionId);
  const selectionProfileMatches = !selectionProfile || selectionProfile === ownerProfile;
  const selectionBelongsToSession =
    ownershipResolved &&
    !sessionChanged &&
    !selectionIgnoredBySwitch &&
    selectionSessionMatches &&
    selectionProfileMatches;
  const scopedSelection = selectionBelongsToSession ? selection : null;

  useEffect(() => {
    if (ownershipResolved && selection && !selectionBelongsToSession) {
      setSelection(null);
    }
  }, [ownershipResolved, selection, selectionBelongsToSession, setSelection]);

  // If the user clicks an inline ArtifactCard in chat while browsing "all",
  // bring focus back to "session" so the clicked card previews immediately.
  const lastInlineDraftIdRef = useRef<string | null>(scopedSelection?.inlineDraft?.id ?? null);
  useEffect(() => {
    const nextDraftId = scopedSelection?.inlineDraft?.id ?? null;
    if (nextDraftId && nextDraftId !== lastInlineDraftIdRef.current) {
      setScope("session");
    }
    lastInlineDraftIdRef.current = nextDraftId;
  }, [scopedSelection?.inlineDraft?.id]);

  const sessionListQuery = useSessionArtifacts(persistentSessionId, {
    enabled: ownershipResolved && capabilities.artifactsSupported,
    profile: ownerProfile,
  });

  const allListQuery = useArtifactsList(
    { limit: 100, profile: ownerProfile },
    { enabled: ownershipResolved && capabilities.artifactsSupported && effectiveScope === "all" },
  );

  const sessionItems = useMemo(
    () => sessionListQuery.data?.items ?? [],
    [sessionListQuery.data?.items],
  );
  const allItems = useMemo(
    () => allListQuery.data?.items ?? [],
    [allListQuery.data?.items],
  );

  const activeListQuery = effectiveScope === "all" ? allListQuery : sessionListQuery;
  const visibleItems = effectiveScope === "all" ? allItems : sessionItems;

  // Always honor an explicit `selection.slug` (e.g. clicking an inline
  // `PublishedArtifactCard` or `ArtifactCard`) even before the list query
  // finishes refetching the newly published item. Session switches clear stale
  // selections synchronously above, and switching scope back to "session" drops
  // foreign slugs in `handleScopeChange`.
  const matchedPersistedSlug = useMemo(() => {
    if (scopedSelection?.slug) {
      return scopedSelection.slug;
    }

    if (effectiveScope === "all") return null;

    const draft = scopedSelection?.inlineDraft;
    if (!draft) return null;
    const match = sessionItems.find(
      (item) => item.title === draft.title && item.kind === draft.kind,
    );
    return match?.slug ?? null;
  }, [effectiveScope, scopedSelection, sessionItems]);

  const activeInlineDraft =
    effectiveScope === "session" && !matchedPersistedSlug && scopedSelection?.inlineDraft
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

  const detailData = detailQuery.data && detailQuery.data.slug === activeSlug ? detailQuery.data : null;
  const isPersistedMermaid = Boolean(
    detailData && isMermaidEntry(detailData.language, detailData.entry_file),
  );
  const persistedMermaidVersion =
    scopedSelection?.slug === detailData?.slug && scopedSelection?.version
      ? scopedSelection.version
      : (detailData?.current_version ?? 1);
  const persistedMermaidContent = useArtifactContent(
    detailData?.slug ?? null,
    persistedMermaidVersion,
    detailData?.entry_file ?? null,
    { enabled: isPersistedMermaid, profile: detailProfile },
  );

  // When a newly published artifact is clicked before the list query has
  // refetched, trigger a one-shot background refresh so the picker catches up.
  const refetchedSlugKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const slug = scopedSelection?.slug;
    if (!slug || !ownershipResolved || !capabilities.artifactsSupported) return;
    if (visibleItems.some((item) => item.slug === slug)) return;
    const key = `${ownerProfile}:${effectiveScope}:${persistentSessionId}:${slug}`;
    if (refetchedSlugKeyRef.current === key) return;
    refetchedSlugKeyRef.current = key;
    void activeListQuery.refetch();
  }, [
    activeListQuery,
    capabilities.artifactsSupported,
    effectiveScope,
    ownerProfile,
    ownershipResolved,
    persistentSessionId,
    scopedSelection?.slug,
    visibleItems,
  ]);

  // Keep atom in sync when auto-selecting the first artifact in the active scope.
  useEffect(() => {
    if (ownershipResolved && !scopedSelection && activeSlug) {
      setSelection({
        slug: activeSlug,
        profile: ownerProfile,
        sessionId: persistentSessionId,
        version: null,
        view: "preview",
      });
    }
  }, [activeSlug, ownerProfile, ownershipResolved, persistentSessionId, scopedSelection, setSelection]);

  const handleScopeChange = (nextScope: RailArtifactScope) => {
    if (nextScope === effectiveScope) return;
    setScope(nextScope);
    if (nextScope === "all") {
      if (scopedSelection?.inlineDraft) {
        setSelection(
          scopedSelection.slug
            ? {
                slug: scopedSelection.slug,
                profile: ownerProfile,
                sessionId: persistentSessionId,
                version: null,
                view: "preview",
                inlineDraft: null,
              }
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
          ? {
              slug: sessionItems[0].slug,
              profile: ownerProfile,
              sessionId: persistentSessionId,
              version: null,
              view: "preview",
              inlineDraft: null,
            }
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
    <div className={s.root} data-testid="preview-rail-artifacts-tab" data-tour="artifacts-rail-panel" data-scope={effectiveScope}>
      <div className={s.railHeader}>
        <div className={s.railHeaderTop}>
          <div className={s.segmented} role="tablist" aria-label="产物范围切换">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveScope === "session"}
              className={s.segBtn}
              data-active={effectiveScope === "session" ? "true" : undefined}
              disabled={capabilities.needsKernelUpgrade}
              onClick={() => handleScopeChange("session")}
            >
              当前会话
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveScope === "all"}
              className={s.segBtn}
              data-active={effectiveScope === "all" ? "true" : undefined}
              disabled={capabilities.needsKernelUpgrade}
              onClick={() => handleScopeChange("all")}
            >
              全部产物
            </button>
          </div>

          <div className={s.actionGroup}>
            <button
              type="button"
              className={s.actionBtn}
              data-testid="artifacts-auto-open-toggle"
              data-active={autoOpenEnabled ? "true" : undefined}
              aria-pressed={autoOpenEnabled}
              title="AI 输出最终网页或图表产物时自动展开右侧画布；本会话手动收起后不再自动抢焦点"
              onClick={() => setAutoOpenEnabled(!autoOpenEnabled)}
            >
              {autoOpenEnabled ? "自动展开：开" : "自动展开：关"}
            </button>
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => navigate(openLibraryUrl)}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              在产物库中查看
            </button>
          </div>
        </div>

        {showPicker ? (
          <div className={s.railHeaderPicker}>
            <select
              className={s.railSelect}
              aria-label={effectiveScope === "all" ? "切换全部产物" : "切换当前会话产物"}
              value={activeSlug ?? "__inline__"}
              onChange={(event) => {
                const val = event.target.value;
                if (val === "__inline__") return;
                setSelection({
                  slug: val,
                  profile: ownerProfile,
                  sessionId: persistentSessionId,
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

      {!ownershipResolved ? (
        <LoadingState variant="block" label="正在加载会话产物…" />
      ) : capabilities.needsKernelUpgrade && !activeInlineDraft ? (
        <div className={s.emptyState} data-testid="rail-artifacts-upgrade-notice">
          <NavArtifactsIcon size={24} aria-hidden="true" />
          <div>当前内核版本暂不支持产物资料库，请升级至最新 Hermes CN 内核。</div>
        </div>
      ) : activeInlineDraft && isMermaidEntry(activeInlineDraft.language, activeInlineDraft.entryFile) ? (
        <div className={s.root} data-testid="artifact-mermaid-canvas">
          <div className={s.actionBar}>
            <div className={s.segmented} role="tablist" aria-label="Mermaid 视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={(scopedSelection?.view ?? "preview") === "preview"}
                className={s.segBtn}
                data-active={(scopedSelection?.view ?? "preview") === "preview" ? "true" : undefined}
                onClick={() =>
                  setSelection((prev) =>
                    prev
                      ? { ...prev, profile: detailProfile, sessionId: persistentSessionId, view: "preview" }
                      : {
                          slug: null,
                          profile: detailProfile,
                          sessionId: persistentSessionId,
                          view: "preview",
                          inlineDraft: activeInlineDraft,
                        },
                  )
                }
              >
                <UiEyeIcon size={12} aria-hidden="true" />
                预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scopedSelection?.view === "source"}
                className={s.segBtn}
                data-active={scopedSelection?.view === "source" ? "true" : undefined}
                onClick={() =>
                  setSelection((prev) =>
                    prev
                      ? { ...prev, profile: detailProfile, sessionId: persistentSessionId, view: "source" }
                      : {
                          slug: null,
                          profile: detailProfile,
                          sessionId: persistentSessionId,
                          view: "source",
                          inlineDraft: activeInlineDraft,
                        },
                  )
                }
              >
                <DocCodeIcon size={12} aria-hidden="true" />
                源码
              </button>
            </div>
            <span className={s.assetBadge}>Mermaid</span>
          </div>
          {scopedSelection?.view === "source" ? (
            <Suspense fallback={<LoadingState variant="block" label="正在加载源码…" />}>
              <LazyCodeRenderer
                value={activeInlineDraft.content}
                filePath={activeInlineDraft.entryFile}
                language="mermaid"
              />
            </Suspense>
          ) : (
            <MermaidCanvasView title={activeInlineDraft.title} source={activeInlineDraft.content} />
          )}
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
                ? { ...prev, profile: detailProfile, sessionId: persistentSessionId, view }
                : {
                    slug: null,
                    profile: detailProfile,
                    sessionId: persistentSessionId,
                    view,
                    inlineDraft: activeInlineDraft,
                  },
            )
          }
          showBackToSession={false}
        />
      ) : activeListQuery.isLoading && !activeSlug ? (
        <LoadingState
          variant="block"
          label={effectiveScope === "all" ? "正在加载全部产物…" : "正在加载会话产物…"}
        />
      ) : activeListQuery.isError && !activeSlug ? (
        <div className={s.emptyState}>
          <div>
            加载产物列表失败：
            {activeListQuery.error instanceof Error ? activeListQuery.error.message : "未知错误"}
          </div>
        </div>
      ) : !activeSlug ? (
        effectiveScope === "all" ? (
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
      ) : detailData && isPersistedMermaid ? (
        <div className={s.root} data-testid="artifact-mermaid-canvas">
          <div className={s.actionBar}>
            <div className={s.segmented} role="tablist" aria-label="Mermaid 视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={(scopedSelection?.view ?? "preview") === "preview"}
                className={s.segBtn}
                data-active={(scopedSelection?.view ?? "preview") === "preview" ? "true" : undefined}
                onClick={() =>
                  setSelection((prev) => ({
                    slug: detailData.slug,
                    profile: detailProfile,
                    sessionId: persistentSessionId,
                    version: prev?.version ?? null,
                    view: "preview",
                  }))
                }
              >
                <UiEyeIcon size={12} aria-hidden="true" />
                预览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scopedSelection?.view === "source"}
                className={s.segBtn}
                data-active={scopedSelection?.view === "source" ? "true" : undefined}
                onClick={() =>
                  setSelection((prev) => ({
                    slug: detailData.slug,
                    profile: detailProfile,
                    sessionId: persistentSessionId,
                    version: prev?.version ?? null,
                    view: "source",
                  }))
                }
              >
                <DocCodeIcon size={12} aria-hidden="true" />
                源码
              </button>
            </div>
            <span className={s.assetBadge}>Mermaid</span>
          </div>
          {persistedMermaidContent.isLoading ? (
            <LoadingState variant="block" label="正在读取 Mermaid 图表…" />
          ) : scopedSelection?.view === "source" ? (
            <Suspense fallback={<LoadingState variant="block" label="正在加载源码…" />}>
              <LazyCodeRenderer
                value={persistedMermaidContent.data?.content ?? ""}
                filePath={detailData.entry_file}
                language="mermaid"
              />
            </Suspense>
          ) : (
            <MermaidCanvasView
              title={detailData.title}
              source={persistedMermaidContent.data?.content ?? ""}
            />
          )}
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
              sessionId: persistentSessionId,
              version,
              view: prev?.view ?? "preview",
            }))
          }
          view={scopedSelection?.slug === detailQuery.data.slug ? scopedSelection.view : "preview"}
          onViewChange={(view) =>
            setSelection((prev) => ({
              slug: detailQuery.data.slug,
              profile: detailProfile,
              sessionId: persistentSessionId,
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
