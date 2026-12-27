import { ImRefreshIcon, SysWarnIcon } from "@hermes/icons";
import {
  localizeModelPickerWarning,
  type ProviderFilterOption,
} from "./model-picker-helpers";
import s from "./model-picker-controls.module.css";

interface ModelPickerFallbackWarningsProps {
  warnings: readonly string[];
  refreshing?: boolean;
  autoRefreshExhausted?: boolean;
  onRefresh?: () => void;
}

export function ModelPickerFallbackWarnings({
  warnings,
  refreshing = false,
  autoRefreshExhausted = false,
  onRefresh,
}: ModelPickerFallbackWarningsProps) {
  if (warnings.length === 0) return null;
  return (
    <div className={s.mpWarnings}>
      {warnings.map((warning, index) => (
        <div key={warning} className={s.mpWarningRow}>
          <SysWarnIcon aria-hidden="true" />
          <span className={s.mpWarningText}>
            {localizeModelPickerWarning(warning, { autoRefreshExhausted })}
          </span>
          {onRefresh && index === 0 ? (
            <button
              type="button"
              className={s.mpWarningRefresh}
              disabled={refreshing}
              onClick={onRefresh}
            >
              <ImRefreshIcon aria-hidden="true" />
              <span>{refreshing ? "刷新中…" : "立即刷新"}</span>
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

interface ModelPickerProviderFiltersProps {
  options: readonly ProviderFilterOption[];
  totalCount: number;
  activeProvider: string | null;
  onSelectProvider: (slug: string | null) => void;
}

export function ModelPickerProviderFilters({
  options,
  totalCount,
  activeProvider,
  onSelectProvider,
}: ModelPickerProviderFiltersProps) {
  if (options.length < 2) return null;
  return (
    <div className={s.mpProviderFilters} role="group" aria-label="按厂商筛选">
      <button
        type="button"
        data-active={activeProvider === null}
        aria-pressed={activeProvider === null}
        onClick={() => onSelectProvider(null)}
      >
        全部厂商<span>{totalCount}</span>
      </button>
      {options.map((option) => {
        const active = activeProvider === option.slug;
        return (
          <button
            key={option.slug}
            type="button"
            data-active={active}
            aria-pressed={active}
            onClick={() => onSelectProvider(active ? null : option.slug)}
          >
            {option.label}<span>{option.count}</span>
          </button>
        );
      })}
    </div>
  );
}
