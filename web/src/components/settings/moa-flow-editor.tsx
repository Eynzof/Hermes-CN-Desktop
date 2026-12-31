import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useEffect, useState } from "react";
import {
  ChatEditIcon,
  CtrlArrowRightIcon,
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  DocTreeIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import { Button, Input, Switch } from "@hermes/shared-ui";
import type { MoaModelSlot, MoaPresetConfig } from "@hermes/protocol";
import { shortMoaModelName } from "@/lib/moa-display";
import {
  formatMoaAdvancedSummary,
  formatMoaFanoutLabel,
  MOA_DEGRADED_POLICIES,
  MOA_FANOUT_MODES,
  MOA_SLOT_REASONING_OPTIONS,
  parseMoaFanout,
  serializeMoaFanout,
  validateMoaPresetName,
  type MoaFanoutMode,
} from "@/lib/moa-config-utils";
import { MoaSlotPicker, type MoaModelCandidate } from "./moa-slot-picker";
import s from "./settings-moa-panel.module.css";

export interface MoaFlowEditorProps {
  presetName: string;
  preset: MoaPresetConfig;
  existingNames: readonly string[];
  defaultPreset: string;
  isDirty: boolean;
  isSaving: boolean;
  isTryingInChat?: boolean;
  isRebuild?: boolean;
  canDelete: boolean;
  error: string;
  savedFlash: boolean;
  candidates: readonly MoaModelCandidate[];
  configuredProviders: ReadonlySet<string>;
  onChangePreset: (updater: (prev: MoaPresetConfig) => MoaPresetConfig) => void;
  onRenamePreset: (nextName: string) => void;
  onSetDefault: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onSave: () => void;
  onTryInChat: () => void;
  onCancelRebuild?: () => void;
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function MoaFlowEditor({
  presetName,
  preset,
  existingNames,
  defaultPreset,
  isDirty,
  isSaving,
  isTryingInChat = false,
  isRebuild = false,
  canDelete,
  error,
  savedFlash,
  candidates,
  configuredProviders,
  onChangePreset,
  onRenamePreset,
  onSetDefault,
  onDuplicate,
  onDelete,
  onSave,
  onTryInChat,
  onCancelRebuild,
}: MoaFlowEditorProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(presetName);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    setRenaming(false);
    setRenameDraft(presetName);
  }, [presetName]);

  const renameValidation = validateMoaPresetName(renameDraft, existingNames, {
    currentName: presetName,
  });

  const activeRefs = preset.reference_models.filter((slot) => slot.enabled !== false);
  const fanoutParsed = parseMoaFanout(preset.fanout);
  const aggregatorIsCodex = preset.aggregator.provider.trim().toLowerCase() === "openai-codex";

  const commitRename = () => {
    if (!renameValidation.valid) return;
    if (renameValidation.normalized !== presetName) {
      onRenamePreset(renameValidation.normalized);
    }
    setRenaming(false);
  };

  const updateReference = (index: number, patch: Partial<MoaModelSlot>) => {
    onChangePreset((prev) => ({
      ...prev,
      reference_models: prev.reference_models.map((slot, i) =>
        i === index ? { ...slot, ...patch } : slot,
      ),
    }));
  };

  const addReference = () => {
    onChangePreset((prev) => ({
      ...prev,
      reference_models: [
        ...prev.reference_models,
        { ...prev.aggregator, enabled: true },
      ],
    }));
  };

  const removeReference = (index: number) => {
    onChangePreset((prev) => {
      if (prev.reference_models.length <= 1) return prev;
      return {
        ...prev,
        reference_models: prev.reference_models.filter((_, i) => i !== index),
      };
    });
  };

  const updateAggregator = (patch: Partial<MoaModelSlot>) => {
    onChangePreset((prev) => ({
      ...prev,
      aggregator: { ...prev.aggregator, ...patch },
    }));
  };

  const pairingSummary = (() => {
    const refNames = activeRefs
      .map((slot) => shortMoaModelName(slot.model) || "未选模型")
      .join(" + ");
    const aggName = shortMoaModelName(preset.aggregator.model) || "未选模型";
    if (activeRefs.length >= 2) {
      return `当前为 ${activeRefs.length}+1 多席盲评（${refNames} 互不可见并行出意见，首轮共 ${activeRefs.length + 1} 次模型调用）。若只需单席提参考、主力直接结合回答，可移除多余席位改为 1+1（首轮 2 次调用，延迟更低）。参考席不继承全局思考深度，需按席位单独指定。`;
    }
    return `当前为 1+1 单席顾问模式（${refNames || "参考席"} 先出参考意见，${aggName} 结合上下文作答，首轮共 2 次模型调用，延迟更低）。如需两席互不可见交叉盲评，可点右上角「添加参考席」升为 2+1。参考席不继承全局思考深度，需按席位单独指定。`;
  })();

  const fanoutLabel = formatMoaFanoutLabel(preset.fanout);

  return (
    <section className={s.detailCard} aria-label={`编辑预设 ${presetName}`}>
      {/* Top Action Bar */}
      <div className={s.detailTopBar}>
        <div className={s.detailTitleGroup}>
          <DocTreeIcon size={16} className={s.detailTitleIcon} aria-hidden="true" />
          {renaming && !isRebuild ? (
            <div className={s.renameInlineForm}>
              <Input
                className={s.renameInput}
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (isImeComposingKeyboardEvent(event)) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitRename();
                  } else if (event.key === "Escape") {
                    setRenaming(false);
                    setRenameDraft(presetName);
                  }
                }}
                aria-label="重命名预设"
                autoFocus
                data-testid="moa-rename-input"
              />
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="xs"
                disabled={!renameValidation.valid}
                onClick={commitRename}
                data-testid="moa-rename-confirm"
              >
                确定
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  setRenaming(false);
                  setRenameDraft(presetName);
                }}
              >
                取消
              </Button>
              {!renameValidation.valid && renameValidation.error ? (
                <div className={s.renameError} role="alert">
                  {renameValidation.error}
                </div>
              ) : null}
            </div>
          ) : (
            <>
              <h3 className={s.detailTitle} title={presetName}>
                {presetName}
              </h3>
              {!isRebuild ? (
                <button
                  type="button"
                  className={s.renameIconBtn}
                  title="重命名预设"
                  aria-label="重命名预设"
                  disabled={isSaving}
                  onClick={() => {
                    setRenameDraft(presetName);
                    setRenaming(true);
                  }}
                  data-testid="moa-rename-btn"
                >
                  <ChatEditIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
            </>
          )}

          {presetName === defaultPreset ? (
            <span className={s.defaultPill}>默认预设</span>
          ) : null}

          <span className={s.collabToggleWrap}>
            <span>协作</span>
            <Switch
              size="sm"
              checked={preset.enabled}
              aria-label="启用多模型协作"
              disabled={isSaving}
              onCheckedChange={(checked) =>
                onChangePreset((prev) => ({ ...prev, enabled: checked }))
              }
              data-testid="moa-preset-enabled-switch"
            />
          </span>
        </div>

        <div className={s.detailActions}>
          {!isRebuild && presetName !== defaultPreset ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving}
              onClick={onSetDefault}
              data-testid="moa-set-default-btn"
            >
              设为默认
            </Button>
          ) : null}
          {!isRebuild ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving}
                onClick={onDuplicate}
                data-testid="moa-duplicate-btn"
              >
                复制
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSaving || !canDelete}
                title={!canDelete ? "至少保留一个预设" : undefined}
                onClick={onDelete}
                data-testid="moa-delete-btn"
              >
                删除
              </Button>
            </>
          ) : null}
          {isRebuild && onCancelRebuild ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving}
              onClick={onCancelRebuild}
            >
              取消重建
            </Button>
          ) : null}
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            loading={isSaving}
            leadingIcon={<CtrlCheckIcon size={12} aria-hidden="true" />}
            onClick={onSave}
            data-testid="moa-save-btn"
          >
            {isRebuild ? "保存重建组合" : "保存配置"}
          </Button>
          {!isRebuild ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={isTryingInChat}
              disabled={isSaving || isTryingInChat}
              trailingIcon={<CtrlArrowRightIcon size={12} aria-hidden="true" />}
              onClick={onTryInChat}
              data-testid="moa-try-in-chat-btn"
            >
              去对话试用
            </Button>
          ) : null}
        </div>
      </div>

      {/* Flow Editor Body */}
      <div className={s.flowBody}>
        {/* Stage 01: Reference Models */}
        <div className={s.stageCard} data-muted={!preset.enabled ? "true" : undefined}>
          <div className={s.stageHeader}>
            <div className={s.stageTitleRow}>
              <span className={s.stageNum}>01</span>
              <span className={s.stageTitle}>参考模型（并行独立作答）</span>
              <span className={s.stageSub}>各席互不可见，各自输出独立分析供汇总参考</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              leadingIcon={<CtrlPlusIcon size={12} aria-hidden="true" />}
              disabled={isSaving}
              onClick={addReference}
              data-testid="moa-add-ref-btn"
            >
              添加参考席
            </Button>
          </div>

          <div className={s.slotList}>
            {preset.reference_models.map((slot, index) => {
              const slotEnabled = slot.enabled !== false;
              return (
                <div
                  key={`ref-slot-${index}`}
                  className={s.slotRow}
                  data-disabled={!slotEnabled ? "true" : undefined}
                  data-testid={`moa-ref-slot-${index}`}
                >
                  <span className={s.slotIndex}>{index + 1}</span>
                  <div className={s.slotPickerWrap}>
                    <MoaSlotPicker
                      slot={slot}
                      candidates={candidates}
                      configuredProviders={configuredProviders}
                      ariaLabel={`参考席 ${index + 1} 模型`}
                      onChange={(next) => updateReference(index, next)}
                    />
                  </div>
                  <label className={s.effortGroup} title="单席思考深度（参考席不继承全局思考深度）">
                    <span className={s.effortLabel}>思考</span>
                    <select
                      className={s.effortSelect}
                      aria-label={`参考席 ${index + 1} 思考深度`}
                      value={slot.reasoning_effort ?? ""}
                      disabled={isSaving}
                      onChange={(event) => {
                        const raw = event.target.value;
                        updateReference(index, {
                          reasoning_effort: raw ? raw : null,
                        });
                      }}
                      data-testid={`moa-ref-effort-${index}`}
                    >
                      {MOA_SLOT_REASONING_OPTIONS.map((opt) => (
                        <option key={opt.value || "default"} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Switch
                    size="sm"
                    checked={slotEnabled}
                    aria-label={`启用参考席 ${index + 1}`}
                    disabled={isSaving}
                    onCheckedChange={(checked) => updateReference(index, { enabled: checked })}
                    data-testid={`moa-ref-enabled-${index}`}
                  />
                  <button
                    type="button"
                    className={s.slotRemoveBtn}
                    disabled={isSaving || preset.reference_models.length <= 1}
                    title={preset.reference_models.length <= 1 ? "至少保留一个参考席" : "移除此参考席"}
                    aria-label={`移除参考席 ${index + 1}`}
                    onClick={() => removeReference(index)}
                  >
                    <CtrlCloseIcon size={12} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className={s.hintBox}>
            <strong>配法说明：</strong>
            {pairingSummary}
          </div>
        </div>

        {/* Connector */}
        <div className={s.connector} aria-hidden="true">
          <span className={s.connectorLine} />
          <span className={s.connectorPill}>
            {preset.enabled
              ? `▾ ${activeRefs.length} 份独立参考意见汇总注入上下文 · 触发频次（${fanoutLabel}）`
              : "协作已关闭 · 本轮跳过参考席，仅调用汇总模型"}
          </span>
          <span className={s.connectorLine} />
        </div>

        {/* Stage 02: Aggregator Model */}
        <div className={s.stageCard}>
          <div className={s.stageHeader}>
            <div className={s.stageTitleRow}>
              <span className={s.stageNum}>02</span>
              <span className={s.stageTitle}>汇总模型（综合裁决与执行工具）</span>
              <span className={s.stageSub}>负责最终回答、流式输出与本轮全部工具调用</span>
            </div>
          </div>

          <div className={s.slotRow} data-testid="moa-aggregator-slot">
            <span className={s.aggregatorRoleBadge}>汇总</span>
            <div className={s.slotPickerWrap}>
              <MoaSlotPicker
                slot={preset.aggregator}
                candidates={candidates}
                configuredProviders={configuredProviders}
                ariaLabel="汇总席模型"
                onChange={(next) => updateAggregator(next)}
              />
            </div>
            <label className={s.effortGroup} title="汇总席思考深度（未指定时继承全局思考深度）">
              <span className={s.effortLabel}>思考</span>
              <select
                className={s.effortSelect}
                aria-label="汇总席思考深度"
                value={preset.aggregator.reasoning_effort ?? ""}
                disabled={isSaving}
                onChange={(event) => {
                  const raw = event.target.value;
                  updateAggregator({
                    reasoning_effort: raw ? raw : null,
                  });
                }}
                data-testid="moa-aggregator-effort"
              >
                {MOA_SLOT_REASONING_OPTIONS.map((opt) => (
                  <option key={opt.value || "default"} value={opt.value}>
                    {opt.value === "" ? "继承全局" : opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className={s.hintBox} data-tone={aggregatorIsCodex ? "warning" : undefined}>
            <strong>渠道与流式提示：</strong>
            全部工具调用均按汇总席所在模型渠道计费。Google Gemini 支持逐字流式返回；ChatGPT（Codex）作为汇总席时会等待完成后整段输出。
          </div>
        </div>

        {/* Collapsible Advanced Parameters */}
        <div className={s.advancedBox}>
          <button
            type="button"
            className={s.advancedTrigger}
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((prev) => !prev)}
            data-testid="moa-advanced-toggle"
          >
            <span className={s.advancedTriggerLeft}>
              <UiSlidersIcon size={12} aria-hidden="true" />
              <span className={s.advancedTitle}>高级参数</span>
              <span className={s.advancedSummary}>{formatMoaAdvancedSummary(preset)}</span>
            </span>
            <span className={s.advancedTriggerRight}>
              <span>{advancedOpen ? "收起" : "展开"}</span>
              {advancedOpen ? (
                <CtrlChevronDownIcon size={12} aria-hidden="true" />
              ) : (
                <CtrlChevronRightIcon size={12} aria-hidden="true" />
              )}
            </span>
          </button>

          {advancedOpen ? (
            <div className={s.advancedBody} data-testid="moa-advanced-body">
              <div className={s.advancedField}>
                <label className={s.advancedFieldLabel} htmlFor="moa-fanout-mode">
                  触发频次
                </label>
                <div className={s.advancedInlineRow}>
                  <select
                    id="moa-fanout-mode"
                    className={s.advancedSelect}
                    value={fanoutParsed.mode}
                    disabled={isSaving}
                    onChange={(event) => {
                      const nextMode = event.target.value as MoaFanoutMode;
                      onChangePreset((prev) => ({
                        ...prev,
                        fanout: serializeMoaFanout(nextMode, fanoutParsed.everyN),
                      }));
                    }}
                  >
                    {MOA_FANOUT_MODES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                  {fanoutParsed.mode === "every_n" ? (
                    <Input
                      className={s.advancedNumInput}
                      type="number"
                      min={1}
                      max={99}
                      value={String(fanoutParsed.everyN)}
                      aria-label="每 N 步间隔"
                      disabled={isSaving}
                      onChange={(event) => {
                        const n = Number(event.target.value);
                        onChangePreset((prev) => ({
                          ...prev,
                          fanout: serializeMoaFanout("every_n", Number.isFinite(n) && n >= 1 ? n : 2),
                        }));
                      }}
                    />
                  ) : null}
                </div>
                <span className={s.advancedFieldHelp}>
                  默认每轮用户消息仅触发 1 次参考扇出，避免长工具循环中重复计费。
                </span>
              </div>

              <div className={s.advancedField}>
                <label className={s.advancedFieldLabel} htmlFor="moa-ref-timeout">
                  参考超时（秒）
                </label>
                <Input
                  id="moa-ref-timeout"
                  type="number"
                  min={1}
                  step="any"
                  value={preset.reference_timeout == null ? "" : String(preset.reference_timeout)}
                  placeholder="留空继承默认 900s"
                  disabled={isSaving}
                  onChange={(event) => {
                    const parsed = parseOptionalNumber(event.target.value);
                    onChangePreset((prev) => ({
                      ...prev,
                      reference_timeout: parsed !== null && parsed > 0 ? parsed : null,
                    }));
                  }}
                />
                <span className={s.advancedFieldHelp}>
                  单席参考调用超时阈值；留空沿用辅助模型默认超时（900 秒）。
                </span>
              </div>

              <div className={s.advancedField}>
                <label className={s.advancedFieldLabel} htmlFor="moa-degraded-policy">
                  失败降级策略
                </label>
                <select
                  id="moa-degraded-policy"
                  className={s.advancedSelect}
                  value={preset.degraded_reference_policy === "silent" ? "silent" : "loud"}
                  disabled={isSaving}
                  onChange={(event) => {
                    onChangePreset((prev) => ({
                      ...prev,
                      degraded_reference_policy: event.target.value,
                    }));
                  }}
                >
                  {MOA_DEGRADED_POLICIES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <span className={s.advancedFieldHelp}>
                  某席超时或失败时，是否向汇总席显式标注缺失的参考席。
                </span>
              </div>

              <div className={s.advancedField}>
                <span className={s.advancedFieldLabel}>温度覆盖（留空走服务商默认）</span>
                <div className={s.tempGrid}>
                  <Input
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={preset.reference_temperature == null ? "" : String(preset.reference_temperature)}
                    placeholder="参考温度（默认）"
                    aria-label="参考模型温度"
                    disabled={isSaving}
                    onChange={(event) => {
                      const parsed = parseOptionalNumber(event.target.value);
                      onChangePreset((prev) => ({
                        ...prev,
                        reference_temperature: parsed !== null && parsed >= 0 ? parsed : null,
                      }));
                    }}
                  />
                  <Input
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={preset.aggregator_temperature == null ? "" : String(preset.aggregator_temperature)}
                    placeholder="汇总温度（默认）"
                    aria-label="汇总模型温度"
                    disabled={isSaving}
                    onChange={(event) => {
                      const parsed = parseOptionalNumber(event.target.value);
                      onChangePreset((prev) => ({
                        ...prev,
                        aggregator_temperature: parsed !== null && parsed >= 0 ? parsed : null,
                      }));
                    }}
                  />
                </div>
                <span className={s.advancedFieldHelp}>
                  评审场景可设为 0.2~0.4 让结论更稳定；留空沿用服务商默认温度。
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* Footer Status Bar */}
      <div className={s.detailFooter}>
        <div className={s.footerStatus}>
          {error ? (
            <span className={s.footerError} role="alert" data-testid="moa-error-banner">
              {error}
            </span>
          ) : savedFlash ? (
            <span className={s.footerSaved} data-testid="moa-saved-flash">
              <CtrlCheckIcon size={12} aria-hidden="true" />
              <span>已保存并同步至模型选择器「MoA」分组</span>
            </span>
          ) : isDirty ? (
            <span className={s.footerDirty} data-testid="moa-dirty-indicator">
              <span className={s.dirtyDot} aria-hidden="true" />
              <span>当前预设存在未保存修改</span>
            </span>
          ) : (
            <span>预设名支持中文、字母、数字与单空格，切对话即生效</span>
          )}
        </div>
        <span>默认预设：{defaultPreset}</span>
      </div>
    </section>
  );
}
