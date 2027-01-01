import { useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, EmptyState, Input, LoadingState } from "@hermes/shared-ui";
import {
  ChatSearchIcon,
  CtrlCloseIcon,
  DocBundleIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  SysInfoIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import type { PluginCatalogEntry } from "@hermes/protocol";
import { CatalogItemIcon } from "@/components/catalog";
import {
  CATALOG_PAGE_SIZE,
  CATEGORY_ORDER,
  categoryLabel,
  countCatalogCategories,
  filterCatalogEntries,
  isCatalogEntryInstalled,
  tierLabel,
  type CatalogTierFilter,
} from "./plugin-model";
import s from "@/routes/plugins.module.css";

export interface CatalogPanelProps {
  entries: readonly PluginCatalogEntry[];
  isLoading: boolean;
  isError: boolean;
  unsupported: boolean;
  bundledOnly?: boolean;
  errorText: string;
  busyCatalogName: string | null;
  onRetry: () => void;
  onSelect: (entry: PluginCatalogEntry) => void;
  onInstall: (entry: PluginCatalogEntry) => void;
  onUpdate: (entry: PluginCatalogEntry) => void;
}

const TIER_FILTERS: readonly { value: CatalogTierFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "curated", label: "官方与认证" },
  { value: "not_installed", label: "未安装" },
  { value: "installed", label: "已安装" },
];

