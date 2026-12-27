import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isOpenFindShortcut, stepFindIndex, type FindMatchItem } from "@/lib/chat-find";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import type { PreviewPanel } from "@/lib/preview-rail";

interface UseDetailFindControllerArgs {
  taskId: string | undefined;
  previewPanel: PreviewPanel | null;
  selectPreviewPanel: (panel: PreviewPanel | null) => void;
  togglePreviewPanel: () => void;
  onSessionReset?: () => void;
}

export function useDetailFindController({
  taskId,
  previewPanel,
  selectPreviewPanel,
  togglePreviewPanel,
  onSessionReset,
}: UseDetailFindControllerArgs) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [matches, setMatches] = useState<FindMatchItem[]>([]);
  const [focusNonce, setFocusNonce] = useState(0);
  const panelBeforeFindRef = useRef<PreviewPanel | null>(null);
  const onSessionResetRef = useRef(onSessionReset);
  onSessionResetRef.current = onSessionReset;

  const active = previewPanel === "find";

  const openFindTab = useCallback(() => {
    if (previewPanel !== "find") {
      panelBeforeFindRef.current = previewPanel;
      selectPreviewPanel("find");
    }
    setFocusNonce((nonce) => nonce + 1);
  }, [previewPanel, selectPreviewPanel]);

  const closeFindTab = useCallback(() => {
    if (previewPanel !== "find") return;
    const previous = panelBeforeFindRef.current;
    panelBeforeFindRef.current = null;
    selectPreviewPanel(previous && previous !== "find" ? previous : null);
  }, [previewPanel, selectPreviewPanel]);

  useEffect(() => {
    setQuery("");
    setActiveIndex(0);
    setMatches([]);
    panelBeforeFindRef.current = null;
    onSessionResetRef.current?.();
  }, [taskId]);

  useEffect(() => {
    return registerGlobalShortcut({
      id: "detail.preview-and-find",
      priority: 50,
      handler: (event) => {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
          event.preventDefault();
          togglePreviewPanel();
          return true;
        }
        if (isOpenFindShortcut(event)) {
          event.preventDefault();
          openFindTab();
          return true;
        }
      },
    });
  }, [openFindTab, togglePreviewPanel]);

  const handleQueryChange = useCallback((next: string) => {
    setQuery(next);
    setActiveIndex(0);
  }, []);

  const handleNext = useCallback(() => {
    setActiveIndex((current) => stepFindIndex(current, matches.length, "next"));
  }, [matches.length]);

  const handlePrevious = useCallback(() => {
    setActiveIndex((current) => stepFindIndex(current, matches.length, "previous"));
  }, [matches.length]);

  const handleSelectMatch = useCallback((index: number) => {
    setActiveIndex(index);
  }, []);

  const handleMatchesChange = useCallback((nextMatches: FindMatchItem[]) => {
    setMatches(nextMatches);
  }, []);

  const handleActiveIndexClamp = useCallback((nextIndex: number) => {
    setActiveIndex(nextIndex);
  }, []);

  const timelineFindExternal = useMemo(
    () => ({
      active,
      query,
      activeIndex,
      onMatchesChange: handleMatchesChange,
      onActiveIndexClamp: handleActiveIndexClamp,
    }),
    [active, activeIndex, handleActiveIndexClamp, handleMatchesChange, query],
  );

  return {
    query,
    activeIndex,
    matches,
    focusNonce,
    closeFindTab,
    handleQueryChange,
    handleNext,
    handlePrevious,
    handleSelectMatch,
    timelineFindExternal,
  };
}
