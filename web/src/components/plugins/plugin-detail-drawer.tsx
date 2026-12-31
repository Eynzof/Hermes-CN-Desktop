import { Alert, Badge, Button, Drawer } from "@hermes/shared-ui";
import {
  ChatDeleteIcon,
  CtrlCloseIcon,
  DocDownloadIcon,
  NavExternalIcon,
  SysShieldAlertIcon,
  SysWarnIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import type { PluginCatalogEntry } from "@hermes/protocol";
import {
  PROVENANCE_LABELS,
  categoryLabel,
  isCatalogEntryInstalled,
  isSafeHttpsUrl,
  platformLabel,
  runtimeStatusLabel,
  sanitizePluginMessage,
  tierLabel,
  translateCapabilitySummary,
  type InstalledPluginView,
} from "./plugin-model";
import s from "./plugins-dialogs.module.css";

export type PluginDrawerTarget =
  | { kind: "installed"; plugin: InstalledPluginView }
  | { kind: "catalog"; entry: PluginCatalogEntry };

export interface PluginDetailDrawerProps {
  target: PluginDrawerTarget | null;
  busyName: string | null;
  bundledOnly?: boolean;
  onClose: () => void;
  onToggleInstalled: (plugin: InstalledPluginView, nextEnabled: boolean) => void;
  onUpdateInstalled: (plugin: InstalledPluginView) => void;
  onRequestDeleteInstalled: (plugin: InstalledPluginView) => void;
  onInstallCatalog: (entry: PluginCatalogEntry) => void;
  onUpdateCatalog: (entry: PluginCatalogEntry) => void;
}

function CapabilityListSection({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <section className={s.drawerSection}>
      <h3 className={s.drawerSectionTitle}>{title}</h3>
      <div className={s.chipList}>
        {items.map((item) => (
          <code key={item} className={s.codeChip}>
            {item}
          </code>
        ))}
      </div>
    </section>
  );
}

export function PluginDetailDrawer({
  target,
  busyName,
  bundledOnly = false,
  onClose,
  onToggleInstalled,
  onUpdateInstalled,
  onRequestDeleteInstalled,
  onInstallCatalog,
  onUpdateCatalog,
}: PluginDetailDrawerProps) {
  const open = target !== null;
  const installed = target?.kind === "installed" ? target.plugin : null;
  const catalog = target?.kind === "catalog" ? target.entry : null;
  const catalogInstalled = catalog ? isCatalogEntryInstalled(catalog) : false;

  const title = installed
    ? installed.displayName
    : catalog
      ? catalog.title || catalog.name
      : "";
  const slug = installed ? installed.apiName : catalog ? catalog.name : "";
  const busyKey = installed ? installed.id : catalog ? catalog.name : "";
  const description = installed ? installed.description : catalog?.description ?? "";
  const version = installed ? installed.version : catalog?.version ?? "";
  const capabilities = installed ? installed.capabilities : catalog?.capabilities;
  const docsUrl = installed ? installed.docsUrl : catalog?.docs_url ?? "";
  const maintainer = installed ? installed.maintainer : catalog?.maintainer ?? "";
  const platforms = installed ? installed.platforms : catalog?.platforms ?? [];
  const requiresHermes = installed ? installed.requiresHermes : catalog?.requires_hermes ?? "";
  const knownIssues = installed ? installed.knownIssues : catalog?.known_issues ?? [];
  const isBusy = Boolean(busyKey && busyName === busyKey);

  const hasAnyCapabilities = Boolean(
    capabilities &&
      (capabilities.provides_tools.length > 0 ||
        capabilities.provides_hooks.length > 0 ||
        capabilities.provides_commands.length > 0 ||
        capabilities.provides_middleware.length > 0 ||
        capabilities.requires_env.length > 0),
  );

  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Overlay />
        <Drawer.Content
          size="md"
          className={s.drawerContent}
          aria-describedby={undefined}
          data-testid="plugin-detail-drawer"
        >
          <Drawer.Header className={s.drawerHeader}>
            <div className={s.drawerTitleBlock}>
              <Drawer.Title asChild>
                <h2 className={s.drawerTitle}>{title}</h2>
              </Drawer.Title>
              <div className={s.drawerSub}>
                <span>{slug}</span>
                {version ? <span>v{version}</span> : null}
                {catalog?.sha_short ? <span>#{catalog.sha_short}</span> : null}
                {installed?.installedSha ? <span>#{installed.installedSha.slice(0, 7)}</span> : null}
              </div>
            </div>
            <button
              type="button"
              className={s.dialogClose}
              onClick={onClose}
              aria-label="关闭插件详情"
            >
              <CtrlCloseIcon size={16} />
            </button>
          </Drawer.Header>

          <Drawer.Body className={s.drawerBody}>
            <div className={s.drawerBadgeRow}>
              {installed ? (
                <>
                  <Badge
                    size="sm"
                    tone={
                      installed.runtimeStatus === "enabled"
                        ? "success"
                        : installed.runtimeStatus === "error"
                          ? "danger"
                          : "neutral"
                    }
                  >
                    {runtimeStatusLabel(installed.runtimeStatus)}
                  </Badge>
                  <Badge size="sm" tone={installed.provenance === "catalog" ? "info" : "neutral"}>
                    {PROVENANCE_LABELS[installed.provenance]}
                  </Badge>
                  {installed.bundledGroupLabel ? (
                    <Badge size="sm" variant="outline">
                      {installed.bundledGroupLabel}
                    </Badge>
                  ) : null}
                  {installed.catalogCategory ? (
                    <Badge size="sm" variant="outline">
                      {categoryLabel(installed.catalogCategory)}
                    </Badge>
                  ) : null}
                  {installed.updateAvailable ? (
                    <Badge size="sm" tone="warning">
                      可更新
                    </Badge>
                  ) : null}
                </>
              ) : null}

              {catalog ? (
                <>
                  <Badge size="sm" tone={catalog.tier === "official" ? "info" : "neutral"}>
                    {tierLabel(catalog.tier)}
                  </Badge>
                  <Badge size="sm" variant="outline">
                    {categoryLabel(catalog.category)}
                  </Badge>
                  {catalogInstalled ? (
                    <Badge size="sm" tone={catalog.update_available && !bundledOnly ? "warning" : "success"}>
                      {catalog.update_available && !bundledOnly ? "已安装 · 可更新" : "已安装"}
                    </Badge>
                  ) : null}
                </>
              ) : null}
            </div>

            {installed?.loadError ? (
              <Alert
                tone="danger"
                icon={<SysShieldAlertIcon size={16} />}
                title="插件加载异常"
              >
                {sanitizePluginMessage(installed.loadError)}
              </Alert>
            ) : null}

            {installed?.removedReason ? (
              <Alert
                tone="danger"
                icon={<SysShieldAlertIcon size={16} />}
                title="该插件已从官方目录下架"
              >
                下架原因：{installed.removedReason}。建议尽快卸载，避免潜在安全风险。
              </Alert>
            ) : null}

            {installed?.authRequired ? (
              <Alert tone="warning" icon={<SysWarnIcon size={16} />} title="需要完成登录授权">
                <div>此插件提供的工具尚未完成授权，完成登录后即可正常使用。</div>
                {installed.authCommand ? (
                  <pre className={s.authCommandBox}>{installed.authCommand}</pre>
                ) : null}
              </Alert>
            ) : null}

            {knownIssues.length > 0 ? (
              <Alert tone="warning" icon={<SysWarnIcon size={16} />} title="使用说明与注意事项">
                <ul className={s.reviewList}>
                  {knownIssues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </Alert>
            ) : null}

            <section className={s.drawerSection}>
              <h3 className={s.drawerSectionTitle}>插件简介</h3>
              <p className={s.drawerDesc}>{description || "该插件暂未填写详细介绍。"}</p>
            </section>

            <section className={s.drawerSection}>
              <h3 className={s.drawerSectionTitle}>基本信息</h3>
              <div className={s.metaGrid}>
                {installed ? (
                  <div className={s.metaCell}>
                    <span className={s.metaLabel}>来源类型</span>
                    <span className={s.metaValue}>{PROVENANCE_LABELS[installed.provenance]}</span>
                  </div>
                ) : null}
                {version ? (
                  <div className={s.metaCell}>
                    <span className={s.metaLabel}>版本号</span>
                    <span className={`${s.metaValue} ${s.metaMono}`}>v{version}</span>
                  </div>
                ) : null}
                {maintainer ? (
                  <div className={s.metaCell}>
                    <span className={s.metaLabel}>维护者</span>
                    <span className={s.metaValue}>{maintainer}</span>
                  </div>
                ) : null}
                {platforms.length > 0 ? (
                  <div className={s.metaCell}>
                    <span className={s.metaLabel}>支持平台</span>
                    <span className={s.metaValue}>
                      {platforms.map(platformLabel).join(" / ")}
                    </span>
                  </div>
                ) : null}
                {requiresHermes ? (
                  <div className={s.metaCell}>
                    <span className={s.metaLabel}>兼容版本</span>
                    <span className={`${s.metaValue} ${s.metaMono}`}>
                      Hermes {requiresHermes}
                    </span>
                  </div>
                ) : null}
                {installed?.latestSha && installed.updateAvailable ? (
                  <div className={s.metaCell}>
                    <span className={s.metaLabel}>最新修订</span>
                    <span className={`${s.metaValue} ${s.metaMono}`}>
                      #{installed.latestSha.slice(0, 7)}
                    </span>
                  </div>
                ) : null}
              </div>
            </section>

            {capabilities ? (
              <>
                <CapabilityListSection title="提供的工具" items={capabilities.provides_tools} />
                <CapabilityListSection title="提供的钩子" items={capabilities.provides_hooks} />
                <CapabilityListSection title="提供的命令" items={capabilities.provides_commands} />
                <CapabilityListSection
                  title="提供的中间件"
                  items={capabilities.provides_middleware}
                />
                <CapabilityListSection title="所需环境变量" items={capabilities.requires_env} />
              </>
            ) : null}

            {!hasAnyCapabilities && catalog?.capability_summary && catalog.capability_summary !== "—" ? (
              <section className={s.drawerSection}>
                <h3 className={s.drawerSectionTitle}>能力摘要</h3>
                <p className={s.drawerDesc}>{translateCapabilitySummary(catalog.capability_summary)}</p>
              </section>
            ) : null}

            {installed?.dashboardManifest ? (
              <section className={s.drawerSection}>
                <h3 className={s.drawerSectionTitle}>界面扩展能力</h3>
                <div className={s.chipList}>
                  {installed.dashboardManifest.label ? (
                    <Badge size="sm" variant="outline">
                      页面：{installed.dashboardManifest.label}
                    </Badge>
                  ) : null}
                  {installed.dashboardManifest.has_api ? (
                    <Badge size="sm" variant="outline">
                      带后端接口
                    </Badge>
                  ) : null}
                  {installed.dashboardManifest.slots.map((slot) => (
                    <code key={slot} className={s.codeChip}>
                      插槽 {slot}
                    </code>
                  ))}
                </div>
              </section>
            ) : null}

            {docsUrl && isSafeHttpsUrl(docsUrl) ? (
              <section className={s.drawerSection}>
                <h3 className={s.drawerSectionTitle}>参考文档</h3>
                <a
                  href={docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={s.drawerLink}
                >
                  <span>打开插件文档</span>
                  <NavExternalIcon size={16} />
                </a>
              </section>
            ) : null}
          </Drawer.Body>

          <Drawer.Footer className={s.drawerFooter}>
            {installed ? (
              <>
                <div className={s.drawerFooterGroup}>
                  {installed.canRemove ? (
                    <Button
                      variant="outline"
                      tone="danger"
                      size="md"
                      leadingIcon={<ChatDeleteIcon size={16} />}
                      disabled={isBusy}
                      onClick={() => onRequestDeleteInstalled(installed)}
                    >
                      卸载插件
                    </Button>
                  ) : (
                    <span className={s.protectedHint}>
                      {installed.provenance === "bundled"
                        ? "官方内置插件随系统提供，不可卸载"
                        : "该插件由外部环境托管，暂不支持在此卸载"}
                    </span>
                  )}
                </div>
                <div className={s.drawerFooterGroup}>
                  {!bundledOnly && (installed.updateAvailable || installed.canUpdateGit) ? (
                    <Button
                      variant="outline"
                      size="md"
                      leadingIcon={<UiUpdateIcon size={16} />}
                      loading={isBusy}
                      onClick={() => onUpdateInstalled(installed)}
                    >
                      {installed.updateAvailable ? "立即更新" : "检查更新"}
                    </Button>
                  ) : null}
                  <Button
                    variant={installed.isEnabled ? "outline" : "solid"}
                    tone={installed.isEnabled ? "neutral" : "accent"}
                    size="md"
                    loading={isBusy}
                    disabled={Boolean(installed.removedReason && !installed.isEnabled)}
                    onClick={() => onToggleInstalled(installed, !installed.isEnabled)}
                  >
                    {installed.isEnabled ? "停用插件" : "启用插件"}
                  </Button>
                </div>
              </>
            ) : catalog ? (
              <>
                <span className={s.protectedHint}>
                  {catalogInstalled
                    ? "当前已安装此插件"
                    : bundledOnly
                      ? "外部插件安装将在后续版本开放"
                      : "将从官方目录审核版本安装"}
                </span>
                <div className={s.drawerFooterGroup}>
                  {bundledOnly ? (
                    <Button variant="outline" size="md" onClick={onClose}>
                      关闭
                    </Button>
                  ) : catalogInstalled && catalog.update_available ? (
                    <Button
                      variant="solid"
                      tone="accent"
                      size="md"
                      leadingIcon={<UiUpdateIcon size={16} />}
                      loading={isBusy}
                      onClick={() => onUpdateCatalog(catalog)}
                    >
                      更新插件
                    </Button>
                  ) : !catalogInstalled ? (
                    <Button
                      variant="solid"
                      tone="accent"
                      size="md"
                      leadingIcon={<DocDownloadIcon size={16} />}
                      loading={isBusy}
                      onClick={() => onInstallCatalog(catalog)}
                    >
                      安装插件
                    </Button>
                  ) : (
                    <Button variant="outline" size="md" onClick={onClose}>
                      关闭
                    </Button>
                  )}
                </div>
              </>
            ) : null}
          </Drawer.Footer>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
