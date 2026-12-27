import { useEffect, useRef, useState } from "react";
import { Command } from "cmdk";
import { ModelBrandIcon } from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import s from "./model-combobox.module.css";

const MAX_VISIBLE = 200;

export interface ModelComboboxProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onOpen?: () => void;
  options: string[];
  provider?: string;
  baseUrl?: string;
  missingFromServer?: (id: string) => boolean;
  placeholder?: string;
  disabled?: boolean;
}

export function filterOptions(options: string[], query: string): string[] {
  if (!query) return options;
  const q = query.toLowerCase();
  return options.filter((id) => id.toLowerCase().includes(q));
}

export function ModelCombobox({
  label,
  value,
  onChange,
  onOpen,
  options,
  provider,
  baseUrl,
  missingFromServer,
  placeholder,
  disabled,
}: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const composingRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reflect external value changes while the popover is closed.
  useEffect(() => {
    if (!open) setQuery(value);
  }, [value, open]);

  // cmdk assumes its list is always visible and hard-codes aria-expanded=true.
  // This combobox places that list in a controlled Popover, so keep the DOM
  // attribute aligned with the actual popup state after each render.
  useEffect(() => {
    inputRef.current?.setAttribute("aria-expanded", open ? "true" : "false");
  }, [open, query]);

  const filtered = filterOptions(options, query);
  const visible = filtered.slice(0, MAX_VISIBLE);
  const overflowCount = filtered.length - visible.length;
  const isFreeForm = query.length > 0 && !options.includes(query);

  const commit = (next: string) => {
    onChange(next);
    setQuery(next);
    setOpen(false);
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      onOpen?.();
      setQuery("");
    } else {
      setQuery(value);
    }
  };

  return (
    <Command
      label={label}
      shouldFilter={false}
      loop
      className={s.root}
      onKeyDown={(event) => {
        if (composingRef.current || event.nativeEvent.isComposing) {
          // Let the IME consume Arrow / Enter during composition.
          event.stopPropagation();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          handleOpenChange(false);
          return;
        }
        if (event.key === "Enter" && isFreeForm && visible.length === 0) {
          event.preventDefault();
          commit(query);
        }
      }}
    >
      <Popover.Root open={open} onOpenChange={handleOpenChange}>
        <Popover.Anchor asChild>
          <div className={s.inputWrap}>
            <ModelBrandIcon
              model={open ? query || value : value}
              provider={provider}
              baseUrl={baseUrl}
              size={12}
              className={s.inputIcon}
              aria-hidden="true"
            />
            <Command.Input
              ref={inputRef}
              className={s.input}
              value={query}
              onValueChange={(next) => {
                setQuery(next);
                if (!open) {
                  onOpen?.();
                  setOpen(true);
                }
              }}
              onClick={() => {
                if (!open) handleOpenChange(true);
              }}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              placeholder={placeholder ?? "搜索或输入模型 ID"}
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
            />
          </div>
        </Popover.Anchor>
        <Popover.Portal forceMount>
          <Popover.Content
            forceMount
            className={s.panel}
            align="start"
            sideOffset={4}
            onOpenAutoFocus={(event) => {
              // Keep focus on the input — Popover would otherwise pull it into the panel.
              event.preventDefault();
            }}
          >
            {isFreeForm && (
              <Command.Item
                value={`__custom__${query}`}
                className={s.freeFormHint}
                onSelect={() => commit(query)}
              >
                <ModelBrandIcon
                  model={query}
                  provider={provider}
                  baseUrl={baseUrl}
                  size={12}
                  className={s.optionIcon}
                  aria-hidden="true"
                />
                <span>
                  按 Enter 使用自定义 ID：<b>{query}</b>
                </span>
              </Command.Item>
            )}
            <Command.List className={s.list}>
              {visible.length === 0 && !isFreeForm && (
                <Command.Empty className={s.empty}>没有匹配的模型</Command.Empty>
              )}
              {visible.map((id) => (
                <Command.Item
                  key={id}
                  value={id}
                  className={s.option}
                  onSelect={() => commit(id)}
                >
                  <ModelBrandIcon
                    model={id}
                    provider={provider}
                    baseUrl={baseUrl}
                    size={12}
                    className={s.optionIcon}
                    aria-hidden="true"
                  />
                  <span className={s.optionText}>{id}</span>
                  {missingFromServer?.(id) && <span className={s.listingNote}>已配置（服务商未列出）</span>}
                </Command.Item>
              ))}
            </Command.List>
            {overflowCount > 0 && (
              <div className={s.footer}>还有 {overflowCount} 个，继续输入可缩小范围</div>
            )}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </Command>
  );
}
