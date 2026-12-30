import { useMemo, useState } from "react";
import DOMPurify from "dompurify";
import {
  CtrlMinusIcon,
  CtrlPlusIcon,
  DocDownloadIcon,
  DocImageIcon,
  ImResetIcon,
} from "@hermes/icons";
import {
  saveArtifactExportFile,
  saveArtifactTextExport,
} from "@/hooks/use-artifacts";
import { classifyOperationError } from "@/lib/error-normalizer";
import { sanitizeExportFilename } from "./artifact-meta";
import s from "./artifacts.module.css";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

export function sanitizeSvgMarkup(rawSvg: string): string {
  return DOMPurify.sanitize(rawSvg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["script", "foreignObject", "iframe", "object", "embed"],
    FORBID_ATTR: ["onload", "onerror", "onclick", "onmouseover", "onfocus", "xlink:href"],
  });
}

async function svgMarkupToPngBase64(cleanSvg: string): Promise<string> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(cleanSvg, "image/svg+xml");
  const svgEl = doc.querySelector("svg");
  let width = 800;
  let height = 600;
  if (svgEl) {
    const attrW = Number.parseFloat(svgEl.getAttribute("width") ?? "");
    const attrH = Number.parseFloat(svgEl.getAttribute("height") ?? "");
    const vb = (svgEl.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
    if (Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0) {
      width = attrW;
      height = attrH;
    } else if (vb.length === 4 && Number.isFinite(vb[2]) && vb[2] > 0 && Number.isFinite(vb[3]) && vb[3] > 0) {
      width = vb[2];
      height = vb[3];
    }
    if (!svgEl.getAttribute("xmlns")) {
      svgEl.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    }
  }

  const serialized = svgEl ? new XMLSerializer().serializeToString(svgEl) : cleanSvg;
  const blob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("无法将 SVG 渲染为位图"));
      image.src = url;
    });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器不支持 2D Canvas 转换");
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/png");
    const comma = dataUrl.indexOf(",");
    if (comma < 0) throw new Error("PNG 编码失败");
    return dataUrl.slice(comma + 1);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface SvgRendererProps {
  title: string;
  svgContent: string;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function SvgRenderer({ title, svgContent, onNotice }: SvgRendererProps) {
  const [zoomIdx, setZoomIdx] = useState(2); // 100%
  const [converting, setConverting] = useState(false);

  const sanitized = useMemo(() => sanitizeSvgMarkup(svgContent), [svgContent]);
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;

  const handleExportSvg = async () => {
    try {
      const filename = sanitizeExportFilename(title, "svg");
      const saved = await saveArtifactTextExport(filename, sanitized, "image/svg+xml;charset=utf-8");
      if (saved) onNotice?.("ok", `已导出 SVG：${saved}`);
    } catch (error) {
      onNotice?.(
        "error",
        classifyOperationError(error, { domain: "operation", action: "导出 SVG" }).title,
      );
    }
  };

  const handleExportPng = async () => {
    setConverting(true);
    try {
      const pngBase64 = await svgMarkupToPngBase64(sanitized);
      const filename = sanitizeExportFilename(title, "png");
      const saved = await saveArtifactExportFile(filename, pngBase64, "image/png");
      if (saved) onNotice?.("ok", `已导出 PNG：${saved}`);
    } catch (error) {
      onNotice?.(
        "error",
        classifyOperationError(error, { domain: "operation", action: "导出 PNG" }).title,
      );
    } finally {
      setConverting(false);
    }
  };

  return (
    <>
      <div className={s.subToolbar}>
        <div className={s.actionGroup}>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx((i) => Math.max(0, i - 1))}
            disabled={zoomIdx <= 0}
            aria-label="缩小 SVG"
          >
            <CtrlMinusIcon size={12} aria-hidden="true" />
          </button>
          <span className={s.zoomLabel}>{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
            disabled={zoomIdx >= ZOOM_STEPS.length - 1}
            aria-label="放大 SVG"
          >
            <CtrlPlusIcon size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => setZoomIdx(2)}
            aria-label="重置缩放"
          >
            <ImResetIcon size={12} aria-hidden="true" />
            重置
          </button>
        </div>

        <div className={s.actionGroup}>
          <button type="button" className={s.actionBtn} onClick={() => void handleExportSvg()}>
            <DocDownloadIcon size={12} aria-hidden="true" />
            导出 .svg
          </button>
          <button
            type="button"
            className={s.actionBtn}
            disabled={converting}
            onClick={() => void handleExportPng()}
          >
            <DocImageIcon size={12} aria-hidden="true" />
            {converting ? "转换中…" : "导出 .png"}
          </button>
        </div>
      </div>

      <div className={s.canvasStage}>
        <div
          className={s.svgSurface}
          data-testid="artifact-svg-canvas"
          style={{ transform: `scale(${zoom})` }}
          dangerouslySetInnerHTML={{ __html: sanitized }}
        />
      </div>
    </>
  );
}
