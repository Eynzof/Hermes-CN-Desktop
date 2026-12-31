import { isPrimaryPlatformMod } from "@/lib/shortcut-keys";
import type { PreviewContentCategory, PreviewItem } from "./model";

export type PreviewPresentation = "modal" | "rail";

/**
 * Default presentation strategy selected for Hermes CN Desktop:
 * - `"host-aware"` (C2): documents/code auto-expand the side rail on wide session pages;
 *   media/mermaid/composer/tool-output and busy rails open in the global modal.
 * - `"layout-follow"` (C3): documents only use the side rail when it is already open.
 */
export type PreviewPolicyMode = "host-aware" | "layout-follow";

export type PreviewRailOccupancy =
  | "none"
  | "preview"
  | "dirty-editor"
  | "terminal"
  | "changes"
  | "trace"
  | "subsession";

export interface PreviewPresentationContext {
  viewportWidth: number;
  isSessionRoute: boolean;
  railOpen?: boolean;
  railOccupiedBy?: PreviewRailOccupancy;
  hasDirtyEditor?: boolean;
  /** Primary platform modifier click reverses modal <-> rail when a side rail exists. */
  invertModifier?: boolean;
  policyMode?: PreviewPolicyMode;
}

export const NARROW_PREVIEW_VIEWPORT_PX = 721;

const MODAL_DEFAULT_CATEGORIES = new Set<PreviewContentCategory>([
  "image",
  "video",
  "audio",
  "mermaid",
]);

const BUSY_RAIL_OCCUPANCIES = new Set<PreviewRailOccupancy>([
  "dirty-editor",
  "terminal",
  "changes",
  "trace",
  "subsession",
]);

export function isPreviewInvertClick(event: { metaKey?: boolean; ctrlKey?: boolean }): boolean {
  return isPrimaryPlatformMod(event);
}

/**
 * Pure presentation routing function (C2 host-aware default).
 *
 * Rules:
 * 1. Narrow viewports (< 721px) and non-session routes have no side rail, so they always resolve to `"modal"`.
 * 2. Media (image/video/audio), Mermaid zoom, composer drafts, and tool output default to `"modal"`.
 * 3. When the side rail is occupied by unsaved edits, terminal, git changes, trace, or subsession drilldown,
 *    default to `"modal"` so ongoing work is never interrupted.
 * 4. Otherwise documents/code default to `"rail"` under C2 (`host-aware`) or follow `railOpen` under C3.
 * 5. Holding the primary platform modifier flips `"modal" <-> "rail"` whenever a side rail is available.
 */
export function resolveDefaultPresentation(
  item: Pick<PreviewItem, "category" | "source">,
  ctx: PreviewPresentationContext,
): PreviewPresentation {
  const railCapable = ctx.isSessionRoute && ctx.viewportWidth >= NARROW_PREVIEW_VIEWPORT_PX;
  if (!railCapable) return "modal";

  const isModalOnlyKind =
    MODAL_DEFAULT_CATEGORIES.has(item.category) ||
    item.source.kind === "composer" ||
    item.source.kind === "tool-output";

  const isRailBusy =
    Boolean(ctx.hasDirtyEditor) ||
    (ctx.railOccupiedBy !== undefined && BUSY_RAIL_OCCUPANCIES.has(ctx.railOccupiedBy));

  const mode = ctx.policyMode ?? "host-aware";
  const base: PreviewPresentation =
    isModalOnlyKind || isRailBusy
      ? "modal"
      : mode === "layout-follow"
        ? ctx.railOpen
          ? "rail"
          : "modal"
        : "rail";

  if (ctx.invertModifier) {
    return base === "modal" ? "rail" : "modal";
  }
  return base;
}
