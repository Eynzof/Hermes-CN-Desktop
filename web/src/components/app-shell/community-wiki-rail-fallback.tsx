import type { MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { NavDocsIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import s from "./workbench-rail-nav.module.css";

export interface CommunityWikiRailFallbackProps {
  onContextMenu?: (event: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Permanent Level-1 rail entry (`记忆星图`) rendered between `产物库` and `看板`
 * whenever no `WorkbenchExtension` overrides `railSlots.knowledge`.
 */
export function CommunityWikiRailFallback({ onContextMenu }: CommunityWikiRailFallbackProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const active =
    location.pathname === "/knowledge" ||
    location.pathname.startsWith("/knowledge/");

  return (
    <div className={s.railSlot} data-rail-community-slot="knowledge">
      <Button
        variant="plain"
        className={s.railBtn}
        active={active}
        data-rail-item="knowledge"
        aria-label="记忆星图"
        aria-current={active ? "page" : undefined}
        title="记忆星图（Wander Memory）"
        onClick={() => navigate("/knowledge")}
        onContextMenu={onContextMenu}
        data-no-drag
      >
        <span className={s.railBtnIcon} aria-hidden="true">
          <NavDocsIcon size={20} aria-hidden="true" />
        </span>
        <span className={s.railBtnLabel} aria-hidden="true">
          记忆星图
        </span>
      </Button>
    </div>
  );
}
