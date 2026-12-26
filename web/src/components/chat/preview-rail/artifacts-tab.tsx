import { useEffect, useMemo } from "react";
import { useAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { ExternalLink, Package } from "lucide-react";
import { LoadingState } from "@hermes/shared-ui";
import {
  activeArtifactSelectionAtom,
  useArtifactCapabilities,
  useArtifactDetail,
  useSessionArtifacts,
} from "@/hooks/use-artifacts";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { ARTIFACT_KIND_LABELS } from "@/components/artifacts/artifact-meta";
import { ArtifactRenderer } from "@/components/artifacts/artifact-renderer";
import s from "@/components/artifacts/artifacts.module.css";

export interface ArtifactsTabProps {
  /** Active conversation session id (runtime or persistent). */
  sessionId: string;
}

/**
 * Right-rail `PreviewRail` "产物" Tab.
 *
 * Works in both local and remote connection modes (never gated by
 * `localOnlyPanel`). Coordinates bidirectionally with inline `ArtifactCard`
 * clicks via `activeArtifactSelectionAtom` and links out to `/artifacts`.
 */
export function ArtifactsTab({ sessionId }: ArtifactsTabProps) {
  const navigate = useNavigate();
  const [selection, setSelection] = useAtom(activeArtifactSelectionAtom);
  const persistentSessionId = resolvePersistentSessionId(sessionId) ?? sessionId;
  const capabilities = useArtifactCapabilities();

  const sessionListQuery = useSessionArtifacts(persistentSessionId, {
    enabled: capabilities.artifactsSupported,
  });

  const sessionItems = useMemo(
    () => sessionListQuery.data?.items ?? [],
    [sessionListQuery.data?.items],
  );

  // If the current selection is an inline draft that has since been persisted
  // into `sessionItems`, upgrade seamlessly to the persisted slug.
  const matchedPersistedSlug = useMemo(() => {
    if (selection?.slug) return selection.slug;
    const draft = selection?.inlineDraft;
    if (!draft) return null;
    const match = sessionItems.find(
      (item) => item.title === draft.title && item.kind === draft.kind,
    );
    return match?.slug ?? null;
  }, [selection, sessionItems]);

  const activeSlug = useMemo(() => {
    if (matchedPersistedSlug) return matchedPersistedSlug;
    if (selection?.inlineDraft) return null;
    return sessionItems[0]?.slug ?? null;
  }, [matchedPersistedSlug, selection?.inlineDraft, sessionItems]);

  const detailQuery = useArtifactDetail(activeSlug, {
    enabled: capabilities.artifactsSupported && Boolean(activeSlug),
  });

  // Keep atom in sync when auto-selecting the first session artifact.
  useEffect(() => {
    if (!selection && activeSlug) {
      setSelection({ slug: activeSlug, view: "preview" });
    }
  }, [activeSlug, selection, setSelection]);

  const activeInlineDraft =
    !activeSlug && selection?.inlineDraft ? selection.inlineDraft : null;

  const openLibraryUrl = activeSlug
    ? `/artifacts?slug=${encodeURIComponent(activeSlug)}`
    : "/artifacts";

  return (
    <div className={s.root} data-testid="preview-rail-artifacts-tab">
      <div className={s.railHeader}>
        {sessionItems.length > 0 ? (
          <select
            className={s.railSelect}
            aria-label="切换当前会话产物"
            value={activeSlug ?? "__inline__"}
            onChange={(event) => {
              const val = event.target.value;
              if (val === "__inline__") return;
              setSelection({ slug: val, version: null, view: "preview", inlineDraft: null });
            }}
          >
            {activeInlineDraft ? (
              <option value="__inline__">{`[临时] ${activeInlineDraft.title}`}</option>
            ) : null}
            {sessionItems.map((item) => (
              <option key={item.slug} value={item.slug}>
                {`[${ARTIFACT_KIND_LABELS[item.kind]}] ${item.title} (v${item.current_version})`}
              </option>
            ))}
          </select>
        ) : (
          <span className={s.assetBadge}>
            <Package size={12} aria-hidden="true" />
            {activeInlineDraft ? activeInlineDraft.title : "当前会话产物"}
          </span>
        )}

        <button
          type="button"
          className={s.actionBtn}
          onClick={() => navigate(openLibraryUrl)}
        >
          <ExternalLink size={12} aria-hidden="true" />
          在产物库中查看
        </button>
      </div>

      {capabilities.needsKernelUpgrade && !activeInlineDraft ? (
        <div className={s.emptyState} data-testid="rail-artifacts-upgrade-notice">
          <Package size={24} aria-hidden="true" />
          <div>当前内核版本暂不支持产物资料库，请升级至最新 Hermes CN 内核。</div>
        </div>
      ) : activeInlineDraft ? (
        <ArtifactRenderer
          inlineDraft={activeInlineDraft}
          view={selection?.view ?? "preview"}
          onViewChange={(view) =>
            setSelection((prev) =>
              prev ? { ...prev, view } : { slug: null, view, inlineDraft: activeInlineDraft },
            )
          }
          showBackToSession={false}
        />
      ) : sessionListQuery.isLoading && !activeSlug ? (
        <LoadingState variant="block" label="正在加载会话产物…" />
      ) : !activeSlug ? (
        <div className={s.emptyState}>
          <Package size={24} aria-hidden="true" />
          <div>这个对话里还没有已收纳或已发布的产物。</div>
          <div>点击对话中的 HTML / 幻灯片 / SVG / 代码产物卡片即可在此预览。</div>
        </div>
      ) : detailQuery.isLoading ? (
        <LoadingState variant="block" label="正在加载产物详情…" />
      ) : detailQuery.isError ? (
        <div className={s.emptyState}>
          <div>加载产物失败：{detailQuery.error instanceof Error ? detailQuery.error.message : "未知错误"}</div>
        </div>
      ) : detailQuery.data ? (
        <ArtifactRenderer
          artifact={detailQuery.data}
          version={selection?.slug === detailQuery.data.slug ? selection.version : null}
          onVersionChange={(version) =>
            setSelection((prev) => ({
              slug: detailQuery.data.slug,
              version,
              view: prev?.view ?? "preview",
            }))
          }
          view={selection?.slug === detailQuery.data.slug ? selection.view : "preview"}
          onViewChange={(view) =>
            setSelection((prev) => ({
              slug: detailQuery.data.slug,
              version: prev?.version ?? null,
              view,
            }))
          }
          showBackToSession={false}
        />
      ) : null}
    </div>
  );
}
