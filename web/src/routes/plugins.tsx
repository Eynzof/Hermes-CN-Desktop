import { useCallback, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Alert,
  Button,
  EmptyState,
  Input,
  LoadingState,
  PageTabs,
  Switch,
  type PageTabItem,
} from "@hermes/shared-ui";
import {
  ChatSearchIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocBundleIcon,
  ImRefreshIcon,
  NavMarketplaceIcon,
  SysFailIcon,
  SysInfoIcon,
  SysSuccessIcon,
  SysWarnIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  BUNDLED_ONLY_NOTICE_TEXT,
  CatalogPanel,
  InstallUrlDialog,
  PluginCard,
  PluginDeleteDialog,
  PluginDetailDrawer,
  PluginReviewDialog,
  filterInstalledPlugins,
  formatPluginError,
  type InstalledFilter,
} from "@/components/plugins";
import { usePluginsController } from "@/components/plugins/use-plugins-controller";
import { SectionShell } from "./section-shell";
import s from "./plugins.module.css";

type PluginsTab = "installed" | "catalog";

function parsePluginsTab(raw: string | null): PluginsTab {
  return raw === "catalog" ? "catalog" : "installed";
}

export function PluginsRoute() {
  const profile = useActiveProfileName();
  return <PluginsRouteInner key={profile} profile={profile} />;
}

