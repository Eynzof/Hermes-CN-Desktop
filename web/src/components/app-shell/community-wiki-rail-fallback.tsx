import { useLocation, useNavigate } from "react-router-dom";
import { NavDocsIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { useWikiMemoryAvailability } from "@/hooks/use-wiki-memory";
import s from "./workbench-rail-nav.module.css";

/**
 * Default top-level rail entry (`记忆星图`) shown ONLY when no `WorkbenchExtension`
 * overrides `railSlots.knowledge` AND the local graph-memory capability is enabled
 * in the current profile.
 */
export function CommunityWikiRailFallback() {
  const wikiMemory = useWikiMemoryAvailability({ checkInstalled: false });
  const location = useLocation();
  const navigate = useNavigate();

  if (!wikiMemory.enabled) return null;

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
        title="记忆星图"
        onClick={() => navigate("/knowledge")}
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
