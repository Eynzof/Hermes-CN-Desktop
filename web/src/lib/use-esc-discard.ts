import { useCallback, useEffect, useRef, useState } from "react";

/** 有未保存草稿改动时，二次 Esc 确认放弃的时间窗口（毫秒）。 */
export const ESC_DISCARD_WINDOW_MS = 2500;
export const ESC_DISCARD_HINT_TEXT = "再次按 Esc 放弃修改";

export interface EscapeKeyEventLike {
  key: string;
  keyCode?: number;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
  preventDefault: () => void;
}

export function isImeComposingKeyEvent(
  event: Pick<EscapeKeyEventLike, "isComposing" | "keyCode" | "nativeEvent">,
  composingFlag = false,
): boolean {
  return Boolean(
    composingFlag ||
      event.isComposing ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229 ||
      event.nativeEvent?.keyCode === 229,
  );
}

export interface UseEscDiscardOptions {
  /** 草稿相对初始值是否存在未保存改动。 */
  isDirty: boolean;
  /** 确认放弃编辑时的回调。 */
  onDiscard: () => void;
  /** 二次按 Esc 确认窗口（默认 2500ms）。 */
  windowMs?: number;
}

export interface UseEscDiscardResult {
  armed: boolean;
  hintText: string | null;
  handleEscapeKeyDown: (event: EscapeKeyEventLike, composingFlag?: boolean) => boolean;
  reset: () => void;
}

/**
 * 2.5 秒二次 Esc 防误丢草稿 Hook：
 * - 忽略 IME 组合态 Esc（`isComposing || keyCode === 229`）
 * - 无未保存改动时第 1 次 Esc 直接退出
 * - 有未保存改动时第 1 次 Esc 进入待确认态并展示内联提示，窗口期内第 2 次 Esc 才放弃退出
 */
export function useEscDiscard({
  isDirty,
  onDiscard,
  windowMs = ESC_DISCARD_WINDOW_MS,
}: UseEscDiscardOptions): UseEscDiscardResult {
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    clearTimer();
    armedRef.current = false;
    setArmed(false);
  }, [clearTimer]);

  useEffect(() => {
    if (!isDirty && armedRef.current) {
      reset();
    }
  }, [isDirty, reset]);

  useEffect(() => clearTimer, [clearTimer]);

  const handleEscapeKeyDown = useCallback(
    (event: EscapeKeyEventLike, composingFlag = false): boolean => {
      if (event.key !== "Escape") return false;
      if (isImeComposingKeyEvent(event, composingFlag)) return false;

      event.preventDefault();

      if (!isDirty) {
        reset();
        onDiscard();
        return true;
      }

      if (armedRef.current) {
        reset();
        onDiscard();
        return true;
      }

      clearTimer();
      armedRef.current = true;
      setArmed(true);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        armedRef.current = false;
        setArmed(false);
      }, windowMs);
      return true;
    },
    [clearTimer, isDirty, onDiscard, reset, windowMs],
  );

  return {
    armed,
    hintText: armed ? ESC_DISCARD_HINT_TEXT : null,
    handleEscapeKeyDown,
    reset,
  };
}
