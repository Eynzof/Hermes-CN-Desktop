import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";
import { sessionStorageKey } from "@/lib/connection-scope";
import { DEFAULT_PREVIEW_PANEL, normalizePreviewPanel, PREVIEW_PANEL_QUERY_KEY, type PreviewPanel } from "@/lib/preview-rail";
import { readUiValue, removeUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";
import { recordFeatureUsed, type TelemetryFeatureId } from "@/lib/telemetry-features";

const PREVIEW_PANEL_FEATURE: Partial<Record<PreviewPanel, TelemetryFeatureId>> = {
  files: "chat_preview_files",
  artifacts: "chat_preview_artifacts",
  logs: "chat_preview_trace",
  subagents: "chat_preview_subagents",
};

export function previewPanelStorageKey(profile: string, sessionId: string) {
  return sessionStorageKey(`hermes.preview-panel/${encodeURIComponent(profile)}/${encodeURIComponent(sessionId)}`);
}

export function useSessionPreviewPanel(profile: string, sessionId?: string) {
  const key = sessionId ? previewPanelStorageKey(profile, sessionId) : undefined;
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get(PREVIEW_PANEL_QUERY_KEY);
  const read = () => {
    if (!key) return null;
    const raw = readUiValue<PreviewPanel | null>(key, null);
    return raw === null ? null : normalizePreviewPanel(raw);
  };
  const subscribe = useCallback(
    (onStoreChange: () => void) => (key ? subscribeUiKey(key, onStoreChange) : () => {}),
    [key],
  );
  const saved = useSyncExternalStore(subscribe, read, read);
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
    const normalized = next === null ? null : normalizePreviewPanel(next);
    if (normalized) {
      writeUiValue(key, normalized);
      const feature = PREVIEW_PANEL_FEATURE[normalized];
      if (feature) recordFeatureUsed(feature);
    } else removeUiValue(key);
    setParams(previous => {
      const result = new URLSearchParams(previous);
      if (normalized) result.set(PREVIEW_PANEL_QUERY_KEY, normalized);
      else result.delete(PREVIEW_PANEL_QUERY_KEY);
      return result;
    }, { replace: true });
  }, [key, setParams]);

  const toggle = useCallback(() => select(panel ? null : DEFAULT_PREVIEW_PANEL), [panel, select]);
  return { panel, select, toggle };
}
