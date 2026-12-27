import { useMemo, useState } from "react";
import {
  ChatSearchIcon,
  CtrlCheckIcon,
  CtrlChevronDownIcon,
  ModelBrandIcon,
  resolveModelBrand,
} from "@hermes/icons";
import { Button, Input, Popover } from "@hermes/shared-ui";
import type { MoaModelSlot } from "@hermes/protocol";
import { expandSearchQuery } from "@/lib/model-search-aliases";
import { providerIconBrand } from "@/components/brand/brand-icons";
import s from "./moa-overlays.module.css";

export interface MoaModelCandidate {
  key: string;
  providerSlug: string;
  providerName: string;
  vendor: string;
  model: string;
  iconKey?: string;
  baseUrl?: string;
}

export interface MoaSlotPickerProps {
  slot: MoaModelSlot;
  candidates: readonly MoaModelCandidate[];
  configuredProviders: ReadonlySet<string>;
  ariaLabel: string;
  onChange: (next: { provider: string; model: string }) => void;
}

function CandidateIcon({
  model,
  provider,
  iconKey,
  baseUrl,
}: {
  model?: string;
  provider?: string;
  iconKey?: string;
  baseUrl?: string;
}) {
  const resolved = resolveModelBrand({ model, provider, baseUrl });
  const brand = resolved !== "unknown" ? resolved : providerIconBrand(iconKey);
  return <ModelBrandIcon brand={brand || "unknown"} size={16} aria-hidden="true" />;
}

