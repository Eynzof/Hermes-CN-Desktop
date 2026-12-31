import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
// 任务级模型覆盖：让这个任务的执行进程用指定的模型和思考深度。
// 字段与 REST 转换移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/model-override.tsx
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。
// 官方的下拉是聊天输入框同一个模型目录组件；这里用看板插件自带的 /model-options
// （与模型页同一份来源），拿不到目录时退回手填。

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CtrlChevronDownIcon, CtrlCloseIcon } from "@hermes/icons";
import { Popover, Select } from "@hermes/shared-ui";
import { fetchModelOptions, modelOptionsKey, useKanbanScope } from "@/lib/kanban/api";
import { K } from "@/lib/kanban/text";
import { REASONING_EFFORTS, REASONING_EFFORT_LABELS, type ReasoningEffort } from "@/lib/reasoning-effort";
import { cx } from "./primitives";
import s from "./kanban.module.css";

/** 空字符串 = 沿用档案自己的设置。 */
export interface TaskModelOverride {
  /** '' = 档案默认，'none' = 关闭思考，其余是思考深度。 */
  effort: string;
  model: string;
  provider: string;
}

export const EMPTY_OVERRIDE: TaskModelOverride = { effort: "", model: "", provider: "" };

export const isInherited = (value: TaskModelOverride): boolean =>
  !value.model.trim() && !value.provider.trim() && !value.effort.trim();

const effortLabel = (effort: string): string =>
  REASONING_EFFORT_LABELS[effort as ReasoningEffort] ?? effort;

export function overrideLabel(value: TaskModelOverride, inheritCopy: string): string {
  if (isInherited(value)) return inheritCopy;
  const model = value.model.trim();
  const base = model ? (value.provider.trim() ? `${value.provider}: ${model}` : model) : inheritCopy;
  const effort = value.effort.trim() ? effortLabel(value.effort) : "";
  return effort ? `${base} · ${effort}` : base;
}

/** 编辑（PATCH）用：没设就显式清掉，PATCH 里的 null 表示“没传”。 */
export function overridePatch(value: TaskModelOverride): Record<string, unknown> {
  const model = value.model.trim();
  const effort = value.effort.trim();
  return {
    ...(model
      ? { model_override: model, provider_override: value.provider.trim() || undefined }
      : { clear_model_override: true }),
    ...(effort ? { reasoning_effort: effort } : { clear_reasoning_effort: true }),
  };
}

/** 新建（POST）用：没碰过的字段不传，内核用自己的默认值。 */
export function overrideCreateFields(value: TaskModelOverride): Record<string, unknown> {
  const model = value.model.trim();
  const effort = value.effort.trim();
  return {
    ...(model ? { model_override: model } : {}),
    ...(model && value.provider.trim() ? { provider_override: value.provider.trim() } : {}),
    ...(effort ? { reasoning_effort: effort } : {}),
  };
}

export function ModelOverrideField({
  onChange,
  value,
}: {
  onChange: (next: TaskModelOverride) => void;
  value: TaskModelOverride;
}) {
  const scope = useKanbanScope();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [manual, setManual] = useState("");
  const { data } = useQuery({
    queryKey: modelOptionsKey(scope),
    queryFn: fetchModelOptions,
    staleTime: 5 * 60_000,
    enabled: open,
  });
  const providers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.providers ?? [])
      .map((provider) => ({
        ...provider,
        models: provider.models.filter(
          (model) => !q || model.toLowerCase().includes(q) || provider.label.toLowerCase().includes(q),
        ),
      }))
      .filter((provider) => provider.models.length > 0);
  }, [data, search]);
  const inherited = isInherited(value);

  return (
    <div className={s.modelField}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" className={cx(s.selectButton, inherited && s.mutedText)} aria-label={`${K.model}：${overrideLabel(value, K.modelInherit)}`}>
            <span className={s.truncate}>{overrideLabel(value, K.modelInherit)}</span>
            <CtrlChevronDownIcon size={12} aria-hidden="true" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={4} className={cx(s.menuPopover, s.modelPopover)}>
            <input
              className={s.menuSearch}
              placeholder="搜索模型"
              aria-label="搜索模型"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              autoFocus
            />
            <div className={s.modelList} role="listbox" aria-label="模型">
              {providers.map((provider) => (
                <div key={provider.slug} role="group" aria-label={provider.label}>
                  <div className={s.menuLabel}>{provider.label}</div>
                  {provider.models.map((model) => (
                    <button
                      key={`${provider.slug}/${model}`}
                      type="button"
                      role="option"
                      aria-selected={value.model === model && value.provider === provider.slug}
                      className={s.menuItem}
                      onClick={() => {
                        onChange({ ...value, model, provider: provider.slug });
                        setOpen(false);
                      }}
                    >
                      <span className={s.truncate}>{model}</span>
                    </button>
                  ))}
                </div>
              ))}
              {data && providers.length === 0 ? <div className={s.menuEmpty}>没有匹配的模型</div> : null}
            </div>
            <div className={s.modelManual}>
              <input
                className={s.menuSearch}
                placeholder="或手填模型名，回车确认"
                aria-label="手填模型名"
                value={manual}
                onChange={(event) => setManual(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposingKeyboardEvent(event)) return;
                  if (event.key === "Enter" && manual.trim()) {
                    onChange({ ...value, model: manual.trim(), provider: "" });
                    setManual("");
                    setOpen(false);
                  }
                }}
              />
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Select
        fullWidth={false}
        aria-label="思考深度"
        value={value.effort}
        onChange={(event) => onChange({ ...value, effort: event.target.value })}
      >
        <option value="">思考深度：档案默认</option>
        {REASONING_EFFORTS.map((effort) => (
          <option key={effort} value={effort}>
            思考深度：{REASONING_EFFORT_LABELS[effort]}
          </option>
        ))}
      </Select>
      {!inherited ? (
        <button type="button" className={s.iconButton} aria-label={K.modelClear} title={K.modelClear} onClick={() => onChange(EMPTY_OVERRIDE)}>
          <CtrlCloseIcon size={12} />
        </button>
      ) : null}
    </div>
  );
}
