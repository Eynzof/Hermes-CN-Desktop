import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";
import { sessionStorageKey } from "@/lib/connection-scope";
import { DEFAULT_PREVIEW_PANEL, normalizePreviewPanel, PREVIEW_PANEL_QUERY_KEY, type PreviewPanel } from "@/lib/preview-rail";
import { readUiValue, removeUiValue, subscribeUiStore, writeUiValue } from "@/lib/ui-store";

export function previewPanelStorageKey(profile: string, sessionId: string) {
  return sessionStorageKey(`hermes.preview-panel/${encodeURIComponent(profile)}/${encodeURIComponent(sessionId)}`);
}

export function useSessionPreviewPanel(profile: string, sessionId?: string) {
  const key = sessionId ? previewPanelStorageKey(profile, sessionId) : undefined;
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get(PREVIEW_PANEL_QUERY_KEY);
  const read = () => key ? readUiValue<PreviewPanel | null>(key, null) : null;
  const saved = useSyncExternalStore(subscribeUiStore, read, read);
  const panel = fromUrl === null ? saved : normalizePreviewPanel(fromUrl);

  // A direct link is an explicit request to open this tab in this conversation.
  useEffect(() => {
    if (key && fromUrl !== null) {
      const tab = normalizePreviewPanel(fromUrl);
      if (readUiValue<PreviewPanel | null>(key, null) !== tab) writeUiValue(key, tab);
    }
  }, [key, fromUrl]);

  const select = useCallback((next: PreviewPanel | null) => {
    if (!key) return;
    if (next) writeUiValue(key, next);
    else removeUiValue(key);
    setParams(previous => {
      const result = new URLSearchParams(previous);
      if (next) result.set(PREVIEW_PANEL_QUERY_KEY, next);
      else result.delete(PREVIEW_PANEL_QUERY_KEY);
      return result;
    }, { replace: true });
  }, [key, setParams]);

  const toggle = useCallback(() => select(panel ? null : DEFAULT_PREVIEW_PANEL), [panel, select]);
  return { panel, select, toggle };
}
