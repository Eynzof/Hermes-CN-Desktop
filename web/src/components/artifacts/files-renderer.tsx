import { useContext, useMemo, useState } from "react";
import {
  AiSkillsIcon,
  DocBundleIcon,
  DocDownloadIcon,
  DocFolderOpenIcon,
  DocImageIcon,
  DocMarkdownIcon,
  DocSlidesIcon,
  NavArtifactsIcon,
  UiEyeIcon,
} from "@hermes/icons";
import type { ArtifactFileEntry } from "@hermes/protocol";
import {
  ArtifactOwnerProfileContext,
  encodeUtf8ToBase64,
  getArtifactContent,
  hasRevealInFileManagerBridge,
  revealArtifactInFileManager,
  saveArtifactExportFile,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { classifyOperationError, formatOperationError } from "@/lib/error-normalizer";
import { formatBytes } from "@/lib/preview-rail";
import s from "./artifacts.module.css";

interface ParsedAssetManifest {
  category: string;
  description: string | null;
  usage: string | null;
  notes: string | null;
  items: Array<{ path?: string; label?: string; spec?: string; role?: string }>;
}

const ASSET_CATEGORY_META: Record<
  string,
  { label: string; icon: typeof NavArtifactsIcon }
> = {
  brand: { label: "品牌资产", icon: AiSkillsIcon },
  image: { label: "图片素材", icon: DocImageIcon },
  deck: { label: "演示套件", icon: DocSlidesIcon },
  document: { label: "文档资料", icon: DocMarkdownIcon },
};

export function parseAssetManifest(rawJson: string | null | undefined, fallbackIcon?: string | null): ParsedAssetManifest {
  const fallbackCategory = (fallbackIcon ?? "").trim().toLowerCase();
  if (!rawJson) {
    return {
      category: fallbackCategory in ASSET_CATEGORY_META ? fallbackCategory : "files",
      description: null,
      usage: null,
      notes: null,
      items: [],
    };
  }
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const rawCat = String(parsed.category ?? parsed.kind ?? parsed.type ?? fallbackCategory ?? "").trim().toLowerCase();
    const usage =
      typeof parsed.usage === "string"
        ? parsed.usage
        : typeof parsed.guidelines === "string"
          ? parsed.guidelines
          : Array.isArray(parsed.guidelines)
            ? parsed.guidelines.map(String).join("\n")
            : null;
    const description =
      typeof parsed.description === "string"
        ? parsed.description
        : typeof parsed.summary === "string"
          ? parsed.summary
          : null;
    const notes = typeof parsed.notes === "string" ? parsed.notes : null;
    const rawItems = Array.isArray(parsed.files)
      ? parsed.files
      : Array.isArray(parsed.assets)
        ? parsed.assets
        : [];
    const items = rawItems
      .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
      .map((entry) => ({
        path: typeof entry.path === "string" ? entry.path : undefined,
        label: typeof entry.label === "string" ? entry.label : typeof entry.name === "string" ? entry.name : undefined,
        spec: typeof entry.spec === "string" ? entry.spec : typeof entry.variant === "string" ? entry.variant : undefined,
        role: typeof entry.role === "string" ? entry.role : undefined,
      }));
    return {
      category: rawCat in ASSET_CATEGORY_META ? rawCat : "files",
      description,
      usage,
      notes,
      items,
    };
  } catch {
    return {
      category: fallbackCategory in ASSET_CATEGORY_META ? fallbackCategory : "files",
      description: null,
      usage: null,
      notes: null,
      items: [],
    };
  }
}