export function MoaSlotPicker({
  slot,
  candidates,
  configuredProviders,
  ariaLabel,
  onChange,
}: MoaSlotPickerProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [manualProvider, setManualProvider] = useState(slot.provider);
  const [manualModel, setManualModel] = useState(slot.model);

  const matchedCandidate = useMemo(
    () =>
      candidates.find(
        (c) => c.providerSlug === slot.provider && c.model === slot.model,
      ),
    [candidates, slot.model, slot.provider],
  );

  const providerKnown =
    !slot.provider ||
    configuredProviders.has(slot.provider) ||
    candidates.some((c) => c.providerSlug === slot.provider);

  const providerDisplayName = useMemo(() => {
    if (matchedCandidate) return matchedCandidate.providerName;
    const sameProvider = candidates.find((c) => c.providerSlug === slot.provider);
    return sameProvider?.providerName || slot.provider;
  }, [candidates, matchedCandidate, slot.provider]);

  const filtered = useMemo(() => {
    const expanded = expandSearchQuery(search);
    if (!expanded) return candidates;
    const tokens = expanded.split(/\s+/).filter(Boolean);
    return candidates.filter((candidate) => {
      const haystack = [
        candidate.model,
        candidate.providerName,
        candidate.providerSlug,
        candidate.vendor,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return tokens.some((token) => haystack.includes(token));
    });
  }, [candidates, search]);

  const grouped = useMemo(() => {
    const byProvider = new Map<string, { label: string; items: MoaModelCandidate[] }>();
    for (const candidate of filtered) {
      const existing = byProvider.get(candidate.providerSlug);
      if (existing) {
        existing.items.push(candidate);
      } else {
        byProvider.set(candidate.providerSlug, {
          label: `${candidate.providerName} · ${candidate.providerSlug}`,
          items: [candidate],
        });
      }
    }
    return Array.from(byProvider.entries());
  }, [filtered]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setSearch("");
      setManualProvider(slot.provider);
      setManualModel(slot.model);
    }
  };

  const applyManual = () => {
    const nextProvider = manualProvider.trim();
    const nextModel = manualModel.trim();
    if (!nextProvider || !nextModel || nextProvider.toLowerCase() === "moa") return;
    onChange({ provider: nextProvider, model: nextModel });
    setOpen(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.pickerTrigger}
          data-open={open ? "true" : undefined}
          data-testid={`moa-slot-picker-${ariaLabel}`}
          aria-label={ariaLabel}
          aria-expanded={open}
        >
          <span className={s.pickerTriggerMain}>
            {slot.model ? (
              <>
                <CandidateIcon
                  model={slot.model}
                  provider={slot.provider}
                  iconKey={matchedCandidate?.iconKey}
                  baseUrl={matchedCandidate?.baseUrl}
                />
                <span className={s.pickerTriggerText}>
                  <span className={s.pickerModelId}>{slot.model}</span>
                  <span className={s.pickerProviderMeta}>
                    {providerDisplayName && providerDisplayName !== slot.provider
                      ? `${providerDisplayName} · ${slot.provider}`
                      : slot.provider}
                  </span>
                </span>
              </>
            ) : (
              <span className={s.pickerPlaceholder}>选择服务商与模型…</span>
            )}
          </span>
          {!providerKnown && slot.provider ? (
            <span className={s.pickerUnconfigured} title={`当前未检测到已登录的 ${slot.provider} 渠道`}>
              渠道未配置
            </span>
          ) : null}
          <CtrlChevronDownIcon size={12} aria-hidden="true" />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          className={s.pickerPopover}
          side="bottom"
          align="start"
          sideOffset={4}
          data-testid="moa-slot-picker-popover"
        >
          <div className={s.pickerSearchWrap}>
            <ChatSearchIcon size={12} aria-hidden="true" />
            <input
              type="text"
              className={s.pickerSearchInput}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索模型或渠道（支持中文别名，如 neon / astra / 千问）"
              aria-label="搜索模型或渠道"
              autoFocus
            />
          </div>

          <div className={s.pickerList} role="listbox" aria-label="可选模型列表">
            {grouped.length === 0 ? (
              <div className={s.pickerEmpty}>
                {candidates.length === 0
                  ? "当前暂无已鉴权渠道，可在下方手动填写服务商与模型 ID。"
                  : "未找到匹配的模型，可在下方手动输入。"}
              </div>
            ) : (
              grouped.map(([slug, group]) => (
                <div key={slug}>
                  <div className={s.pickerGroupLabel}>{group.label}</div>
                  {group.items.map((candidate) => {
                    const isSelected =
                      candidate.providerSlug === slot.provider && candidate.model === slot.model;
                    return (
                      <button
                        key={candidate.key}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={s.pickerOption}
                        data-selected={isSelected ? "true" : undefined}
                        onClick={() => {
                          onChange({ provider: candidate.providerSlug, model: candidate.model });
                          setOpen(false);
                        }}
                      >
                        <span className={s.pickerOptionMain}>
                          <CandidateIcon
                            model={candidate.model}
                            provider={candidate.providerSlug}
                            iconKey={candidate.iconKey}
                            baseUrl={candidate.baseUrl}
                          />
                          <span className={s.pickerOptionText}>
                            <span className={s.pickerOptionModel}>{candidate.model}</span>
                            <span className={s.pickerOptionProvider}>
                              {candidate.providerName} · {candidate.providerSlug}
                            </span>
                          </span>
                        </span>
                        {isSelected ? <CtrlCheckIcon size={12} aria-hidden="true" /> : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className={s.pickerManualSection}>
            <div className={s.pickerManualTitle}>手动指定（兜底）</div>
            <div className={s.pickerManualRow}>
              <Input
                mono
                value={manualProvider}
                onChange={(event) => setManualProvider(event.target.value)}
                placeholder="provider slug"
                aria-label="手动输入服务商"
              />
              <Input
                mono
                value={manualModel}
                onChange={(event) => setManualModel(event.target.value)}
                placeholder="model ID"
                aria-label="手动输入模型 ID"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  !manualProvider.trim() ||
                  !manualModel.trim() ||
                  manualProvider.trim().toLowerCase() === "moa"
                }
                onClick={applyManual}
              >
                应用
              </Button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
