import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import { Button } from "@hermes/shared-ui";
import {
  MAX_MEMORY_CHAR_LIMIT,
  MIN_MEMORY_CHAR_LIMIT,
  useSaveMemoryCharLimit,
} from "@/hooks/use-memory";
import { isProfileAuthorityLocked, subscribeUiStore } from "@/lib/ui-store";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./memory-limit-control.module.css";

export interface MemoryLimitControlProps {
  currentLimit: number;
  used: number;
  profile?: string;
  onSaved?: (nextLimit: number) => void;
}

function errorMessage(error: unknown): string {
  return formatOperationError(error, "保存容量上限");
}

export function MemoryLimitControl({ currentLimit, used, profile, onSaved }: MemoryLimitControlProps) {
  const authorityLocked = useSyncExternalStore(
    subscribeUiStore,
    isProfileAuthorityLocked,
    () => false,
  );
  const saveLimit = useSaveMemoryCharLimit(profile);
  const [draft, setDraft] = useState(String(currentLimit));
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft(String(currentLimit));
  }, [currentLimit]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1600);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const limit = Number(draft);
  const invalid =
    !Number.isInteger(limit) ||
    limit < MIN_MEMORY_CHAR_LIMIT ||
    limit > MAX_MEMORY_CHAR_LIMIT;
  const unchanged = limit === currentLimit;
  const helper = useMemo(() => {
    if (invalid) return `请输入 ${MIN_MEMORY_CHAR_LIMIT}–${MAX_MEMORY_CHAR_LIMIT} 之间的整数。`;
    if (limit < used) return "新上限比现有内容还短。已有内容不会被删掉，但要先精简，才能写入新记忆。";
    return `范围 ${MIN_MEMORY_CHAR_LIMIT}–${MAX_MEMORY_CHAR_LIMIT} 字符，修改后从新对话开始生效。`;
  }, [invalid, limit, used]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (invalid || unchanged || authorityLocked) return;
    saveLimit.mutate(limit, {
      onSuccess: () => {
        setSaved(true);
        onSaved?.(limit);
      },
    });
  };

  return (
    <form className={s.control} onSubmit={handleSubmit}>
      <div className={s.copy}>
        <label htmlFor="memory-char-limit">MEMORY.md 容量上限</label>
        <span>{helper}</span>
        {saveLimit.error && <span className={s.error}>{errorMessage(saveLimit.error)}</span>}
      </div>
      <div className={s.actions}>
        <div className={s.inputWrap}>
          <input
            id="memory-char-limit"
            type="number"
            min={MIN_MEMORY_CHAR_LIMIT}
            max={MAX_MEMORY_CHAR_LIMIT}
            step={1}
            inputMode="numeric"
            value={draft}
            disabled={authorityLocked || saveLimit.isPending}
            aria-invalid={invalid}
            onChange={(event) => setDraft(event.target.value)}
          />
          <span>字符</span>
        </div>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          loading={saveLimit.isPending}
          disabled={invalid || unchanged || authorityLocked}
        >
          {saved ? "已保存" : "保存上限"}
        </Button>
      </div>
    </form>
  );
}