export interface FilesRendererProps {
  slug: string;
  version: number;
  /** Immutable owner profile for downloading files from the right profile. */
  profile?: string | null;
  icon?: string | null;
  filePath?: string | null;
  assetJsonContent?: string | null;
  files: readonly ArtifactFileEntry[];
  onInspectFile?: (relPath: string) => void;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function FilesRenderer({
  slug,
  version,
  profile,
  icon,
  filePath,
  assetJsonContent,
  files,
  onInspectFile,
  onNotice,
}: FilesRendererProps) {
  const activeProfile = useActiveProfileName();
  const ctxProfile = useContext(ArtifactOwnerProfileContext);
  const ownerProfile = profile?.trim() || ctxProfile?.trim() || activeProfile;
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const manifest = useMemo(
    () => parseAssetManifest(assetJsonContent, icon),
    [assetJsonContent, icon],
  );
  const catMeta = ASSET_CATEGORY_META[manifest.category] ?? {
    label: "多规格资产包",
    icon: DocBundleIcon,
  };
  const CatIcon = catMeta.icon;
  const specByPath = useMemo(() => {
    const map = new Map<string, { label?: string; spec?: string; role?: string }>();
    for (const item of manifest.items) {
      if (item.path) map.set(item.path, item);
    }
    return map;
  }, [manifest.items]);

  const canReveal = Boolean(filePath && hasRevealInFileManagerBridge());

  const handleDownload = async (file: ArtifactFileEntry) => {
    setDownloadingPath(file.path);
    try {
      const res = await getArtifactContent(slug, version, file.path, ownerProfile);
      const base64 = res.encoding === "base64" ? res.content : encodeUtf8ToBase64(res.content);
      const name = file.path.split("/").pop() || "artifact";
      const saved = await saveArtifactExportFile(name, base64, res.mime_type);
      if (saved) onNotice?.("ok", `已保存：${saved}`);
    } catch (error) {
      onNotice?.("error", classifyOperationError(error, { domain: "operation", action: `下载 ${file.path}` }).title);
    } finally {
      setDownloadingPath(null);
    }
  };

  const handleReveal = async () => {
    if (!filePath) return;
    try {
      await revealArtifactInFileManager(filePath);
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "在文件管理器中显示"));
    }
  };

  return (
    <div className={s.filesScroll} data-testid="artifact-files-renderer">
      <section className={s.assetBanner}>
        <div className={s.assetBannerHead}>
          <CatIcon size={16} aria-hidden="true" />
          <span>{catMeta.label}</span>
          <span className={s.assetBadge}>{files.length} 个文件</span>
          {canReveal ? (
            <button
              type="button"
              className={s.actionBtn}
              onClick={() => void handleReveal()}
            >
              <DocFolderOpenIcon size={12} aria-hidden="true" />
              打开所在文件夹
            </button>
          ) : null}
        </div>
        {manifest.description ? <div className={s.assetGuide}>{manifest.description}</div> : null}
        {manifest.usage ? (
          <div className={s.assetGuide}>
            <strong>使用规范：</strong>
            {"\n"}
            {manifest.usage}
          </div>
        ) : null}
        {manifest.notes ? <div className={s.assetGuide}>{manifest.notes}</div> : null}
      </section>

      {files.length === 0 ? (
        <div className={s.emptyState}>该资产包当前版本未包含文件清单。</div>
      ) : (
        <table className={s.fileTable}>
          <thead>
            <tr>
              <th>文件</th>
              <th>类型 / 规格</th>
              <th>大小</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {files.map((file) => {
              const meta = specByPath.get(file.path);
              return (
                <tr key={file.path}>
                  <td className={s.monoCell}>
                    <div>{file.path}</div>
                    {meta?.label ? <div>{meta.label}</div> : null}
                  </td>
                  <td className={s.monoCell}>
                    {file.mime_type}
                    {meta?.spec ? ` · ${meta.spec}` : ""}
                  </td>
                  <td className={s.monoCell}>{formatBytes(file.size_bytes)}</td>
                  <td>
                    <div className={s.actionGroup}>
                      {onInspectFile ? (
                        <button
                          type="button"
                          className={s.actionBtn}
                          onClick={() => onInspectFile(file.path)}
                        >
                          <UiEyeIcon size={12} aria-hidden="true" />
                          查看
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={s.actionBtn}
                        disabled={downloadingPath === file.path}
                        onClick={() => void handleDownload(file)}
                      >
                        <DocDownloadIcon size={12} aria-hidden="true" />
                        {downloadingPath === file.path ? "下载中…" : "下载"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
