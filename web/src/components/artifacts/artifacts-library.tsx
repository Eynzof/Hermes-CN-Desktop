import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AiDatabaseIcon,
  ChatSearchIcon,
  CtrlCloseIcon,
  ImRefreshIcon,
  NavArtifactsIcon,
} from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import type { ArtifactDetail, ArtifactSource, ArtifactSummary } from "@hermes/protocol";
import { TopBar } from "@/components/top-bar/top-bar";
import {
  ARTIFACTS_LIBRARY_PAGE_SIZE,
  useArtifactCapabilities,
  useArtifactDetail,
  useArtifactSandboxInfo,
  useDeleteArtifact,
  useInfiniteArtifactsList,
  useReindexArtifacts,
  type ArtifactViewMode,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { formatBytes } from "@/lib/preview-rail";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { useConfirm } from "@/lib/use-confirm";
import {
  ARTIFACT_CATEGORY_TABS,
  ARTIFACT_KIND_LABELS,
  countForCategory,
  resolveArtifactFileUrl,
  type ArtifactCategoryFilter,
} from "./artifact-meta";
import { ArtifactRenderer } from "./artifact-renderer";
import { ArtifactsDrawerHeader, ArtifactsDrawerShell } from "./artifacts-drawer-shell";
import { ArtifactThumbnail } from "./artifact-thumbnail";
import {
  formatCardMetaParts,
  resolveCardSummaryFallback,
} from "./artifact-thumbnail-utils";
import { ImageLightbox, type ImageLightboxItem } from "./image-renderer";
import s from "./artifacts-library.module.css";

export function ArtifactsLibrary() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSlug = searchParams.get("slug")?.trim() || null;
  const urlProfile = searchParams.get("profile")?.trim() || null;

  const activeProfile = useActiveProfileName();
  const libraryProfile = urlProfile || activeProfile;
  const libraryProfileRef = useRef(libraryProfile);
  libraryProfileRef.current = libraryProfile;

  const [category, setCategory] = useState<ArtifactCategoryFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | ArtifactSource>("all");
  const [projectFilterState, setProjectFilterState] = useState<{ profile: string; value: string }>({
    profile: libraryProfile,
    value: "",
  });
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedSlug, setSelectedSlug] = useState<string | null>(urlSlug);
  const selectedIdentity = `${libraryProfile}:${selectedSlug ?? ""}`;
  const [versionState, setVersionState] = useState<{ identity: string; version: number | null }>({
    identity: selectedIdentity,
    version: null,
  });
  const [viewState, setViewState] = useState<{ identity: string; view: ArtifactViewMode }>({
    identity: selectedIdentity,
    view: "preview",
  });
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState<number | undefined>(undefined);
  const [drawerResizing, setDrawerResizing] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const closingSnapshotRef = useRef<{
    slug: string;
    profile: string;
    detail: ArtifactDetail | null;
    version: number | null;
    view: ArtifactViewMode;
  } | null>(null);
  const [knownProjectsState, setKnownProjectsState] = useState<{ profile: string; list: string[] }>({
    profile: libraryProfile,
    list: [],
  });
  const [knownCountsState, setKnownCountsState] = useState<{
    profile: string;
    counts: Record<string, number> | undefined;
  }>({
    profile: libraryProfile,
    counts: undefined,
  });

  const projectFilter =
    projectFilterState.profile === libraryProfile ? projectFilterState.value : "";
  const setProjectFilter = useCallback(
    (next: string) => setProjectFilterState({ profile: libraryProfileRef.current, value: next }),
    [],
  );
  const knownProjects =
    knownProjectsState.profile === libraryProfile ? knownProjectsState.list : [];
  const knownCountsByKind =
    knownCountsState.profile === libraryProfile ? knownCountsState.counts : undefined;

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

  const selectedSlugRef = useRef<string | null>(selectedSlug);
  selectedSlugRef.current = selectedSlug;

  const { confirm } = useConfirm();
  const capabilities = useArtifactCapabilities(libraryProfile);
  const lastUrlTargetRef = useRef<string>(`${urlProfile ?? ""}:${urlSlug ?? ""}`);
  const prevActiveProfileRef = useRef(activeProfile);

  useEffect(() => {
    if (prevActiveProfileRef.current !== activeProfile) {
      prevActiveProfileRef.current = activeProfile;
      setSelectedSlug(null);
      setVersionState({ identity: `${activeProfile}:`, version: null });
      setViewState({ identity: `${activeProfile}:`, view: "preview" });
      setLightboxIndex(null);
      setProjectFilterState({ profile: activeProfile, value: "" });
      setKnownProjectsState({ profile: activeProfile, list: [] });
      setKnownCountsState({ profile: activeProfile, counts: undefined });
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
      setSelectedSlug(urlSlug);
      const nextIdentity = `${urlProfile || activeProfile}:${urlSlug ?? ""}`;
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

  const listQuery = useInfiniteArtifactsList(
    {
      q: debouncedQuery || undefined,
      kind: activeTab.kindParam,
      source: sourceFilter,
      project: projectFilter || undefined,
      limit: ARTIFACTS_LIBRARY_PAGE_SIZE,
      profile: libraryProfile,
    },
    { enabled: capabilities.artifactsSupported },
  );

  const detailQuery = useArtifactDetail(selectedSlug, {
    enabled: capabilities.artifactsSupported && Boolean(selectedSlug),
    profile: libraryProfile,
  });

  const isSandboxCompatible = libraryProfile === activeProfile;
  const sandboxQuery = useArtifactSandboxInfo(
    isSandboxCompatible && capabilities.artifactsSupported,
  );
  const sandboxInfo = isSandboxCompatible ? sandboxQuery.data : null;
  const reindexMutation = useReindexArtifacts();
  const deleteMutation = useDeleteArtifact();

  const pages = listQuery.data?.pages;
  const items = useMemo(() => {
    if (!pages || pages.length === 0) return [];
    const seen = new Set<string>();
    const out: ArtifactSummary[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (seen.has(item.slug)) continue;
        seen.add(item.slug);
        out.push(item);
      }
    }
    return out;
  }, [pages]);
  const latestPage = pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
  const firstPage = pages?.[0];
  const latestProjects = latestPage?.projects ?? firstPage?.projects;
  useEffect(() => {
    if (latestProjects && latestProjects.length > 0) {
      setKnownProjectsState({ profile: libraryProfile, list: latestProjects });
    }
  }, [latestProjects, libraryProfile]);
  const projects = latestProjects?.length ? latestProjects : knownProjects;
  const latestCountsByKind = latestPage?.counts_by_kind ?? firstPage?.counts_by_kind;
  useEffect(() => {
    if (latestCountsByKind) {
      setKnownCountsState({ profile: libraryProfile, counts: latestCountsByKind });
    }
  }, [latestCountsByKind, libraryProfile]);
  const countsByKind = latestCountsByKind ?? knownCountsByKind;
  const totalCount = Math.max(latestPage?.total ?? firstPage?.total ?? 0, items.length);
  const pageCount = pages?.length ?? 0;

  const handleLoadMore = useCallback(() => {
    if (listQuery.isFetching) return;
    void listQuery.fetchNextPage({ cancelRefetch: false });
  }, [listQuery]);

  const imageItems = useMemo<Array<{ summary: ArtifactSummary; lightbox: ImageLightboxItem }>>(() => {
    return items
      .filter((item) => item.kind === "image")
      .map((item) => {
        let src = "";
        try {
          src = resolveArtifactFileUrl(sandboxInfo, {
            slug: item.slug,
            version: item.current_version,
            path: item.entry_file,
            profile: libraryProfile,
          });
        } catch {
          src = "";
        }
        return {
          summary: item,
          lightbox: { title: item.title, src },
        };
      });
  }, [items, libraryProfile, sandboxInfo]);

  const selectArtifact = useCallback(
    (slug: string | null) => {
      if (slug) recordFeatureUsed("artifacts_hub");
      const nextIdentity = `${libraryProfileRef.current}:${slug ?? ""}`;
      lastUrlTargetRef.current = `${urlProfile ?? ""}:${slug ?? ""}`;
      setSelectedSlug(slug);
      setVersionState({ identity: nextIdentity, version: null });
      setViewState({ identity: nextIdentity, view: "preview" });
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (slug) next.set("slug", slug);
          else next.delete("slug");
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams, urlProfile],
  );

  const filterKey = `${libraryProfile}|${category}|${sourceFilter}|${projectFilter}|${debouncedQuery}`;
  const prevFilterKeyRef = useRef(filterKey);
  const pendingFilterVerifyRef = useRef<string | null>(null);

  useEffect(() => {
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      pendingFilterVerifyRef.current = filterKey;
    }
    if (
      pendingFilterVerifyRef.current === filterKey &&
      listQuery.isSuccess &&
      !listQuery.isFetching
    ) {
      pendingFilterVerifyRef.current = null;
      if (selectedSlug && !items.some((item) => item.slug === selectedSlug)) {
        selectArtifact(null);
      }
    }
  }, [filterKey, items, listQuery.isFetching, listQuery.isSuccess, selectArtifact, selectedSlug]);

  // Close the right preview drawer on Escape unless an IME composition,
  // editable input, or inner overlay (export popover, confirm dialog, lightbox,
  // or fullscreen slides deck) handles Escape first.
  useEffect(() => {
    if (!selectedSlug) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      if (event.defaultPrevented) return;
      if (lightboxIndex !== null) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper], [data-testid="artifact-slides-renderer"][data-fullscreen="true"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      selectArtifact(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxIndex, selectArtifact, selectedSlug]);

  const handleReindex = async () => {
    const ownerProfile = libraryProfile;
    setStatusNotice(null);
    try {
      const res = await reindexMutation.mutateAsync({ full: true, profile: ownerProfile });
      if (libraryProfileRef.current !== ownerProfile) return;
      setStatusNotice(
        `索引重建完成：扫描 ${res.scanned_sessions} 个会话，收录 ${res.indexed_artifacts} 个产物（耗时 ${Math.round(res.duration_ms)} ms）。`,
      );
    } catch (error) {
      if (libraryProfileRef.current !== ownerProfile) return;
      setStatusNotice(
        `重建索引失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const handleDelete = async (artifact: ArtifactDetail, queriedOwnerProfile: string) => {
    // Always delete from the queried `queriedOwnerProfile` (NEVER trust `artifact.profile`
    // from manifest JSON, which on cloned profiles still points to the source profile!).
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
      if (selectedSlugRef.current === targetSlug && libraryProfileRef.current === ownerProfile) {
        selectArtifact(null);
      }
      setStatusNotice(`已删除产物「${targetTitle}」。`);
    } catch (error) {
      setStatusNotice(
        `删除产物失败：${error instanceof Error ? error.message : String(error)}`,
      );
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

  const isSplit = Boolean(selectedSlug);
  if (selectedSlug) {
    const activeDetail =
      detailQuery.data && detailQuery.data.slug === selectedSlug ? detailQuery.data : null;
    closingSnapshotRef.current = {
      slug: selectedSlug,
      profile: libraryProfile,
      detail: activeDetail ?? (closingSnapshotRef.current?.slug === selectedSlug ? closingSnapshotRef.current.detail : null),
      version: selectedVersion,
      view: drawerView,
    };
  }

  return (
    <div className={s.page} data-testid="artifacts-library-page">
      <TopBar
        title="产物库"
        sub={
          capabilities.artifactsSupported
            ? `${urlProfile && urlProfile !== activeProfile ? `档案 ${urlProfile} · ` : ""}${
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
          <section className={s.filters} aria-label="产物筛选与检索">
            <div className={s.filterPrimary}>
              <div className={s.seg} role="tablist" aria-label="产物类型分类">
                {ARTIFACT_CATEGORY_TABS.map((tab) => {
                  const count = countForCategory(tab, countsByKind, totalCount);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={category === tab.id}
                      className={s.segItem}
                      data-active={category === tab.id ? "true" : undefined}
                      onClick={() => setCategory(tab.id)}
                    >
                      <span>{tab.label}</span>
                      {countsByKind && count > 0 ? <span className={s.segCount}>{count}</span> : null}
                    </button>
                  );
                })}
              </div>

              <div className={s.seg} role="group" aria-label="来源筛选">
                {(
                  [
                    { value: "all", label: "全部来源" },
                    { value: "published", label: "已发布" },
                    { value: "auto", label: "自动收纳" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={s.segItem}
                    data-active={sourceFilter === opt.value ? "true" : undefined}
                    onClick={() => setSourceFilter(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={s.filterEnd}>
              <label className={s.searchBox}>
                <ChatSearchIcon size={16} aria-hidden="true" />
                <input
                  className={s.searchInput}
                  type="search"
                  placeholder="搜索产物标题、摘要或代码…"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (searchInput) {
                      event.preventDefault();
                      setSearchInput("");
                    } else {
                      event.currentTarget.blur();
                    }
                  }}
                />
              </label>

              <select
                className={s.select}
                aria-label="按项目筛选"
                value={projectFilter}
                onChange={(event) => setProjectFilter(event.target.value)}
              >
                <option value="">全部项目</option>
                {projects.map((proj) => (
                  <option key={proj} value={proj}>
                    {proj}
                  </option>
                ))}
              </select>

              <button
                type="button"
                className={s.toolbarIconBtn}
                aria-label="刷新"
                title="刷新产物列表"
                onClick={() => void listQuery.refetch()}
                disabled={listQuery.isFetching}
              >
                <ImRefreshIcon size={16} aria-hidden="true" />
              </button>

              <button
                type="button"
                className={s.toolbarIconBtn}
                aria-label={reindexMutation.isPending ? "重建索引中…" : "重建索引"}
                title={reindexMutation.isPending ? "重建索引中…" : "重建索引"}
                onClick={() => void handleReindex()}
                disabled={reindexMutation.isPending}
              >
                <AiDatabaseIcon size={16} aria-hidden="true" />
              </button>
            </div>
          </section>

          {statusNotice ? (
            <div className={s.statusBar} role="status">
              <span>{statusNotice}</span>
              <button
                type="button"
                className={s.closeBtn}
                aria-label="关闭提示"
                onClick={() => setStatusNotice(null)}
              >
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div ref={workspaceRef} className={s.workspace}>
            <main
              className={s.listPane}
              data-split={isSplit ? "true" : undefined}
              data-resizing={drawerResizing ? "true" : undefined}
            >
              {listQuery.isLoading ? (
                <LoadingState variant="block" label="正在加载产物库…" />
              ) : listQuery.isError && items.length === 0 ? (
                <div className={s.emptyPane}>
                  <div className={s.emptyTitle}>加载产物库失败</div>
                  <div className={s.emptyDesc}>
                    {listQuery.error instanceof Error ? listQuery.error.message : "未知错误"}
                  </div>
                  <button
                    type="button"
                    className={s.toolbarBtn}
                    onClick={() => void listQuery.refetch()}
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
                <div
                  className={s.imageGrid}
                  data-split={isSplit ? "true" : undefined}
                  data-testid="artifacts-image-grid"
                >
                  {imageItems.map((entry, idx) => (
                    <div
                      key={entry.summary.slug}
                      className={s.imageTile}
                      data-active={selectedSlug === entry.summary.slug ? "true" : undefined}
                    >
                      <button
                        type="button"
                        className={s.imageTileThumbBtn}
                        onClick={() => setLightboxIndex(idx)}
                        aria-label={`全屏查看图片：${entry.summary.title}`}
                      >
                        <img
                          className={s.imageTileThumb}
                          src={entry.lightbox.src}
                          alt={entry.summary.title}
                          loading="lazy"
                        />
                      </button>
                      <div className={s.imageTileFooter}>
                        <button
                          type="button"
                          className={s.imageTileTitleBtn}
                          onClick={() => selectArtifact(entry.summary.slug)}
                          title={entry.summary.title}
                        >
                          {entry.summary.title}
                        </button>
                        <span className={s.kindBadge}>v{entry.summary.current_version}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  className={s.cardGrid}
                  data-split={isSplit ? "true" : undefined}
                  data-testid="artifacts-card-grid"
                >
                  {items.map((item) => {
                    const summaryText = resolveCardSummaryFallback(item);
                    const metaText = formatCardMetaParts(item).join(" · ");
                    return (
                      <button
                        key={item.slug}
                        type="button"
                        className={s.card}
                        data-testid={`artifact-gallery-card-${item.slug}`}
                        data-artifact-kind={item.kind}
                        data-active={selectedSlug === item.slug ? "true" : undefined}
                        onClick={() => selectArtifact(item.slug)}
                      >
                        <ArtifactThumbnail
                          item={item}
                          profile={libraryProfile}
                          sandboxInfo={sandboxInfo}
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
              (listQuery.hasNextPage ||
                listQuery.isFetchNextPageError ||
                pageCount > 1 ||
                totalCount > items.length) ? (
                <div className={s.paginationBar} data-testid="artifacts-pagination-footer">
                  <span className={s.paginationMeta}>
                    {listQuery.hasNextPage
                      ? `已加载 ${items.length} / 共 ${totalCount} 项`
                      : `已加载全部 ${items.length} / 共 ${totalCount} 项`}
                  </span>
                  {listQuery.isFetchNextPageError ? (
                    <div className={s.paginationActions}>
                      <span className={s.paginationError} role="alert">
                        加载更多失败：
                        {listQuery.error instanceof Error ? listQuery.error.message : "未知错误"}
                      </span>
                      <button
                        type="button"
                        className={s.toolbarBtn}
                        data-testid="artifacts-load-more-btn"
                        onClick={handleLoadMore}
                        disabled={listQuery.isFetching}
                      >
                        {listQuery.isFetchingNextPage ? "正在加载更多…" : listQuery.isFetching ? "正在刷新…" : "重试加载更多"}
                      </button>
                    </div>
                  ) : listQuery.hasNextPage ? (
                    <button
                      type="button"
                      className={s.toolbarBtn}
                      data-testid="artifacts-load-more-btn"
                      onClick={handleLoadMore}
                      disabled={listQuery.isFetching}
                    >
                      {listQuery.isFetchingNextPage
                        ? "正在加载更多…"
                        : listQuery.isFetching
                          ? "正在刷新…"
                          : `加载更多（剩余 ${Math.max(0, totalCount - items.length)} 项）`}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </main>

            <ArtifactsDrawerShell
              activeKey={selectedSlug}
              workspaceWidth={workspaceWidth}
              onResizingChange={setDrawerResizing}
              onClose={() => selectArtifact(null)}
              renderContent={(displayedSlug) => {
                const isLive = selectedSlug === displayedSlug;
                const snapshot =
                  closingSnapshotRef.current?.slug === displayedSlug
                    ? closingSnapshotRef.current
                    : null;
                const shownDetail = isLive
                  ? detailQuery.data?.slug === displayedSlug
                    ? detailQuery.data
                    : null
                  : snapshot?.detail ?? null;
                const shownProfile = isLive ? libraryProfile : snapshot?.profile ?? libraryProfile;
                const shownVersion = isLive ? selectedVersion : snapshot?.version ?? null;
                const shownView = isLive ? drawerView : snapshot?.view ?? "preview";
                const fallbackItem = items.find((item) => item.slug === displayedSlug);

                const headerTitle = shownDetail?.title ?? fallbackItem?.title ?? displayedSlug;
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

          {lightboxIndex !== null && imageItems.length > 0 ? (
            <ImageLightbox
              items={imageItems.map((entry) => entry.lightbox)}
              index={lightboxIndex}
              onIndexChange={setLightboxIndex}
              onClose={() => setLightboxIndex(null)}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
