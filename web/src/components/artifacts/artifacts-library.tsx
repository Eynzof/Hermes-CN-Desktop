import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Code2,
  Database,
  FileText,
  Globe,
  Image as ImageIcon,
  Layers,
  Link2,
  Package,
  Presentation,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { LoadingState } from "@hermes/shared-ui";
import type { ArtifactDetail, ArtifactKind, ArtifactSource, ArtifactSummary } from "@hermes/protocol";
import { TopBar } from "@/components/top-bar/top-bar";
import {
  useArtifactCapabilities,
  useArtifactDetail,
  useArtifactSandboxInfo,
  useArtifactsList,
  useDeleteArtifact,
  useReindexArtifacts,
} from "@/hooks/use-artifacts";
import { formatBytes } from "@/lib/preview-rail";
import { useConfirm } from "@/lib/use-confirm";
import {
  ARTIFACT_CATEGORY_TABS,
  ARTIFACT_KIND_LABELS,
  ARTIFACT_SOURCE_LABELS,
  countForCategory,
  formatArtifactTime,
  resolveArtifactFileUrl,
  type ArtifactCategoryFilter,
} from "./artifact-meta";
import { ArtifactRenderer } from "./artifact-renderer";
import { ImageLightbox, type ImageLightboxItem } from "./image-renderer";
import s from "./artifacts-library.module.css";

function KindIcon({ kind }: { kind: ArtifactKind }) {
  switch (kind) {
    case "page":
      return <Globe size={16} aria-hidden="true" />;
    case "slides":
      return <Presentation size={16} aria-hidden="true" />;
    case "markdown":
      return <FileText size={16} aria-hidden="true" />;
    case "code":
      return <Code2 size={16} aria-hidden="true" />;
    case "svg":
      return <Sparkles size={16} aria-hidden="true" />;
    case "image":
      return <ImageIcon size={16} aria-hidden="true" />;
    case "pdf":
      return <FileText size={16} aria-hidden="true" />;
    case "files":
      return <Layers size={16} aria-hidden="true" />;
    case "link":
      return <Link2 size={16} aria-hidden="true" />;
    default:
      return <Package size={16} aria-hidden="true" />;
  }
}

