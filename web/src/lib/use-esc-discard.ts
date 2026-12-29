import { useCallback, useEffect, useRef, useState } from "react";

/** 有未保存草稿改动时，二次 Esc 确认放弃的时间窗口（毫秒）。 */
export const ESC_DISCARD_WINDOW_MS = 2500;
export const ESC_DISCARD_HINT_TEXT = "再次按 Esc 放弃修改";

export interface EscapeKeyEventLike {
  key: string;
  keyCode?: number;
  repeat?: boolean;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
    repeat?: boolean;
  };
  preventDefault: () => void;
  stopPropagation?: () => void;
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
  /** 可选时钟注入（便于确定性测试）。 */
  now?: () => number;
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
 * - 长按触发的 `repeat === true` 消费事件但不确认放弃，防止长按 Esc 误丢草稿
 * - 无未保存改动时第 1 次 Esc 直接退出
 * - 有未保存改动时第 1 次 Esc 进入待确认态并记录绝对截止时间戳，窗口期内第 2 次非重复 Esc 才放弃退出
 * - 已处理的 Esc 同步调用 `preventDefault()` 与 `stopPropagation()`，避免冒泡触发外层面板关闭
 */
export function useEscDiscard({
  isDirty,
  onDiscard,
  windowMs = ESC_DISCARD_WINDOW_MS,
  now = Date.now,
}: UseEscDiscardOptions): UseEscDiscardResult {
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const deadlineRef = useRef<number>(0);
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
    deadlineRef.current = 0;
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
      event.stopPropagation?.();

      if (!isDirty) {
        reset();
        onDiscard();
        return true;
      }

      // 长按 Esc 产生的重复 keydown 消费事件，绝不视作二次确认放弃。
      if (event.repeat || event.nativeEvent?.repeat) {
        return true;
      }

      const currentMs = now();
      if (armedRef.current && currentMs <= deadlineRef.current) {
        reset();
        onDiscard();
        return true;
      }

      clearTimer();
      armedRef.current = true;
      deadlineRef.current = currentMs + windowMs;
      setArmed(true);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        armedRef.current = false;
        deadlineRef.current = 0;
        setArmed(false);
      }, windowMs);
      return true;
    },
    [clearTimer, isDirty, now, onDiscard, reset, windowMs],
  );

  return {
    armed,
    hintText: armed ? ESC_DISCARD_HINT_TEXT : null,
    handleEscapeKeyDown,
    reset,
  };
}
