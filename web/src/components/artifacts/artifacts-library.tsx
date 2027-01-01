import { registerEscapeHandler } from "@/lib/shortcut-registry";
import { useArtifactGrants } from "@/hooks/use-artifact-grants";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import { useSearchParams } from "react-router-dom";
import { NavArtifactsIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import type { ArtifactDetail, ArtifactSource } from "@hermes/protocol";
import { TopBar } from "@/components/top-bar/top-bar";
import {
  useArtifactCapabilities,
  useArtifactDetail,
  useDeleteArtifact,
  useReindexArtifacts,
  type ArtifactViewMode,
} from "@/hooks/use-artifacts";
import {
  ALL_PROFILES_FILTER,
  profileBadgeLabel,
  useArtifactsLibraryData,
  useReindexAllArtifacts,
  type OwnedArtifactSummary,
} from "@/hooks/use-artifacts-multi-profile";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { formatOperationError } from "@/lib/error-normalizer";
import { isSafeLocalRevealPath } from "@/lib/markdown-local-path";
import { formatBytes } from "@/lib/preview-rail";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { useConfirm } from "@/lib/use-confirm";
import {
  ARTIFACT_CATEGORY_TABS,
  ARTIFACT_KIND_LABELS,
  resolveArtifactFileUrl,
  type ArtifactCategoryFilter,
} from "./artifact-meta";
import { ArtifactRenderer } from "./artifact-renderer";
import { ArtifactsDrawerHeader, ArtifactsDrawerShell } from "./artifacts-drawer-shell";
import {
  ArtifactsImageGrid,
  ArtifactsLibraryPagination,
  ArtifactsLibraryStatusBanners,
  ArtifactsLibraryToolbar,
} from "./artifacts-library-toolbar";
import { ArtifactThumbnail } from "./artifact-thumbnail";
import {
  formatCardMetaParts,
  resolveCardSummaryFallback,
} from "./artifact-thumbnail-utils";
import {
  closePreviewModalAtom,
  openPreviewModalAtom,
  syncPreviewModalItemsAtom,
  type PreviewItem,
} from "@/features/preview";
import s from "./artifacts-library.module.css";

interface SelectedArtifactTarget {
  slug: string;
  profile: string;
}

export function ArtifactsLibrary() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSlug = searchParams.get("slug")?.trim() || null;
  const urlProfile = searchParams.get("profile")?.trim() || null;

  const activeProfile = useActiveProfileName();
  const profilesQuery = useProfiles();
  const profileNames = useMemo(() => {
    const raw = (profilesQuery.data ?? []).map((p) => p.name.trim()).filter(Boolean);
    const unique = Array.from(new Set(raw));
    if (unique.length <= 1) return unique;
    if (!unique.includes(activeProfile)) unique.unshift(activeProfile);
    return unique;
  }, [activeProfile, profilesQuery.data]);
  const isMultiProfile = profileNames.length > 1;

  // `null` = follow default (multi-profile -> "全部档案"; single-profile -> activeProfile).
  // Deep links with `?profile=` (e.g. PreviewRail `?profile=work&slug=...` or refreshed
  // cross-profile selection URLs) honor the requested profile directly.
  const [profileOverride, setProfileOverride] = useState<string | null>(urlProfile);
  const profileFilter = profileOverride ?? (isMultiProfile ? ALL_PROFILES_FILTER : activeProfile);
  const isAllProfilesMode = isMultiProfile && profileFilter === ALL_PROFILES_FILTER;
  const scopeProfile = isAllProfilesMode ? activeProfile : profileFilter;

  const profileFilterRef = useRef(profileFilter);
  profileFilterRef.current = profileFilter;

  const [category, setCategory] = useState<ArtifactCategoryFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | ArtifactSource>("all");
  const [projectFilterState, setProjectFilterState] = useState<{ scope: string; value: string }>({
    scope: profileFilter,
    value: "",
  });
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedTarget, setSelectedTarget] = useState<SelectedArtifactTarget | null>(() =>
    urlSlug ? { slug: urlSlug, profile: urlProfile || activeProfile } : null,
  );
  const selectedKey = selectedTarget ? `${selectedTarget.profile}:${selectedTarget.slug}` : null;
  const selectedIdentity = selectedKey ?? `${profileFilter}:`;

  const [versionState, setVersionState] = useState<{ identity: string; version: number | null }>({
    identity: selectedIdentity,
    version: null,
  });
  const [viewState, setViewState] = useState<{ identity: string; view: ArtifactViewMode }>({
    identity: selectedIdentity,
    view: "preview",
  });
  const openPreviewModal = useSetAtom(openPreviewModalAtom);
  const syncPreviewModalItems = useSetAtom(syncPreviewModalItemsAtom);
  const closePreviewModal = useSetAtom(closePreviewModalAtom);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState<number | undefined>(undefined);
  const [drawerResizing, setDrawerResizing] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const closingSnapshotRef = useRef<{
    key: string;
    slug: string;
    profile: string;
    detail: ArtifactDetail | null;
    version: number | null;
    view: ArtifactViewMode;
  } | null>(null);
  const [knownProjectsState, setKnownProjectsState] = useState<{ scope: string; list: string[] }>({
    scope: profileFilter,
    list: [],
  });
  const [knownCountsState, setKnownCountsState] = useState<{
    scope: string;
    counts: Record<string, number> | undefined;
  }>({
    scope: profileFilter,
    counts: undefined,
  });

  const projectFilter =
    projectFilterState.scope === profileFilter ? projectFilterState.value : "";
  const setProjectFilter = useCallback(
    (next: string) => setProjectFilterState({ scope: profileFilterRef.current, value: next }),
    [],
  );
  const knownProjects =
    knownProjectsState.scope === profileFilter ? knownProjectsState.list : [];
  const knownCountsByKind =
    knownCountsState.scope === profileFilter ? knownCountsState.counts : undefined;

  const selectedVersion =
    versionState.identity === selectedIdentity ? versionState.version : null;
  const drawerView: ArtifactViewMode =
    viewState.identity === selectedIdentity ? viewState.view : "preview";
  const setSelectedVersion = useCallback(
    (next: number | null) => setVersionState({ identity: selectedIdentity, version: next }),
    [selectedIdentity],
  );
  const setDrawerView = useCallback(
    (next: ArtifactViewMode) => setViewState({ identity: selectedIdentity, view: next }),
    [selectedIdentity],
  );

  const selectedTargetRef = useRef<SelectedArtifactTarget | null>(selectedTarget);
  selectedTargetRef.current = selectedTarget;

  const { confirm } = useConfirm();
  const capabilities = useArtifactCapabilities(scopeProfile);
  const lastUrlTargetRef = useRef<string>(`${urlProfile ?? ""}:${urlSlug ?? ""}`);
  const prevActiveProfileRef = useRef(activeProfile);

  useEffect(() => {
    if (prevActiveProfileRef.current !== activeProfile) {
      prevActiveProfileRef.current = activeProfile;
      setProfileOverride(null);
      setSelectedTarget(null);
      setVersionState({ identity: `${activeProfile}:`, version: null });
      setViewState({ identity: `${activeProfile}:`, view: "preview" });
      closePreviewModal("artifacts-library");
      setProjectFilterState({ scope: activeProfile, value: "" });
      setKnownProjectsState({ scope: activeProfile, list: [] });
      setKnownCountsState({ scope: activeProfile, counts: undefined });
      setSearchParams(
        (prev) => {
          if (!prev.has("slug") && !prev.has("profile")) return prev;
          const next = new URLSearchParams(prev);
          next.delete("slug");
          next.delete("profile");
          return next;
        },
        { replace: true },
      );
    }
  }, [activeProfile, setSearchParams]);

  useEffect(() => {
    const targetKey = `${urlProfile ?? ""}:${urlSlug ?? ""}`;
    if (targetKey !== lastUrlTargetRef.current) {
      lastUrlTargetRef.current = targetKey;
      if (urlProfile) setProfileOverride(urlProfile);
      const nextTarget = urlSlug
        ? { slug: urlSlug, profile: urlProfile || activeProfile }
        : null;
      setSelectedTarget(nextTarget);
      const nextIdentity = nextTarget
        ? `${nextTarget.profile}:${nextTarget.slug}`
        : `${urlProfile || activeProfile}:`;
      setVersionState({ identity: nextIdentity, version: null });
      setViewState({ identity: nextIdentity, view: "preview" });
    }
  }, [activeProfile, urlProfile, urlSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const activeTab = useMemo(
    () => ARTIFACT_CATEGORY_TABS.find((tab) => tab.id === category) ?? ARTIFACT_CATEGORY_TABS[0],
    [category],
  );

  const listData = useArtifactsLibraryData({
    profileFilter,
    profileNames,
    activeProfile,
    q: debouncedQuery || undefined,
    kind: activeTab.kindParam,
    source: sourceFilter,
    project: projectFilter || undefined,
    enabled: capabilities.artifactsSupported,
  });

  const detailQuery = useArtifactDetail(selectedTarget?.slug ?? null, {
    enabled: capabilities.artifactsSupported && Boolean(selectedTarget),
    profile: selectedTarget?.profile ?? scopeProfile,
  });

  const previewItems = listData.items.filter(({ item }) => ["page", "image", "files"].includes(item.kind));
  const grantQueries = useArtifactGrants(previewItems.map(({ item, ownerProfile }) => ({
    profile: ownerProfile, slug: item.slug, version: item.current_version,
  })));
  const grantsSig = previewItems
    .map(({ key }, i) => `${key}:${grantQueries[i]?.data?.baseUrl ?? ""}:${grantQueries[i]?.data?.nonce ?? ""}`)
    .join("|");
  const grants = useMemo(
    () => new Map(previewItems.map(({ key }, i) => [key, grantQueries[i]?.data])),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by exact grant URL + nonce signature
    [grantsSig],
  );

  const reindexSingleMutation = useReindexArtifacts();
  const reindexAll = useReindexAllArtifacts();
  const deleteMutation = useDeleteArtifact();

  const items = listData.items;
  const latestProjects = listData.projects;
  const latestProjectsKey = latestProjects?.join("\0") ?? "";
  useEffect(() => {
    if (!latestProjects || latestProjects.length === 0) return;
    setKnownProjectsState((prev) =>
      prev.scope === profileFilter && prev.list.join("\0") === latestProjectsKey
        ? prev
        : { scope: profileFilter, list: latestProjects },
    );
  }, [latestProjects, latestProjectsKey, profileFilter]);
  const projects = latestProjects?.length ? latestProjects : knownProjects;

  const latestCountsByKind = listData.countsByKind;
  const latestCountsKey = latestCountsByKind
    ? Object.entries(latestCountsByKind)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v}`)
        .join(",")
    : "";
  useEffect(() => {
    if (!latestCountsByKind) return;
    setKnownCountsState((prev) => {
      if (prev.scope === profileFilter && prev.counts) {
        const prevKey = Object.entries(prev.counts)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}:${v}`)
          .join(",");
        if (prevKey === latestCountsKey) return prev;
      }
      return { scope: profileFilter, counts: latestCountsByKind };
    });
  }, [latestCountsByKind, latestCountsKey, profileFilter]);
  const countsByKind = latestCountsByKind ?? knownCountsByKind;
  const totalCount = listData.totalCount;
  const pageCount = listData.pageCount;

  const imageItems = useMemo<Array<{ entry: OwnedArtifactSummary; preview: PreviewItem }>>(() => {
    return items.filter((entry) => entry.item.kind === "image").map((entry) => {
      const { item, ownerProfile } = entry;
      let src = "";
      try {
        src = resolveArtifactFileUrl(grants.get(entry.key), {
          slug: item.slug, version: item.current_version, path: item.entry_file, profile: ownerProfile,
        });
      } catch { src = ""; }
      return {
        entry,
        preview: {
          id: `artifact:${ownerProfile}:${item.slug}:v${item.current_version}:${item.entry_file}`,
          title: item.title, fileName: item.entry_file, ownerProfile, category: "image",
          source: {
            kind: "artifact", slug: item.slug, version: item.current_version,
            path: item.entry_file, src, filePath: item.file_path ?? undefined,
          },
          onRevealPath: item.file_path && isSafeLocalRevealPath(item.file_path) ? item.file_path : undefined,
        },
      };
    });
  }, [grants, items]);

  // Keep open gallery synced when useArtifactGrants resolves initially or renews /p/<nonce>.
  useEffect(() => {
    syncPreviewModalItems({
      originKey: "artifacts-library", items: imageItems.map((e) => e.preview), closeIfActiveMissing: true,
    });
  }, [imageItems, syncPreviewModalItems]);

  const handleOpenImagePreview = useCallback((index: number, triggerEl?: HTMLElement | null) => {
    if (imageItems.length === 0) return;
    openPreviewModal({
      items: imageItems.map((e) => e.preview), activeIndex: index,
      originKey: "artifacts-library", returnFocusEl: triggerEl ?? null,
    });
  }, [imageItems, openPreviewModal]);

  useEffect(() => () => closePreviewModal("artifacts-library"), [closePreviewModal]);

  const selectArtifact = useCallback(
    (target: SelectedArtifactTarget | null) => {
      if (target) recordFeatureUsed("artifacts_hub");
      const currentFilter = profileFilterRef.current;
      const inAllMode = currentFilter === ALL_PROFILES_FILTER;
      const nextIdentity = target
        ? `${target.profile}:${target.slug}`
        : `${currentFilter}:`;
      const nextUrlProfile = target
        ? inAllMode || target.profile !== activeProfile
          ? target.profile
          : (urlProfile ?? "")
        : inAllMode
          ? ""
          : (urlProfile ?? "");
      lastUrlTargetRef.current = `${nextUrlProfile}:${target?.slug ?? ""}`;
      setSelectedTarget(target);
      setVersionState({ identity: nextIdentity, version: null });
      setViewState({ identity: nextIdentity, view: "preview" });
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (target) {
            next.set("slug", target.slug);
            if (inAllMode || target.profile !== activeProfile) {
              next.set("profile", target.profile);
            }
          } else {
            next.delete("slug");
            if (inAllMode) next.delete("profile");
          }
          return next;
        },
        { replace: true },
      );
    },
    [activeProfile, setSearchParams, urlProfile],
  );

  const handleProfileFilterChange = useCallback(
    (nextProfile: string) => {
      setProfileOverride(nextProfile);
      setSelectedTarget(null);
      setVersionState({ identity: `${nextProfile}:`, version: null });
      setViewState({ identity: `${nextProfile}:`, view: "preview" });
      closePreviewModal("artifacts-library");
      setProjectFilterState({ scope: nextProfile, value: "" });
      setKnownProjectsState({ scope: nextProfile, list: [] });
      setKnownCountsState({ scope: nextProfile, counts: undefined });
      lastUrlTargetRef.current = `${nextProfile === ALL_PROFILES_FILTER ? "" : nextProfile}:`;
      setSearchParams(
        (prev) => {
          if (!prev.has("slug") && !prev.has("profile")) return prev;
          const next = new URLSearchParams(prev);
          next.delete("slug");
          next.delete("profile");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const filterKey = `${profileFilter}|${category}|${sourceFilter}|${projectFilter}|${debouncedQuery}`;
  const prevFilterKeyRef = useRef(filterKey);
  const pendingFilterVerifyRef = useRef<string | null>(null);

  useEffect(() => {
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      pendingFilterVerifyRef.current = filterKey;
    }
    if (
      pendingFilterVerifyRef.current === filterKey &&
      listData.isSuccess &&
      !listData.isFetching
    ) {
      pendingFilterVerifyRef.current = null;
      if (
        selectedTarget &&
        !items.some(
          (entry) =>
            entry.item.slug === selectedTarget.slug &&
            entry.ownerProfile === selectedTarget.profile,
        )
      ) {
        selectArtifact(null);
      }
    }
  }, [filterKey, items, listData.isFetching, listData.isSuccess, selectArtifact, selectedTarget]);

  // Close the right preview drawer on Escape unless an IME composition,
  // editable input, or inner overlay handles Escape first.
  useEffect(() => {
    if (!selectedTarget) return;
    return registerEscapeHandler({
      id: "artifacts.dismiss", priority: 28,
      handler: () => {
        selectArtifact(null);
        return true;
      },
    });
  }, [selectArtifact, selectedTarget]);

  const handleReindex = async () => {
    const scopeAtStart = profileFilter;
    setStatusNotice(null);
    try {
      const res = isAllProfilesMode
        ? await reindexAll.reindexProfiles(profileNames)
        : await reindexSingleMutation.mutateAsync({ full: true, profile: scopeProfile });
      if (profileFilterRef.current !== scopeAtStart) return;
      setStatusNotice(
        `索引重建完成：扫描 ${res.scanned_sessions} 个会话，收录 ${res.indexed_artifacts} 个产物（耗时 ${Math.round(res.duration_ms)} ms）。`,
      );
    } catch (error) {
      if (profileFilterRef.current !== scopeAtStart) return;
      setStatusNotice(formatOperationError(error, "重建索引"));
    }
  };

  const handleDelete = async (artifact: ArtifactDetail, queriedOwnerProfile: string) => {
    // Always delete from `queriedOwnerProfile` (NEVER trust `artifact.profile`
    // from manifest JSON, which on cloned profiles may still point to another profile).
    const ownerProfile = queriedOwnerProfile;
    const targetSlug = artifact.slug;
    const targetTitle = artifact.title;
    const ok = await confirm({
      title: `删除产物「${targetTitle}」`,
      body: "删除后将移除该产物的所有历史版本与索引记录，此操作不可撤销。",
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteMutation.mutateAsync({ slug: targetSlug, profile: ownerProfile });
      if (
        selectedTargetRef.current?.slug === targetSlug &&
        selectedTargetRef.current?.profile === ownerProfile
      ) {
        selectArtifact(null);
      }
      setStatusNotice(`已删除产物「${targetTitle}」。`);
    } catch (error) {
      setStatusNotice(formatOperationError(error, "删除产物"));
    }
  };

  useEffect(() => {
    const el = workspaceRef.current;
    if (!el || typeof window === "undefined") return;
    const sync = () => {
      if (el.clientWidth > 0) setWorkspaceWidth(el.clientWidth);
    };
    sync();
    window.addEventListener("resize", sync);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    ro?.observe(el);
    return () => {
      window.removeEventListener("resize", sync);
      ro?.disconnect();
    };
  }, [capabilities.artifactsSupported, capabilities.isChecking, capabilities.needsKernelUpgrade]);

  const isSplit = Boolean(selectedTarget);
  if (selectedTarget && selectedKey) {
    const activeDetail =
      detailQuery.data && detailQuery.data.slug === selectedTarget.slug ? detailQuery.data : null;
    closingSnapshotRef.current = {
      key: selectedKey,
      slug: selectedTarget.slug,
      profile: selectedTarget.profile,
      detail:
        activeDetail ??
        (closingSnapshotRef.current?.key === selectedKey ? closingSnapshotRef.current.detail : null),
      version: selectedVersion,
      view: drawerView,
    };
  }

  const scopePrefix = isAllProfilesMode
    ? "全部档案 · "
    : profileFilter !== activeProfile
      ? `档案 ${profileFilter} · `
      : "";
  const isReindexing = reindexSingleMutation.isPending || reindexAll.isPending;

  return (
    <div className={s.page} data-testid="artifacts-library-page" data-tour="artifacts-library">
      <TopBar
        title="产物库"
        sub={
          capabilities.artifactsSupported
            ? `${scopePrefix}${
                totalCount > items.length
                  ? `已加载 ${items.length} / 共 ${totalCount} 项`
                  : `共 ${totalCount} 项`
              }`
            : "产物库需要最新版 Hermes CN 内核支持"
        }
      />

      {capabilities.isChecking ? (
        <LoadingState variant="block" label="正在检测内核产物库能力…" />
      ) : capabilities.needsKernelUpgrade ? (
        <div className={s.emptyPane} data-testid="artifacts-kernel-upgrade-notice">
          <NavArtifactsIcon size={32} aria-hidden="true" />
          <div className={s.emptyTitle}>当前内核暂不支持产物库</div>
          <div className={s.emptyDesc}>
            连接的 Hermes 内核尚未启用 <code>/api/artifacts</code> 资料库接口（例如旧版 cn.13 内核）。
            请升级至最新 Hermes CN 内核后再使用全站产物库、多版本管理与全文检索。
          </div>
        </div>
      ) : (
        <>
          <ArtifactsLibraryToolbar
            category={category}
            onCategoryChange={setCategory}
            sourceFilter={sourceFilter}
            onSourceFilterChange={setSourceFilter}
            searchInput={searchInput}
            onSearchInputChange={setSearchInput}
            profileNames={profileNames}
            profileFilter={profileFilter}
            onProfileFilterChange={handleProfileFilterChange}
            projects={projects}
            projectFilter={projectFilter}
            onProjectFilterChange={setProjectFilter}
            countsByKind={countsByKind}
            totalCount={totalCount}
            isFetching={listData.isFetching}
            onRefresh={() => void listData.refetch()}
            isReindexing={isReindexing}
            onReindex={() => void handleReindex()}
          />

          <ArtifactsLibraryStatusBanners
            statusNotice={statusNotice}
            onDismissStatusNotice={() => setStatusNotice(null)}
            partialFailedProfiles={listData.partialFailedProfiles}
            partialError={listData.partialError}
            isFetching={listData.isFetching}
            onRetryPartial={() => void listData.refetch()}
          />

          <div ref={workspaceRef} className={s.workspace}>
            <main
              className={s.listPane}
              data-split={isSplit ? "true" : undefined}
              data-resizing={drawerResizing ? "true" : undefined}
            >
              {listData.isLoading ? (
                <LoadingState variant="block" label="正在加载产物库…" />
              ) : listData.isError && items.length === 0 ? (
                <div className={s.emptyPane}>
                  <div className={s.emptyTitle}>加载产物库失败</div>
                  <div className={s.emptyDesc}>
                    {listData.error instanceof Error ? listData.error.message : "未知错误"}
                  </div>
                  <button
                    type="button"
                    className={s.toolbarBtn}
                    onClick={() => void listData.refetch()}
                  >
                    重试
                  </button>
                </div>
              ) : items.length === 0 ? (
                <div className={s.emptyPane}>
                  <NavArtifactsIcon size={32} aria-hidden="true" />
                  <div className={s.emptyTitle}>暂无匹配的产物</div>
                  <div className={s.emptyDesc}>
                    在对话中生成 HTML 页面、幻灯片、SVG 图表、长代码或发布产物后，它们会自动汇集到这里。
                  </div>
                </div>
              ) : category === "image" ? (
                <ArtifactsImageGrid
                  imageItems={imageItems}
                  isSplit={isSplit}
                  isAllProfilesMode={isAllProfilesMode}
                  selectedKey={selectedKey}
                  onOpenPreview={handleOpenImagePreview}
                  onSelectArtifact={selectArtifact}
                />
              ) : (
                <div
                  className={s.cardGrid}
                  data-split={isSplit ? "true" : undefined}
                  data-testid="artifacts-card-grid"
                >
                  {items.map((entry) => {
                    const { item, ownerProfile } = entry;
                    const summaryText = resolveCardSummaryFallback(item);
                    const metaText = formatCardMetaParts(item).join(" · ");
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        className={s.card}
                        data-testid={`artifact-gallery-card-${item.slug}`}
                        data-artifact-profile={ownerProfile}
                        data-artifact-kind={item.kind}
                        data-active={selectedKey === entry.key ? "true" : undefined}
                        onClick={() =>
                          selectArtifact({ slug: item.slug, profile: ownerProfile })
                        }
                      >
                        <ArtifactThumbnail
                          item={item}
                          profile={ownerProfile}
                          sandboxInfo={grants.get(entry.key)}
                        />

                        <div className={s.cardBody}>
                          <div className={s.cardHead}>
                            <span className={s.cardTitle} title={item.title}>
                              {item.title}
                            </span>
                            <span className={s.kindBadge} data-kind={item.kind}>
                              {ARTIFACT_KIND_LABELS[item.kind]}
                            </span>
                          </div>

                          <div className={s.cardSummary}>{summaryText}</div>

                          <div className={s.cardMetaRow}>
                            <span className={s.cardMeta} title={metaText}>
                              {metaText}
                            </span>
                            {isAllProfilesMode ? (
                              <span
                                className={s.profileBadge}
                                data-testid="artifact-card-profile-badge"
                                title={`来源档案：${ownerProfile}`}
                              >
                                {profileBadgeLabel(ownerProfile)}
                              </span>
                            ) : null}
                            {item.source === "auto" ? (
                              <span className={s.autoBadge}>自动</span>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {items.length > 0 &&
              (listData.hasNextPage ||
                listData.isFetchNextPageError ||
                pageCount > 1 ||
                totalCount > items.length) ? (
                <ArtifactsLibraryPagination
                  loadedCount={items.length}
                  totalCount={totalCount}
                  hasNextPage={listData.hasNextPage}
                  isFetching={listData.isFetching}
                  isFetchingNextPage={listData.isFetchingNextPage}
                  isFetchNextPageError={listData.isFetchNextPageError}
                  error={listData.error}
                  onLoadMore={listData.loadMore}
                />
              ) : null}
            </main>

            <ArtifactsDrawerShell
              activeKey={selectedKey}
              workspaceWidth={workspaceWidth}
              onResizingChange={setDrawerResizing}
              onClose={() => selectArtifact(null)}
              renderContent={(displayedKey) => {
                const isLive = selectedKey === displayedKey;
                const snapshot =
                  closingSnapshotRef.current?.key === displayedKey
                    ? closingSnapshotRef.current
                    : null;
                const shownSlug = isLive
                  ? (selectedTarget?.slug ?? "")
                  : (snapshot?.slug ?? "");
                const shownProfile = isLive
                  ? (selectedTarget?.profile ?? scopeProfile)
                  : (snapshot?.profile ?? scopeProfile);
                const shownDetail = isLive
                  ? detailQuery.data?.slug === shownSlug
                    ? detailQuery.data
                    : null
                  : (snapshot?.detail ?? null);
                const shownVersion = isLive ? selectedVersion : (snapshot?.version ?? null);
                const shownView = isLive ? drawerView : (snapshot?.view ?? "preview");
                const fallbackItem = items.find((entry) => entry.key === displayedKey)?.item;

                const headerTitle = shownDetail?.title ?? fallbackItem?.title ?? shownSlug;
                const headerSub = shownDetail
                  ? `${ARTIFACT_KIND_LABELS[shownDetail.kind]} · ${shownDetail.entry_file} · ${formatBytes(shownDetail.size_bytes)}`
                  : isLive
                    ? "加载详情中…"
                    : "";

                return (
                  <>
                    <ArtifactsDrawerHeader
                      title={headerTitle}
                      subtitle={headerSub}
                      onClose={() => selectArtifact(null)}
                    />

                    {isLive && detailQuery.isLoading ? (
                      <LoadingState variant="block" label="正在加载产物详情…" />
                    ) : isLive && detailQuery.isError ? (
                      <div className={s.emptyPane}>
                        <div className={s.emptyTitle}>无法加载该产物</div>
                        <div className={s.emptyDesc}>
                          {detailQuery.error instanceof Error
                            ? detailQuery.error.message
                            : "未知错误"}
                        </div>
                      </div>
                    ) : shownDetail ? (
                      <ArtifactRenderer
                        key={`${shownProfile}:${shownDetail.slug}`}
                        artifact={shownDetail}
                        profile={shownProfile}
                        version={shownVersion}
                        onVersionChange={setSelectedVersion}
                        view={shownView}
                        onViewChange={setDrawerView}
                        showBackToSession
                        onDelete={(art) => void handleDelete(art, shownProfile)}
                      />
                    ) : null}
                  </>
                );
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}