export function ArtifactsLibrary() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSlug = searchParams.get("slug")?.trim() || null;

  const [category, setCategory] = useState<ArtifactCategoryFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | ArtifactSource>("all");
  const [projectFilter, setProjectFilter] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selectedSlug, setSelectedSlug] = useState<string | null>(urlSlug);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [knownProjects, setKnownProjects] = useState<string[]>([]);

  const { confirm } = useConfirm();
  const capabilities = useArtifactCapabilities();

  useEffect(() => {
    if (urlSlug && urlSlug !== selectedSlug) {
      setSelectedSlug(urlSlug);
      setSelectedVersion(null);
    }
  }, [selectedSlug, urlSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const activeTab = useMemo(
    () => ARTIFACT_CATEGORY_TABS.find((tab) => tab.id === category) ?? ARTIFACT_CATEGORY_TABS[0],
    [category],
  );

  const listQuery = useArtifactsList(
    {
      q: debouncedQuery || undefined,
      kind: activeTab.kindParam,
      source: sourceFilter,
      project: projectFilter || undefined,
      limit: 100,
    },
    { enabled: capabilities.artifactsSupported },
  );

  const detailQuery = useArtifactDetail(selectedSlug, {
    enabled: capabilities.artifactsSupported && Boolean(selectedSlug),
  });

  const sandboxQuery = useArtifactSandboxInfo(capabilities.artifactsSupported);
  const reindexMutation = useReindexArtifacts();
  const deleteMutation = useDeleteArtifact();

  const items = listQuery.data?.items ?? [];
  useEffect(() => {
    if (listQuery.data?.projects && listQuery.data.projects.length > 0) {
      setKnownProjects(listQuery.data.projects);
    }
  }, [listQuery.data?.projects]);
  const projects = listQuery.data?.projects?.length ? listQuery.data.projects : knownProjects;
  const countsByKind = listQuery.data?.counts_by_kind;
  const totalCount = listQuery.data?.total ?? items.length;

  const imageItems = useMemo<Array<{ summary: ArtifactSummary; lightbox: ImageLightboxItem }>>(() => {
    return items
      .filter((item) => item.kind === "image")
      .map((item) => {
        let src = "";
        try {
          src = resolveArtifactFileUrl(sandboxQuery.data, {
            slug: item.slug,
            version: item.current_version,
            path: item.entry_file,
          });
        } catch {
          src = "";
        }
        return {
          summary: item,
          lightbox: { title: item.title, src },
        };
      });
  }, [items, sandboxQuery.data]);

  const selectArtifact = (slug: string | null) => {
    setSelectedSlug(slug);
    setSelectedVersion(null);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (slug) next.set("slug", slug);
        else next.delete("slug");
        return next;
      },
      { replace: true },
    );
  };

  const handleReindex = async () => {
    setStatusNotice(null);
    try {
      const res = await reindexMutation.mutateAsync({ full: true });
      setStatusNotice(
        `索引重建完成：扫描 ${res.scanned_sessions} 个会话，收录 ${res.indexed_artifacts} 个产物（耗时 ${Math.round(res.duration_ms)} ms）。`,
      );
    } catch (error) {
      setStatusNotice(
        `重建索引失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const handleDelete = async (artifact: ArtifactDetail) => {
    const ok = await confirm({
      title: `删除产物「${artifact.title}」`,
      body: "删除后将移除该产物的所有历史版本与索引记录，此操作不可撤销。",
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteMutation.mutateAsync({ slug: artifact.slug });
      if (selectedSlug === artifact.slug) {
        selectArtifact(null);
      }
      setStatusNotice(`已删除产物「${artifact.title}」。`);
    } catch (error) {
      setStatusNotice(
        `删除产物失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  return (
    <div className={s.page} data-testid="artifacts-library-page">
      <TopBar
        title="产物库"
        sub={
          capabilities.artifactsSupported
            ? `集中浏览、检索和预览所有页面、幻灯片、文档、代码与媒体产物（共 ${totalCount} 项）`
            : "产物库需要最新版 Hermes CN 内核支持"
        }
      />

      {capabilities.isChecking ? (
        <LoadingState variant="block" label="正在检测内核产物库能力…" />
      ) : capabilities.needsKernelUpgrade ? (
        <div className={s.emptyPane} data-testid="artifacts-kernel-upgrade-notice">
          <Package size={32} aria-hidden="true" />
          <div className={s.emptyTitle}>当前内核暂不支持产物库</div>
          <div className={s.emptyDesc}>
            连接的 Hermes 内核尚未启用 <code>/api/artifacts</code> 资料库接口（例如旧版 cn.13 内核）。
            请升级至最新 Hermes CN 内核后再使用全站产物库、多版本管理与全文检索。
          </div>
        </div>
      ) : (
        <>
          <section className={s.filters} aria-label="产物筛选与检索">
            <div className={s.filterRow}>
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
                      {countsByKind ? <span className={s.segCount}>{count}</span> : null}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={s.filterRow}>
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

              <label className={s.searchBox}>
                <Search size={16} aria-hidden="true" />
                <input
                  className={s.searchInput}
                  type="search"
                  placeholder="FTS5 全文检索标题、摘要、代码…"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                />
              </label>

              <button
                type="button"
                className={s.toolbarBtn}
                onClick={() => void listQuery.refetch()}
                disabled={listQuery.isFetching}
              >
                <RefreshCw size={12} aria-hidden="true" />
                刷新
              </button>

              <button
                type="button"
                className={s.toolbarBtn}
                onClick={() => void handleReindex()}
                disabled={reindexMutation.isPending}
              >
                <Database size={12} aria-hidden="true" />
                {reindexMutation.isPending ? "重建中…" : "重建索引"}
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
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div className={s.workspace}>
            <main className={s.listPane}>
              {listQuery.isLoading ? (
                <LoadingState variant="block" label="正在加载产物库…" />
              ) : listQuery.isError ? (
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
                  <Package size={32} aria-hidden="true" />
                  <div className={s.emptyTitle}>暂无匹配的产物</div>
                  <div className={s.emptyDesc}>
                    在对话中生成 HTML 页面、幻灯片、SVG 图表、长代码或发布产物后，它们会自动汇集到这里。
                  </div>
                </div>
              ) : category === "image" ? (
                <div className={s.imageGrid} data-testid="artifacts-image-grid">
                  {imageItems.map((entry, idx) => (
                    <div key={entry.summary.slug} className={s.imageTile}>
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
                        <span className={s.badge}>v{entry.summary.current_version}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={s.cardGrid} data-testid="artifacts-card-grid">
                  {items.map((item) => (
                    <button
                      key={item.slug}
                      type="button"
                      className={s.card}
                      data-active={selectedSlug === item.slug ? "true" : undefined}
                      onClick={() => selectArtifact(item.slug)}
                    >
                      <div className={s.cardHead}>
                        <div className={s.cardTitleWrap}>
                          <KindIcon kind={item.kind} />
                          <span className={s.cardTitle} title={item.title}>
                            {item.title}
                          </span>
                        </div>
                        <span className={s.badge}>v{item.current_version}</span>
                      </div>

                      <div className={s.cardBadges}>
                        <span className={s.badge}>{ARTIFACT_KIND_LABELS[item.kind]}</span>
                        <span
                          className={`${s.badge} ${item.source === "published" ? s.badgePublished : ""}`}
                        >
                          {ARTIFACT_SOURCE_LABELS[item.source]}
                        </span>
                        {item.project ? <span className={s.badge}>{item.project}</span> : null}
                      </div>

                      {item.summary ? <div className={s.cardSummary}>{item.summary}</div> : null}

                      <div className={s.cardMeta}>
                        <span>{item.entry_file}</span>
                        <span>·</span>
                        <span>{formatBytes(item.size_bytes)}</span>
                        <span>·</span>
                        <span>{formatArtifactTime(item.updated_at)}</span>
                        {item.session_title ? (
                          <>
                            <span>·</span>
                            <span>{item.session_title}</span>
                          </>
                        ) : null}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </main>

            {selectedSlug ? (
              <aside className={s.drawer} aria-label="产物预览抽屉" data-testid="artifacts-preview-drawer">
                <div className={s.drawerHeader}>
                  <div className={s.drawerTitleBlock}>
                    <div className={s.drawerTitle}>
                      {detailQuery.data?.title ?? selectedSlug}
                    </div>
                    <div className={s.drawerSub}>
                      {detailQuery.data
                        ? `${ARTIFACT_KIND_LABELS[detailQuery.data.kind]} · ${detailQuery.data.entry_file} · ${formatBytes(detailQuery.data.size_bytes)}`
                        : "加载详情中…"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={s.closeBtn}
                    aria-label="关闭预览抽屉"
                    onClick={() => selectArtifact(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                {detailQuery.isLoading ? (
                  <LoadingState variant="block" label="正在加载产物详情…" />
                ) : detailQuery.isError ? (
                  <div className={s.emptyPane}>
                    <div className={s.emptyTitle}>无法加载该产物</div>
                    <div className={s.emptyDesc}>
                      {detailQuery.error instanceof Error ? detailQuery.error.message : "未知错误"}
                    </div>
                  </div>
                ) : detailQuery.data ? (
                  <ArtifactRenderer
                    artifact={detailQuery.data}
                    version={selectedVersion}
                    onVersionChange={setSelectedVersion}
                    showBackToSession
                    onDelete={(art) => void handleDelete(art)}
                  />
                ) : null}
              </aside>
            ) : null}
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
