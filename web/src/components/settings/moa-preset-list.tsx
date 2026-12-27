import { CtrlPlusIcon, ModelBrandIcon, resolveModelBrand } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import type { MoaPresetConfig } from "@hermes/protocol";
import { formatMoaPresetMembersSummary } from "@/lib/moa-display";
import { MOA_STARTER_TEMPLATES, type MoaTemplateKind } from "@/lib/moa-config-utils";
import s from "./settings-moa-panel.module.css";

export interface MoaPresetListProps {
  presetNames: readonly string[];
  presets: Record<string, MoaPresetConfig>;
  selectedPreset: string;
  defaultPreset: string;
  activePreset: string;
  isDirty: boolean;
  disabled?: boolean;
  onSelectPreset: (name: string) => void;
  onOpenNewDialog: (template?: MoaTemplateKind) => void;
}

function collectPresetBrands(preset: MoaPresetConfig): string[] {
  const seen = new Set<string>();
  const brands: string[] = [];
  const slots = [...preset.reference_models, preset.aggregator];
  for (const slot of slots) {
    if (!slot.model && !slot.provider) continue;
    const brand = resolveModelBrand({ model: slot.model, provider: slot.provider });
    const key = brand || "unknown";
    if (seen.has(key)) continue;
    seen.add(key);
    brands.push(key);
    if (brands.length >= 3) break;
  }
  return brands;
}

export function MoaPresetList({
  presetNames,
  presets,
  selectedPreset,
  defaultPreset,
  activePreset,
  isDirty,
  disabled = false,
  onSelectPreset,
  onOpenNewDialog,
}: MoaPresetListProps) {
  return (
    <aside className={s.sidebar} aria-label="MoA 预设列表">
      <div className={s.sidebarHeader}>
        <span className={s.sidebarTitle}>预设列表</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          leadingIcon={<CtrlPlusIcon size={12} aria-hidden="true" />}
          disabled={disabled}
          onClick={() => onOpenNewDialog()}
          data-testid="moa-new-preset-btn"
        >
          新建
        </Button>
      </div>

      <div className={s.presetList} role="listbox" aria-label="已保存预设">
        {presetNames.map((name) => {
          const preset = presets[name];
          if (!preset) return null;
          const isSelected = name === selectedPreset;
          const isDefault = name === defaultPreset;
          const isCurrent = Boolean(activePreset && name === activePreset);
          const brands = collectPresetBrands(preset);
          return (
            <button
              key={name}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={s.presetItem}
              data-active={isSelected ? "true" : undefined}
              data-testid={`moa-preset-item-${name}`}
              disabled={disabled}
              onClick={() => onSelectPreset(name)}
            >
              <div className={s.presetItemTop}>
                <span className={s.presetItemName} title={name}>
                  {name}
                </span>
                <span className={s.presetItemBadges}>
                  {isSelected && isDirty ? (
                    <span className={s.dirtyDot} title="当前预设存在未保存修改" aria-label="未保存" />
                  ) : null}
                  {isDefault ? <span className={s.badgeDefault}>默认</span> : null}
                </span>
              </div>
              <div className={s.presetItemMeta}>
                <span className={s.presetIcons}>
                  {brands.map((brand) => (
                    <ModelBrandIcon key={brand} brand={brand as any} size={12} aria-hidden="true" />
                  ))}
                  <span className={s.presetMetaText}>
                    {formatMoaPresetMembersSummary(preset)}
                  </span>
                </span>
                {isCurrent ? <span className={s.badgeCurrent}>当前对话</span> : null}
              </div>
            </button>
          );
        })}
      </div>

      <div className={s.templateSection}>
        <div className={s.templateSectionTitle}>从模板新建（自动匹配已登录渠道）</div>
        {MOA_STARTER_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            className={s.templateCard}
            data-testid={`moa-template-${tpl.id}`}
            disabled={disabled}
            onClick={() => onOpenNewDialog(tpl.id)}
          >
            <span className={s.templateCardHead}>
              <span>{`${tpl.title}（${tpl.badge}）`}</span>
              <CtrlPlusIcon size={12} aria-hidden="true" />
            </span>
            <span className={s.templateCardDesc}>{tpl.description}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}
