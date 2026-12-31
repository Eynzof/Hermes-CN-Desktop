import { AiDatabaseIcon, ChatSearchIcon, CtrlCloseIcon, ImRefreshIcon } from "@hermes/icons";
import type { ArtifactSource } from "@hermes/protocol";
import {
  ALL_PROFILES_FILTER,
  profileBadgeLabel,
  profileDisplayLabel,
  type OwnedArtifactSummary,
} from "@/hooks/use-artifacts-multi-profile";
import { formatOperationError } from "@/lib/error-normalizer";
import { resolvePreviewImageSrc, type PreviewItem } from "@/features/preview";
import {
  ARTIFACT_CATEGORY_TABS,
  countForCategory,
  type ArtifactCategoryFilter,
} from "./artifact-meta";
import s from "./artifacts-library.module.css";

export interface ArtifactsLibraryToolbarProps {
  category: ArtifactCategoryFilter;
  onCategoryChange: (next: ArtifactCategoryFilter) => void;
  sourceFilter: "all" | ArtifactSource;
  onSourceFilterChange: (next: "all" | ArtifactSource) => void;
  searchInput: string;
  onSearchInputChange: (next: string) => void;
  profileNames: readonly string[];
  profileFilter: string;
  onProfileFilterChange: (next: string) => void;
  projects: readonly string[];
  projectFilter: string;
  onProjectFilterChange: (next: string) => void;
  countsByKind: Record<string, number> | undefined;
  totalCount: number;
  isFetching: boolean;
  onRefresh: () => void;
  isReindexing: boolean;
  onReindex: () => void;
}