function PluginsRouteInner({ profile }: { profile: string }) {
  const ctrl = usePluginsController();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parsePluginsTab(searchParams.get("tab"));
  const setTab = useCallback(
    (next: PluginsTab) => {
      setSearchParams(
        (prev) => {
          const want = next === "catalog" ? "catalog" : null;
          if (prev.get("tab") === want) return prev;
          const params = new URLSearchParams(prev);
          if (want) params.set("tab", want);
          else params.delete("tab");
          return params;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const [installedSearch, setInstalledSearch] = useState("");
  const [installedFilter, setInstalledFilter] = useState<InstalledFilter>("all");

  const { installedSummary, catalogEntries } = ctrl;

  const filteredInstalled = useMemo(
    () => filterInstalledPlugins(installedSummary.items, installedSearch, installedFilter),
    [installedSummary.items, installedSearch, installedFilter],
  );

  const sub = ctrl.hubUnsupported
    ? "内核未支持"
    : ctrl.hubQuery.isError
      ? "读取失败"
      : ctrl.hubQuery.data
        ? `已启用 ${installedSummary.enabledCount} / ${installedSummary.items.length}`
        : ctrl.hubQuery.isLoading
          ? "加载中…"
          : "—";

  const tabItems: readonly PageTabItem<PluginsTab>[] = [
    {
      value: "installed",
      label: "已安装",
      icon: <DocBundleIcon size={16} />,
      count: ctrl.hubQuery.data ? installedSummary.items.length : undefined,
    },
    {
      value: "catalog",
      label: "插件目录",
      icon: <NavMarketplaceIcon size={16} />,
      count: ctrl.catalogQuery.data ? catalogEntries.length : undefined,
    },
  ];

  const installedFilterItems: readonly {
    value: InstalledFilter;
    label: string;
    count: number;
  }[] = [
    { value: "all", label: "全部", count: installedSummary.items.length },
    { value: "enabled", label: "已启用", count: installedSummary.enabledCount },
    { value: "disabled", label: "已停用", count: installedSummary.disabledCount },
    { value: "updatable", label: "可更新", count: installedSummary.installedUpdatableCount },
  ];

  return (
    <SectionShell
      title="插件"
      sub={sub}
      tabs={
        !ctrl.hubUnsupported ? (
          <PageTabs
            aria-label="插件视图切换"
            items={tabItems}
            value={tab}
            onValueChange={setTab}
          />
        ) : undefined
      }
    >
      <div className={s.pageWrap}>
        {ctrl.hubUnsupported ? (
          <EmptyState
            icon={<SysInfoIcon size={24} />}
            title="当前连接的内核暂不支持插件管理"
            description="你正在连接较早版本的外部内核，暂未开放插件管理中心接口。请将内核升级至最新版本后再管理或安装插件。"
            actions={
              <Button
                variant="outline"
                size="md"
                leadingIcon={<ImRefreshIcon size={16} />}
                onClick={() => void ctrl.hubQuery.refetch()}
              >
                重新检查
              </Button>
            }
          />
        ) : (
          <>
            <div className={s.actionBar}>
              <p className={s.actionLead}>
                {ctrl.bundledOnly
                  ? "管理桌面版内置预装插件的启停状态，也可浏览官方插件目录了解社区扩展生态。"
                  : "管理已安装的 Agent 与界面插件，或从官方目录与自定义仓库按需扩展能力。"}
              </p>

              <div className={s.actionControls}>
                {!ctrl.bundledOnly && installedSummary.updatableCount > 0 ? (
                  <Button
                    variant="solid"
                    tone="accent"
                    size="md"
                    leadingIcon={<UiUpdateIcon size={16} />}
                    loading={ctrl.isUpdatingAll}
                    onClick={() => void ctrl.handleUpdateAll()}
                  >
                    全部更新（{installedSummary.updatableCount}）
                  </Button>
                ) : null}

                {!ctrl.bundledOnly ? (
                  <Button
                    variant="outline"
                    size="md"
                    leadingIcon={<CtrlPlusIcon size={16} />}
                    onClick={ctrl.openInstallUrl}
                  >
                    从链接安装
                  </Button>
                ) : null}

                {!ctrl.bundledOnly && !ctrl.autoUpdateUnsupported && ctrl.autoUpdateQuery.data ? (
                  <div
                    className={s.autoUpdateControl}
                    title={`每 ${ctrl.autoUpdateQuery.data.check_hours} 小时自动检查并应用无新增权限的更新`}
                  >
                    <span className={s.autoUpdateLabel}>自动更新</span>
                    <Switch
                      size="sm"
                      checked={ctrl.autoUpdateQuery.data.auto_apply}
                      disabled={ctrl.isSettingAutoUpdate}
                      aria-label="插件自动更新"
                      onCheckedChange={(checked) => void ctrl.handleAutoUpdateChange(checked)}
                    />
                  </div>
                ) : null}

                <Button
                  variant="outline"
                  size="md"
                  leadingIcon={<ImRefreshIcon size={16} />}
                  loading={ctrl.isRescanning}
                  onClick={() => void ctrl.handleRescan()}
                >
                  重新扫描
                </Button>
              </div>
            </div>

            {ctrl.bundledOnly ? (
              <Alert
                tone="info"
                size="sm"
                icon={<SysInfoIcon size={16} />}
                data-testid="plugins-bundled-only-banner"
              >
                {BUNDLED_ONLY_NOTICE_TEXT}
              </Alert>
            ) : null}

            {profile !== "default" ? (
              <Alert tone="info" size="sm" icon={<SysInfoIcon size={16} />}>
                当前正在查看档案「{profile}」的插件列表；在单档案外部内核下，安装、启停、更新与卸载操作会作用于其当前服务档案。
              </Alert>
            ) : null}

            {ctrl.notice ? (
              <div className={s.notice} data-tone={ctrl.notice.tone} role="status">
                {ctrl.notice.tone === "ok" ? (
                  <SysSuccessIcon size={16} className={s.noticeIcon} aria-hidden="true" />
                ) : ctrl.notice.tone === "err" ? (
                  <SysFailIcon size={16} className={s.noticeIcon} aria-hidden="true" />
                ) : (
                  <SysWarnIcon size={16} className={s.noticeIcon} aria-hidden="true" />
                )}
                <div className={s.noticeBody}>
                  <span>{ctrl.notice.text}</span>
                  {ctrl.notice.reviewNames && ctrl.notice.reviewNames.length > 0 ? (
                    <div className={s.noticeReviewGroup}>
                      {ctrl.notice.reviewNames.map((name) => (
                        <Button
                          key={name}
                          variant="outline"
                          size="xs"
                          loading={ctrl.updatingId === name}
                          onClick={() => ctrl.handleReviewPluginByName(name)}
                        >
                          审核 {name}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className={s.noticeDismiss}
                  onClick={() => ctrl.setNotice(null)}
                >
                  知道了
                </button>
              </div>
            ) : null}

            {tab === "installed" ? (
              ctrl.hubQuery.isLoading ? (
                <LoadingState label="正在读取已安装插件…" />
              ) : ctrl.hubQuery.isError ? (
                <Alert
                  tone="danger"
                  title="读取已安装插件失败"
                  actions={
                    <Button
                      variant="outline"
                      size="sm"
                      leadingIcon={<ImRefreshIcon size={16} />}
                      onClick={() => void ctrl.hubQuery.refetch()}
                    >
                      重试
                    </Button>
                  }
                >
                  {formatPluginError(ctrl.hubQuery.error)}
                </Alert>
              ) : (
                <>
                  <div className={s.filterToolbar}>
                    <div className={s.searchBox}>
                      <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
                      <Input
                        controlSize="md"
                        className={s.searchInput}
                        placeholder="搜索已安装插件名称、说明或工具…"
                        value={installedSearch}
                        onChange={(event) => setInstalledSearch(event.target.value)}
                        aria-label="搜索已安装插件"
                      />
                      {installedSearch ? (
                        <button
                          type="button"
                          className={s.searchClear}
                          onClick={() => setInstalledSearch("")}
                          aria-label="清空已安装搜索"
                        >
                          <CtrlCloseIcon size={16} />
                        </button>
                      ) : null}
                    </div>

                    <div className={s.pillGroup} role="group" aria-label="按插件状态筛选">
                      {installedFilterItems.map((item) => {
                        const active = installedFilter === item.value;
                        return (
                          <button
                            key={item.value}
                            type="button"
                            className={s.filterPill}
                            data-active={active ? "true" : undefined}
                            aria-pressed={active}
                            onClick={() => setInstalledFilter(item.value)}
                          >
                            <span>{item.label}</span>
                            <span className={s.pillCount}>{item.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {installedSummary.items.length === 0 ? (
                    <EmptyState
                      icon={<DocBundleIcon size={24} />}
                      title="还没有安装任何插件"
                      description={
                        ctrl.bundledOnly
                          ? "点击右上角「重新扫描」检查预装插件，或浏览官方插件目录了解社区扩展。"
                          : "浏览官方插件目录一键安装，或点击右上角「从链接安装」添加自定义插件仓库。"
                      }
                      actions={
                        <Button
                          variant="solid"
                          tone="accent"
                          size="md"
                          leadingIcon={<NavMarketplaceIcon size={16} />}
                          onClick={() => setTab("catalog")}
                        >
                          浏览插件目录
                        </Button>
                      }
                    />
                  ) : filteredInstalled.length === 0 ? (
                    <EmptyState
                      icon={<DocBundleIcon size={24} />}
                      title="没有符合条件的插件"
                      description="试试更换搜索关键词，或切换回「全部」状态查看所有已安装插件。"
                      actions={
                        <Button
                          variant="outline"
                          size="md"
                          onClick={() => {
                            setInstalledSearch("");
                            setInstalledFilter("all");
                          }}
                        >
                          重置筛选
                        </Button>
                      }
                    />
                  ) : (
                    <div className={s.installedList} data-testid="installed-plugins-list">
                      {filteredInstalled.map((plugin) => (
                        <PluginCard
                          key={plugin.id}
                          plugin={plugin}
                          bundledOnly={ctrl.bundledOnly}
                          toggling={ctrl.togglingId === plugin.id}
                          updating={ctrl.updatingId === plugin.id}
                          deleting={ctrl.deletingId === plugin.id}
                          onSelect={ctrl.openInstalledDrawer}
                          onToggle={(item, next) => void ctrl.handleToggle(item, next)}
                          onUpdate={ctrl.handleUpdateInstalled}
                          onRequestDelete={ctrl.requestDelete}
                        />
                      ))}
                    </div>
                  )}
                </>
              )
            ) : (
              <CatalogPanel
                entries={catalogEntries}
                isLoading={ctrl.catalogQuery.isLoading}
                isError={ctrl.catalogQuery.isError}
                unsupported={ctrl.catalogUnsupported}
                bundledOnly={ctrl.bundledOnly}
                errorText={ctrl.catalogQuery.isError ? formatPluginError(ctrl.catalogQuery.error) : ""}
                busyCatalogName={ctrl.installingKey || ctrl.updatingId}
                onRetry={() => void ctrl.catalogQuery.refetch()}
                onSelect={ctrl.openCatalogDrawer}
                onInstall={ctrl.handleInstallCatalog}
                onUpdate={ctrl.handleUpdateCatalog}
              />
            )}
          </>
        )}
      </div>

      <PluginDetailDrawer
        target={ctrl.drawerTarget}
        busyName={ctrl.drawerBusyName}
        bundledOnly={ctrl.bundledOnly}
        onClose={ctrl.closeDrawer}
        onToggleInstalled={(plugin, next) => void ctrl.handleToggle(plugin, next)}
        onUpdateInstalled={ctrl.handleUpdateInstalled}
        onRequestDeleteInstalled={ctrl.requestDelete}
        onInstallCatalog={ctrl.handleInstallCatalog}
        onUpdateCatalog={ctrl.handleUpdateCatalog}
      />

      <InstallUrlDialog
        open={ctrl.installUrlOpen}
        busy={ctrl.isInstallBusy}
        error={ctrl.installUrlError}
        onClose={ctrl.closeInstallUrl}
        onSubmit={ctrl.handleInstallUrlSubmit}
      />

      <PluginReviewDialog
        prompt={ctrl.reviewPrompt}
        busy={ctrl.isReviewBusy}
        error={ctrl.reviewError}
        onCancel={ctrl.closeReview}
        onConfirm={(prompt) => void ctrl.handleConfirmReview(prompt)}
      />

      <PluginDeleteDialog
        plugin={ctrl.deleteTarget}
        busy={ctrl.deletingId !== null}
        error={ctrl.deleteError}
        onClose={ctrl.closeDelete}
        onConfirm={(plugin) => void ctrl.handleConfirmDelete(plugin)}
      />
    </SectionShell>
  );
}
