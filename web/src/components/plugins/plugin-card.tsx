import { Badge, Button, Switch } from "@hermes/shared-ui";
import { ChatDeleteIcon, UiUpdateIcon } from "@hermes/icons";
import { CatalogItemIcon } from "@/components/catalog";
import {
  PROVENANCE_LABELS,
  capabilityBadgesSummary,
  runtimeStatusLabel,
  type InstalledPluginView,
} from "./plugin-model";
import s from "@/routes/plugins.module.css";

export interface PluginCardProps {
  plugin: InstalledPluginView;
  bundledOnly?: boolean;
  toggling: boolean;
  updating: boolean;
  deleting: boolean;
  onSelect: (plugin: InstalledPluginView) => void;
  onToggle: (plugin: InstalledPluginView, nextEnabled: boolean) => void;
  onUpdate: (plugin: InstalledPluginView) => void;
  onRequestDelete: (plugin: InstalledPluginView) => void;
}

export function PluginCard({
  plugin,
  bundledOnly = false,
  toggling,
  updating,
  deleting,
  onSelect,
  onToggle,
  onUpdate,
  onRequestDelete,
}: PluginCardProps) {
  const capSummary = capabilityBadgesSummary(plugin.capabilities);
  const provenanceTone =
    plugin.provenance === "bundled"
      ? "neutral"
      : plugin.provenance === "catalog"
        ? "info"
        : "neutral";

  const actionTargetLabel =
    plugin.isAmbiguousName && plugin.bundledGroupLabel
      ? `${plugin.displayName}（${plugin.bundledGroupLabel}）`
      : plugin.displayName;
  const slugLabel = plugin.isAmbiguousName
    ? plugin.apiName
    : plugin.displayName !== plugin.name
      ? plugin.name
      : null;

  const iconCategory =
    plugin.catalogCategory ||
    (plugin.apiName.includes("/") ? plugin.apiName.split("/")[0] : null);

  return (
    <article
      className={s.pluginCard}
      data-testid={`installed-plugin-${plugin.id}`}
      data-status={plugin.runtimeStatus}
      onClick={() => onSelect(plugin)}
    >
      <div className={s.pluginBody}>
        <CatalogItemIcon
          name={plugin.catalogName || plugin.apiName || plugin.name}
          title={plugin.displayName}
          description={plugin.description}
          category={iconCategory}
          tags={plugin.capabilities.provides_tools}
          size={40}
        />
        <div className={s.cardMain}>
        <div className={s.cardHeaderRow}>
          <button
            type="button"
            className={s.cardTitleBtn}
            title={plugin.name}
            onClick={(event) => {
              event.stopPropagation();
              onSelect(plugin);
            }}
          >
            <span className={s.cardTitle}>{plugin.displayName}</span>
          </button>
          {slugLabel ? <span className={s.cardSlug}>{slugLabel}</span> : null}
          {plugin.version ? (
            <Badge size="sm" variant="outline" tone="neutral">
              v{plugin.version}
            </Badge>
          ) : null}
          <Badge size="sm" variant="soft" tone={provenanceTone}>
            {PROVENANCE_LABELS[plugin.provenance]}
          </Badge>
          {plugin.bundledGroupLabel ? (
            <Badge size="sm" variant="outline" tone="neutral">
              {plugin.bundledGroupLabel}
            </Badge>
          ) : null}
          {plugin.runtimeStatus === "error" ? (
            <Badge size="sm" variant="soft" tone="danger">
              {runtimeStatusLabel("error")}
            </Badge>
          ) : null}
          {plugin.updateAvailable ? (
            <Badge size="sm" variant="soft" tone="warning">
              可更新
            </Badge>
          ) : null}
          {plugin.removedReason ? (
            <Badge size="sm" variant="soft" tone="danger">
              目录已下架
            </Badge>
          ) : null}
          {plugin.authRequired ? (
            <Badge size="sm" variant="soft" tone="warning">
              需登录授权
            </Badge>
          ) : null}
        </div>

        <p className={s.cardDesc}>
          {plugin.description || "暂无插件说明，点击查看详情。"}
        </p>

        {capSummary.length > 0 || plugin.hasDashboardManifest || plugin.loadError ? (
          <div className={s.cardMetaRow}>
            {capSummary.map((label) => (
              <span key={label} className={s.metaPill}>
                {label}
              </span>
            ))}
            {plugin.hasDashboardManifest ? (
              <span className={s.metaPill}>含扩展界面</span>
            ) : null}
            {plugin.loadError ? (
              <span className={s.metaErrorText}>存在加载异常，点击查看详情</span>
            ) : null}
          </div>
        ) : null}
      </div>
      </div>

      <div
        className={s.cardActions}
        onClick={(event) => event.stopPropagation()}
      >
        {!bundledOnly && plugin.updateAvailable ? (
          <Button
            variant="soft"
            tone="accent"
            size="sm"
            leadingIcon={<UiUpdateIcon size={16} />}
            loading={updating}
            disabled={toggling || deleting}
            onClick={() => onUpdate(plugin)}
            aria-label={`更新 ${actionTargetLabel}`}
          >
            更新
          </Button>
        ) : null}
        {plugin.canRemove ? (
          <Button
            variant="ghost"
            tone="danger"
            size="sm"
            leadingIcon={<ChatDeleteIcon size={16} />}
            loading={deleting}
            disabled={toggling || updating}
            onClick={() => onRequestDelete(plugin)}
            aria-label={`卸载 ${actionTargetLabel}`}
          >
            卸载
          </Button>
        ) : null}
        <Switch
          size="md"
          checked={plugin.isEnabled}
          disabled={toggling || updating || deleting || Boolean(plugin.removedReason && !plugin.isEnabled)}
          aria-label={`${plugin.isEnabled ? "停用" : "启用"} ${actionTargetLabel}`}
          onCheckedChange={(checked) => onToggle(plugin, checked)}
        />
      </div>
    </article>
  );
}
