import { Fragment, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { NavDocsIcon } from "@hermes/icons";
import {
  matchesExtensionPath,
  useWorkbenchExtensions,
  type WorkbenchExtension,
  type WorkbenchRailSlotOverride,
} from "@/lib/workbench-extensions";
import s from "./workbench-rail-nav.module.css";

const DEFAULT_KNOWLEDGE_LABEL = "知识库";

export function resolveKnowledgeRailSlot(
  extensions: readonly WorkbenchExtension[],
): WorkbenchRailSlotOverride | null {
  for (let i = extensions.length - 1; i >= 0; i -= 1) {
    const slot = extensions[i].railSlots?.knowledge;
    if (slot) return slot;
  }
  return null;
}

export function useHasActiveKnowledgeRailSlot(): boolean {
  const extensions = useWorkbenchExtensions();
  const location = useLocation();
  const slot = resolveKnowledgeRailSlot(extensions);
  if (!slot || slot.hidden?.()) return false;
  return matchesExtensionPath(location.pathname, slot.path, slot.matchPaths);
}

export interface WorkbenchKnowledgeRailSlotProps {
  fallback: ReactNode;
}

export function WorkbenchKnowledgeRailSlot({ fallback }: WorkbenchKnowledgeRailSlotProps) {
  const extensions = useWorkbenchExtensions();
  const location = useLocation();
  const navigate = useNavigate();
  const slot = resolveKnowledgeRailSlot(extensions);

  if (!slot) {
    return <>{fallback}</>;
  }
  if (slot.hidden?.()) {
    return null;
  }

  const label = slot.label ?? DEFAULT_KNOWLEDGE_LABEL;
  const active = matchesExtensionPath(location.pathname, slot.path, slot.matchPaths);
  const disabled = Boolean(slot.disabled?.());
  const rawBadge = slot.badgeCount?.() ?? 0;
  const badgeCount = Number.isFinite(rawBadge) && rawBadge > 0 ? Math.floor(rawBadge) : 0;

  const handleClick = () => {
    if (disabled) return;
    if (slot.onSelect) {
      slot.onSelect(navigate);
      return;
    }
    navigate(slot.path);
  };

  return (
    <div className={s.railSlot} data-rail-extension-slot="knowledge">
      <button
        type="button"
        className={s.railBtn}
        data-rail-extension="knowledge"
        data-active={active ? "true" : undefined}
        aria-label={slot.ariaLabel ?? label}
        aria-current={active ? "page" : undefined}
        title={slot.title ?? label}
        disabled={disabled}
        onClick={handleClick}
        data-no-drag
      >
        <span className={s.railBtnIcon} aria-hidden="true">
          <NavDocsIcon size={20} aria-hidden="true" />
        </span>
        <span className={s.railBtnLabel} aria-hidden="true">
          {label}
        </span>
        {badgeCount > 0 ? (
          <span
            className={s.railBadge}
            data-testid="rail-knowledge-extension-badge"
            aria-label={`${badgeCount} 项`}
          >
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        ) : null}
      </button>
    </div>
  );
}

export function WorkbenchAccountSlots() {
  const extensions = useWorkbenchExtensions();
  const items = extensions.flatMap((ext) =>
    (ext.accountSlots ?? []).map((slot) => (
      <Fragment key={`${ext.id}:${slot.id}`}>{slot.render()}</Fragment>
    )),
  );
  if (items.length === 0) return null;
  return <>{items}</>;
}

export function WorkbenchBannerSlots() {
  const extensions = useWorkbenchExtensions();
  const items = extensions.flatMap((ext) =>
    (ext.bannerSlots ?? []).map((slot) => (
      <Fragment key={`${ext.id}:${slot.id}`}>{slot.render()}</Fragment>
    )),
  );
  if (items.length === 0) return null;
  return <>{items}</>;
}

export function WorkbenchStartupGates({ children }: { children: ReactNode }) {
  const extensions = useWorkbenchExtensions();
  const gates = extensions.flatMap((ext) =>
    (ext.startupGates ?? []).map((gate) => ({ extId: ext.id, gate })),
  );
  if (gates.length === 0) {
    return <>{children}</>;
  }
  return (
    <>
      {gates.reduceRight<ReactNode>(
        (acc, { extId, gate }) => (
          <Fragment key={`${extId}:${gate.id}`}>{gate.render(acc)}</Fragment>
        ),
        children,
      )}
    </>
  );
}