export function CatalogPanel({
  entries,
  isLoading,
  isError,
  unsupported,
  bundledOnly = false,
  errorText,
  busyCatalogName,
  onRetry,
  onSelect,
  onInstall,
  onUpdate,
}: CatalogPanelProps) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [category, setCategory] = useState<string>("all");
  const [tierFilter, setTierFilter] = useState<CatalogTierFilter>("all");
  const [visibleCount, setVisibleCount] = useState(CATALOG_PAGE_SIZE);

  useEffect(() => {
    if (!searchInput.trim()) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setVisibleCount(CATALOG_PAGE_SIZE);
  }, [debouncedQuery, category, tierFilter]);

  const categoryCounts = useMemo(() => countCatalogCategories(entries), [entries]);

  const availableCategories = useMemo(() => {
    const knownOrder = new Set<string>(CATEGORY_ORDER);
    const extras = Object.keys(categoryCounts)
      .filter((key) => !knownOrder.has(key))
      .sort();
    return [
      ...CATEGORY_ORDER.filter((key) => (categoryCounts[key] ?? 0) > 0),
      ...extras,
    ];
  }, [categoryCounts]);

  const filtered = useMemo(
    () => filterCatalogEntries(entries, debouncedQuery, category, tierFilter),
    [entries, debouncedQuery, category, tierFilter],
  );

  const visibleEntries = useMemo(
    () => filtered.slice(0, visibleCount),
    [filtered, visibleCount],
  );
  const remaining = Math.max(0, filtered.length - visibleEntries.length);

  if (unsupported) {
    return (
      <EmptyState
        icon={<SysInfoIcon size={24} />}
        title="当前内核暂不支持在线插件目录"
        description="你连接的外部内核版本尚未提供插件目录接口。升级内核到最新版本后即可浏览并一键安装官方目录插件，仍可使用「从链接安装」添加自定义插件。"
        actions={
          <Button variant="outline" size="md" leadingIcon={<ImRefreshIcon size={16} />} onClick={onRetry}>
            重新检查
          </Button>
        }
      />
    );
  }

  if (isLoading) {
    return <LoadingState label="正在加载官方插件目录…" />;
  }

  if (isError) {
    return (
      <Alert
        tone="danger"
        title="插件目录加载失败"
        actions={
          <Button variant="outline" size="sm" leadingIcon={<ImRefreshIcon size={16} />} onClick={onRetry}>
            重试
          </Button>
        }
      >
        {errorText || "暂时无法读取插件目录，请检查网络或内核状态后重试。"}
      </Alert>
    );
  }

  return (
    <div className={s.catalogWrap}>
      <div className={s.filterToolbar}>
        <div className={s.searchBox}>
          <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
          <Input
            controlSize="md"
            className={s.searchInput}
            placeholder={`搜索 ${entries.length.toLocaleString("zh-CN")} 个目录插件、工具或作者…`}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            aria-label="搜索插件目录"
          />
          {searchInput ? (
            <button
              type="button"
              className={s.searchClear}
              onClick={() => {
                setSearchInput("");
                setDebouncedQuery("");
              }}
              aria-label="清空目录搜索"
            >
              <CtrlCloseIcon size={16} />
            </button>
          ) : null}
        </div>

        <div className={s.pillGroup} role="group" aria-label="按来源与安装状态筛选">
          {TIER_FILTERS.map((item) => {
            const active = tierFilter === item.value;
            return (
              <button
                key={item.value}
                type="button"
                className={s.filterPill}
                data-active={active ? "true" : undefined}
                aria-pressed={active}
                onClick={() => setTierFilter(item.value)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {availableCategories.length > 0 ? (
        <div className={s.categoryStrip} role="group" aria-label="按分类筛选插件">
          <button
            type="button"
            className={s.filterPill}
            data-active={category === "all" ? "true" : undefined}
            aria-pressed={category === "all"}
            onClick={() => setCategory("all")}
          >
            <span>全部分类</span>
            <span className={s.pillCount}>{entries.length}</span>
          </button>
          {availableCategories.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                className={s.filterPill}
                data-active={active ? "true" : undefined}
                aria-pressed={active}
                onClick={() => setCategory(cat)}
              >
                <span>{categoryLabel(cat)}</span>
                <span className={s.pillCount}>{categoryCounts[cat] ?? 0}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className={s.resultSummaryRow}>
        <span className={s.resultSummaryText} data-testid="catalog-result-summary">
          {filtered.length === entries.length
            ? `共 ${entries.length.toLocaleString("zh-CN")} 个目录插件，当前展示 ${visibleEntries.length} 个`
            : `找到 ${filtered.length.toLocaleString("zh-CN")} 个匹配插件，当前展示 ${visibleEntries.length} 个`}
        </span>
        {debouncedQuery || category !== "all" || tierFilter !== "all" ? (
          <button
            type="button"
            className={s.resetLink}
            onClick={() => {
              setSearchInput("");
              setDebouncedQuery("");
              setCategory("all");
              setTierFilter("all");
            }}
          >
            重置筛选
          </button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<DocBundleIcon size={24} />}
          title="没有匹配的目录插件"
          description="试试更换关键词、切换其他分类，或者清空筛选条件查看全部插件。"
          actions={
            <Button
              variant="outline"
              size="md"
              onClick={() => {
                setSearchInput("");
                setDebouncedQuery("");
                setCategory("all");
                setTierFilter("all");
              }}
            >
              清空筛选
            </Button>
          }
        />
      ) : (
        <>
          <div className={s.catalogGrid} data-testid="catalog-grid">
            {visibleEntries.map((entry) => {
              const isBusy = busyCatalogName === entry.name;
              const displayTitle = entry.title || entry.name;
              const entryInstalled = isCatalogEntryInstalled(entry);
              return (
                <article
                  key={entry.name}
                  className={s.catalogCard}
                  data-testid={`catalog-card-${entry.name}`}
                  onClick={() => onSelect(entry)}
                >
                  <div className={s.catalogCardHead}>
                    <div className={s.catalogCardIdentity}>
                      <CatalogItemIcon
                        name={entry.name}
                        title={displayTitle}
                        description={entry.description}
                        category={entry.category}
                        tags={entry.capabilities.provides_tools}
                        imageUrl={entry.image}
                        size={40}
                      />
                      <div className={s.catalogCardTitleWrap}>
                        <button
                          type="button"
                          className={s.cardTitleBtn}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelect(entry);
                          }}
                        >
                          <span className={s.cardTitle}>{displayTitle}</span>
                        </button>
                        {displayTitle !== entry.name ? (
                          <span className={s.cardSlug}>{entry.name}</span>
                        ) : null}
                      </div>
                    </div>
                    <div
                      className={s.catalogCardAction}
                      onClick={(event) => event.stopPropagation()}
                    >
                      {entryInstalled ? (
                        entry.update_available && !bundledOnly ? (
                          <Button
                            variant="soft"
                            tone="accent"
                            size="sm"
                            leadingIcon={<UiUpdateIcon size={16} />}
                            loading={isBusy}
                            onClick={() => onUpdate(entry)}
                            aria-label={`更新 ${displayTitle}`}
                          >
                            更新
                          </Button>
                        ) : (
                          <Badge size="md" tone="success" variant="soft">
                            已安装
                          </Badge>
                        )
                      ) : bundledOnly ? (
                        <Badge size="md" tone="neutral" variant="soft">
                          后续版本开放
                        </Badge>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          leadingIcon={<DocDownloadIcon size={16} />}
                          loading={isBusy}
                          onClick={() => onInstall(entry)}
                          aria-label={`安装 ${displayTitle}`}
                        >
                          安装
                        </Button>
                      )}
                    </div>
                  </div>

                  <p className={s.cardDesc}>
                    {entry.description || "点击查看插件详情与能力说明。"}
                  </p>

                  <div className={s.catalogCardFoot}>
                    <Badge
                      size="sm"
                      variant="soft"
                      tone={entry.tier === "official" ? "info" : "neutral"}
                    >
                      {tierLabel(entry.tier)}
                    </Badge>
                    <Badge size="sm" variant="outline">
                      {categoryLabel(entry.category)}
                    </Badge>
                    {entry.version ? (
                      <span className={s.catalogVersion}>v{entry.version}</span>
                    ) : null}
                    {entry.maintainer ? (
                      <span className={s.catalogMaintainer}>维护者：{entry.maintainer}</span>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>

          {remaining > 0 ? (
            <div className={s.loadMoreRow}>
              <Button
                variant="outline"
                size="md"
                onClick={() => setVisibleCount((current) => current + CATALOG_PAGE_SIZE)}
              >
                加载更多（剩余 {remaining.toLocaleString("zh-CN")} 个）
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
