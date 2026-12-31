import { useEffect, useRef } from "react";

/** WebKit may send the candidate-confirming keydown just after compositionend. */
export function useImeComposition() {
  const imeComposingRef = useRef(false);
  const endTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(endTimer.current), []);
  const handleCompositionStart = () => {
    window.clearTimeout(endTimer.current);
    imeComposingRef.current = true;
  };
  const handleCompositionEnd = () => {
    window.clearTimeout(endTimer.current);
    endTimer.current = window.setTimeout(() => { imeComposingRef.current = false; }, 0);
  };
  return { imeComposingRef, handleCompositionStart, handleCompositionEnd };
}