export function ArtifactsLibraryToolbar({
  category,
  onCategoryChange,
  sourceFilter,
  onSourceFilterChange,
  searchInput,
  onSearchInputChange,
  profileNames,
  profileFilter,
  onProfileFilterChange,
  projects,
  projectFilter,
  onProjectFilterChange,
  countsByKind,
  totalCount,
  isFetching,
  onRefresh,
  isReindexing,
  onReindex,
}: ArtifactsLibraryToolbarProps) {
  const showProfileSelect = profileNames.length > 1;

  return (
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
                onClick={() => onCategoryChange(tab.id)}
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
              onClick={() => onSourceFilterChange(opt.value)}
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
            onChange={(event) => onSearchInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (searchInput) {
                event.preventDefault();
                onSearchInputChange("");
              } else {
                event.currentTarget.blur();
              }
            }}
          />
        </label>

        {showProfileSelect ? (
          <select
            className={s.select}
            aria-label="按档案筛选"
            value={profileFilter}
            onChange={(event) => onProfileFilterChange(event.target.value)}
          >
            <option value={ALL_PROFILES_FILTER}>全部档案</option>
            {profileNames.map((name) => (
              <option key={name} value={name}>
                {profileDisplayLabel(name)}
              </option>
            ))}
          </select>
        ) : null}

        <select
          className={s.select}
          aria-label="按项目筛选"
          value={projectFilter}
          onChange={(event) => onProjectFilterChange(event.target.value)}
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
          onClick={onRefresh}
          disabled={isFetching}
        >
          <ImRefreshIcon size={16} aria-hidden="true" />
        </button>

        <button
          type="button"
          className={s.toolbarIconBtn}
          aria-label={isReindexing ? "重建索引中…" : "重建索引"}
          title={isReindexing ? "重建索引中…" : "重建索引"}
          onClick={onReindex}
          disabled={isReindexing}
        >
          <AiDatabaseIcon size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

export interface ArtifactsLibraryPaginationProps {
  loadedCount: number;
  totalCount: number;
  hasNextPage: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  error: unknown;
  onLoadMore: () => void;
}

export function ArtifactsLibraryPagination({
  loadedCount,
  totalCount,
  hasNextPage,
  isFetching,
  isFetchingNextPage,
  isFetchNextPageError,
  error,
  onLoadMore,
}: ArtifactsLibraryPaginationProps) {
  return (
    <div className={s.paginationBar} data-testid="artifacts-pagination-footer">
      <span className={s.paginationMeta}>
        {hasNextPage
          ? `已加载 ${loadedCount} / 共 ${totalCount} 项`
          : `已加载全部 ${loadedCount} / 共 ${totalCount} 项`}
      </span>
      {isFetchNextPageError ? (
        <div className={s.paginationActions}>
          <span className={s.paginationError} role="alert">
            {formatOperationError(error, "加载更多")}
          </span>
          <button
            type="button"
            className={s.toolbarBtn}
            data-testid="artifacts-load-more-btn"
            onClick={onLoadMore}
            disabled={isFetching}
          >
            {isFetchingNextPage ? "正在加载更多…" : isFetching ? "正在刷新…" : "重试加载更多"}
          </button>
        </div>
      ) : hasNextPage ? (
        <button
          type="button"
          className={s.toolbarBtn}
          data-testid="artifacts-load-more-btn"
          onClick={onLoadMore}
          disabled={isFetching}
        >
          {isFetchingNextPage
            ? "正在加载更多…"
            : isFetching
              ? "正在刷新…"
              : `加载更多（剩余 ${Math.max(0, totalCount - loadedCount)} 项）`}
        </button>
      ) : null}
    </div>
  );
}

export interface ArtifactsLibraryStatusBannersProps {
  statusNotice: string | null;
  onDismissStatusNotice: () => void;
  partialFailedProfiles: readonly string[];
  partialError: unknown;
  isFetching: boolean;
  onRetryPartial: () => void;
}

export function ArtifactsLibraryStatusBanners({
  statusNotice,
  onDismissStatusNotice,
  partialFailedProfiles,
  partialError,
  isFetching,
  onRetryPartial,
}: ArtifactsLibraryStatusBannersProps) {
  const failedLabels = partialFailedProfiles.map(profileDisplayLabel).join("、");
  const partialReason =
    partialError instanceof Error && partialError.message ? `：${partialError.message}` : "";

  return (
    <>
      {statusNotice ? (
        <div className={s.statusBar} role="status">
          <span>{statusNotice}</span>
          <button
            type="button"
            className={s.closeBtn}
            aria-label="关闭提示"
            onClick={onDismissStatusNotice}
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {partialFailedProfiles.length > 0 ? (
        <div
          className={s.statusBar}
          data-tone="warn"
          data-testid="artifacts-partial-error-banner"
          role="status"
        >
          <span>{`部分档案加载失败（${failedLabels}）${partialReason}，其余档案产物已正常展示。`}</span>
          <button
            type="button"
            className={s.toolbarBtn}
            disabled={isFetching}
            onClick={onRetryPartial}
          >
            重试
          </button>
        </div>
      ) : null}
    </>
  );
}

export interface ArtifactsImageGridProps {
  imageItems: ReadonlyArray<{ entry: OwnedArtifactSummary; preview: PreviewItem }>;
  isSplit: boolean;
  isAllProfilesMode: boolean;
  selectedKey: string | null;
  onOpenPreview: (index: number, triggerEl?: HTMLElement | null) => void;
  onSelectArtifact: (target: { slug: string; profile: string }) => void;
}

export function ArtifactsImageGrid({
  imageItems,
  isSplit,
  isAllProfilesMode,
  selectedKey,
  onOpenPreview,
  onSelectArtifact,
}: ArtifactsImageGridProps) {
  return (
    <div
      className={s.imageGrid}
      data-split={isSplit ? "true" : undefined}
      data-testid="artifacts-image-grid"
    >
      {imageItems.map(({ entry, preview }, idx) => (
        <div
          key={entry.key}
          className={s.imageTile}
          data-active={selectedKey === entry.key ? "true" : undefined}
        >
          <button
            type="button"
            className={s.imageTileThumbBtn}
            onClick={(event) => onOpenPreview(idx, event.currentTarget)}
            aria-label={`全屏查看图片：${entry.item.title}`}
          >
            <img
              className={s.imageTileThumb}
              src={resolvePreviewImageSrc(preview) ?? ""}
              alt={entry.item.title}
              loading="lazy"
            />
          </button>
          <div className={s.imageTileFooter}>
            <button
              type="button"
              className={s.imageTileTitleBtn}
              onClick={() =>
                onSelectArtifact({ slug: entry.item.slug, profile: entry.ownerProfile })
              }
              title={entry.item.title}
            >
              {entry.item.title}
            </button>
            {isAllProfilesMode ? (
              <span className={s.profileBadge} data-testid="artifact-card-profile-badge">
                {profileBadgeLabel(entry.ownerProfile)}
              </span>
            ) : null}
            <span className={s.kindBadge}>v{entry.item.current_version}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
