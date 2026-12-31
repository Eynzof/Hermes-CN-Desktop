import { useOptionalConfirm } from "@/lib/use-confirm";
import { runtime } from "@/lib/runtime";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import { useStore } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { stepFindIndex, type FindMatchItem } from "@/lib/chat-find";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { UNSAVED_DISCARD_CONFIRM, type PreviewPanel } from "@/lib/preview-rail";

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
  const store = useStore();
  const confirm = useOptionalConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  const findParam = searchParams.get("find")?.trim() || "";
  const [query, setQuery] = useState(() => findParam);
  const [activeIndex, setActiveIndex] = useState(0);
  const [matches, setMatches] = useState<FindMatchItem[]>([]);
  const [focusNonce, setFocusNonce] = useState(0);
  const panelBeforeFindRef = useRef<PreviewPanel | null>(null);
  const previewPanelRef = useRef(previewPanel);
  previewPanelRef.current = previewPanel;
  const prevTaskIdRef = useRef<string | undefined>(taskId);
  const onSessionResetRef = useRef(onSessionReset);
  onSessionResetRef.current = onSessionReset;

  const active = previewPanel === "find";

  const openFindTab = useCallback(() => {
    if (previewPanelRef.current !== "find") {
      panelBeforeFindRef.current = previewPanelRef.current;
      selectPreviewPanel("find");
    }
    setFocusNonce((nonce) => nonce + 1);
  }, [selectPreviewPanel]);

  const closeFindTab = useCallback(() => {
    if (previewPanelRef.current !== "find") return;
    const previous = panelBeforeFindRef.current;
    panelBeforeFindRef.current = null;
    selectPreviewPanel(previous && previous !== "find" ? previous : null);
  }, [selectPreviewPanel]);

  useEffect(() => {
    const taskChanged = prevTaskIdRef.current !== taskId;
    if (taskChanged) {
      prevTaskIdRef.current = taskId;
      setMatches([]);
      panelBeforeFindRef.current = null;
      onSessionResetRef.current?.();
    }

    if (findParam) {
      setQuery(findParam);
      setActiveIndex(0);
      openFindTab();
      setSearchParams(
        (prev) => {
          if (!prev.has("find")) return prev;
          const next = new URLSearchParams(prev);
          next.delete("find");
          return next;
        },
        { replace: true },
      );
      return;
    }

    if (taskChanged) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [findParam, openFindTab, setSearchParams, taskId]);

  useEffect(() => {
    let active = true;
    const switchPanel = (callback: () => void) => {
      if (previewPanelRef.current !== "files" || !store.get(previewEditorDirtyAtom)) {
        callback();
      } else {
        void confirm?.confirm({
          title: "放弃未保存的修改？", body: UNSAVED_DISCARD_CONFIRM, confirmLabel: "放弃修改", danger: true,
        }).then((accepted) => {
          if (!active || !accepted) return;
          store.set(previewEditorDirtyAtom, false);
          callback();
        });
      }
      return true;
    };
    const unbind = [
      registerGlobalShortcut({
        actionId: "chat.toggle-preview", priority: 50,
        handler: () => switchPanel(togglePreviewPanel),
      }),
      registerGlobalShortcut({
        actionId: "chat.find", priority: 50,
        handler: () => switchPanel(openFindTab),
      }),
      registerGlobalShortcut({
        actionId: "panel.terminal", priority: 50,
        handler: () => {
          if (runtime.isRemote()) return false;
          return switchPanel(() => selectPreviewPanel(previewPanelRef.current === "terminal" ? null : "terminal"));
        },
      }),
    ];
    return () => { active = false; unbind.forEach((unregister) => unregister()); };
  }, [confirm, openFindTab, selectPreviewPanel, store, taskId, togglePreviewPanel]);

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
