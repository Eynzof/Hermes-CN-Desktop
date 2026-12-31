import { useEffect, useMemo, useState } from "react";
import { ChatSaveIcon, NavExternalIcon } from "@hermes/icons";
import { Button, LoadingState, Select } from "@hermes/shared-ui";
import type { MemoryProviderConfigResponse } from "@hermes/protocol";
import type { VisibleMemoryProvider } from "@/hooks/use-memory";
import { openExternalUrl } from "@/lib/external-links";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";
import {
  LOCAL_GRAPH_MEMORY_FIELD_DESCRIPTIONS,
  WANDER_MEMORY_NOT_INSTALLED_HINT,
  humanizeKey,
  isAdvancedMemoryField,
  isMemoryFieldVisible,
} from "./memory-backend-utils";
import s from "./memory-backends.module.css";

interface Props {
  provider: VisibleMemoryProvider;
  config?: MemoryProviderConfigResponse;
  notInstalled?: boolean;
  hideNotInstalledNotice?: boolean;
  loading: boolean;
  saving: boolean;
  setupPending: boolean;
  error?: string;
  onSave(values: Record<string, unknown>): Promise<void>;
  onSetup(): Promise<void>;
}

function initialValues(config?: MemoryProviderConfigResponse): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of config?.fields ?? []) {
    if (!(field.key in values)) values[field.key] = field.kind === "secret" ? "" : field.value;
  }
  for (const field of config?.fields ?? []) {
    if (isMemoryFieldVisible(field, values)) {
      values[field.key] = field.kind === "secret" ? "" : field.value;
    }
  }
  return values;
}

export function MemoryProviderConfig({
  provider,
  config,
  notInstalled = false,
  hideNotInstalledNotice = false,
  loading,
  saving,
  setupPending,
  error,
  onSave,
  onSetup,
}: Props) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setValues(initialValues(config));
    setSaved(false);
  }, [config, provider]);

  const visibleFields = useMemo(
    () => (config?.fields ?? []).filter((field) => isMemoryFieldVisible(field, values)),
    [config?.fields, values],
  );
  const basicFields = visibleFields.filter((field) => !isAdvancedMemoryField(provider, field.key));
  const advancedFields = visibleFields.filter((field) => isAdvancedMemoryField(provider, field.key));
  const dependenciesInstalled = config?.setup?.dependencies_installed ?? true;

  const resolveFieldDescription = (field: MemoryProviderConfigResponse["fields"][number]): string => {
    const raw = field.description?.trim() ?? "";
    if (raw && raw !== field.key) return raw;
    if (provider === GRAPH_MEMORY_PROTOCOL.providerId) {
      return LOCAL_GRAPH_MEMORY_FIELD_DESCRIPTIONS[field.key] ?? raw;
    }
    return raw;
  };

  const renderField = (field: MemoryProviderConfigResponse["fields"][number], index: number) => {
    const id = `${provider}-${field.key}-${index}`;
    const value = values[field.key];
    const numeric = field.kind === "integer" || field.kind === "number";
    const description = resolveFieldDescription(field);
    if (field.kind === "boolean") {
      return (
        <label className={s.booleanField} htmlFor={id} key={id}>
          <input
            id={id}
            type="checkbox"
            checked={Boolean(value)}
            onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.checked }))}
          />
          <span>
            <strong>{humanizeKey(field.key)}</strong>
            {description && <small>{description}</small>}
          </span>
        </label>
      );
    }

    return (
      <label className={s.configField} htmlFor={id} key={id}>
        <span>
          {humanizeKey(field.key)}
          {field.required && <em>必填</em>}
        </span>
        {field.kind === "select" ? (
          <Select
            id={id}
            value={String(value ?? "")}
            onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
          >
            {field.options.map((option) => (
              <option value={option.value} key={option.value}>{option.label || option.value}</option>
            ))}
          </Select>
        ) : (
          <input
            id={id}
            type={numeric ? "number" : field.kind === "secret" ? "password" : "text"}
            min={numeric ? field.minimum : undefined}
            max={numeric ? field.maximum : undefined}
            step={numeric ? field.step ?? (field.kind === "integer" ? 1 : "any") : undefined}
            inputMode={field.kind === "integer" ? "numeric" : field.kind === "number" ? "decimal" : undefined}
            value={String(value ?? "")}
            placeholder={field.kind === "secret" && field.is_set ? "已保存，留空则不变" : field.placeholder}
            onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
          />
        )}
        <small>
          {description}
          {field.url && (
            <button type="button" onClick={() => void openExternalUrl(field.url)}>
              获取凭据 <NavExternalIcon size={12} />
            </button>
          )}
        </small>
      </label>
    );
  };

  if (loading) return <LoadingState variant="block" label="正在读取配置…" />;
  if (!config) {
    if (notInstalled) {
      return hideNotInstalledNotice ? null : (
        <div
          className={s.infoNotice}
          role="status"
          data-testid="wander-memory-config-not-installed-notice"
        >
          {WANDER_MEMORY_NOT_INSTALLED_HINT}
        </div>
      );
    }
    return (
      <div className={s.inlineError} role="alert" data-testid="memory-config-error">
        {error ? `配置读取失败：${error}` : "配置读取失败。"}
      </div>
    );
  }

  return (
    <section className={s.configSection}>
      <div className={s.sectionTitle}>
        <div>
          <strong>连接设置</strong>
          <span>保存只更新当前档案的配置，不会自动切换正在使用的记忆后端。</span>
        </div>
        {!dependenciesInstalled && (
          <Button type="button" variant="outline" size="sm" loading={setupPending} onClick={() => void onSetup()}>
            安装依赖
          </Button>
        )}
      </div>

      <div className={s.configGrid}>{basicFields.map(renderField)}</div>

      {advancedFields.length > 0 && (
        <details className={s.advancedConfig}>
          <summary>高级配置 · {advancedFields.length} 项</summary>
          <div className={s.configGrid}>{advancedFields.map(renderField)}</div>
        </details>
      )}

      {error && <div className={s.inlineError} role="alert">{error}</div>}
      {saved && <div className={s.savedNotice}>已保存并检测完毕，确认能连上后就可以设为当前使用。</div>}

      <div className={s.configActions}>
        <Button
          type="button"
          variant="solid"
          tone="accent"
          size="sm"
          loading={saving}
          disabled={!dependenciesInstalled}
          leadingIcon={<ChatSaveIcon size={12} />}
          onClick={() => {
            setSaved(false);
            void onSave(values).then(() => setSaved(true)).catch(() => setSaved(false));
          }}
        >
          保存并检测
        </Button>
      </div>
    </section>
  );
}
