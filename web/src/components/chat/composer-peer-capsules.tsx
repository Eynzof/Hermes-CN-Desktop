import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposerSubagentsProps, ComposerTelemetryProps } from "./composer-types";
import { ComposerContextCapsule, isTelemetryVisible } from "./composer-telemetry-ribbon";
import { ComposerSubagentPopover } from "./composer-subagent-popover";
import s from "./composer-peer-capsules.module.css";

export interface ComposerPeerCapsulesProps {
  telemetry?: ComposerTelemetryProps | null;
  subagents?: ComposerSubagentsProps | null;
}

/**
 * Enzo-approved v3 Composer top-right peer floating micro-capsules row:
 * - Left peer (only when `subagents.length > 0`): `[ <ChatSubsessionIcon /> 子会话 · ... ]`
 * - Right peer (when telemetry visible + contextUsage present): `[ ◔ 上下文 31% ]`
 *
 * The two popovers are strictly mutually exclusive: opening one closes the other
 * cleanly without focus-restoration bounce.
 */
export function ComposerPeerCapsules({
  telemetry,
  subagents,
}: ComposerPeerCapsulesProps) {
  const [openPopover, setOpenPopover] = useState<"subagent" | "context" | null>(null);
  const openPopoverRef = useRef<"subagent" | "context" | null>(null);

  const hasSubagents = Boolean(subagents && subagents.subagents.length > 0);
  const showContext = Boolean(telemetry && isTelemetryVisible(telemetry) && telemetry.contextUsage);

  useEffect(() => {
    if ((!hasSubagents || subagents?.activeDetailId) && openPopover === "subagent") {
      openPopoverRef.current = null;
      setOpenPopover(null);
    }
  }, [hasSubagents, openPopover, subagents?.activeDetailId]);

  useEffect(() => {
    if (!showContext && openPopover === "context") {
      openPopoverRef.current = null;
      setOpenPopover(null);
    }
  }, [openPopover, showContext]);

  const handleSubagentOpenChange = useCallback((next: boolean) => {
    setOpenPopover((prev) => {
      const resolved = next ? "subagent" : prev === "subagent" ? null : prev;
      openPopoverRef.current = resolved;
      return resolved;
    });
  }, []);

  const handleContextOpenChange = useCallback((next: boolean) => {
    setOpenPopover((prev) => {
      const resolved = next ? "context" : prev === "context" ? null : prev;
      openPopoverRef.current = resolved;
      return resolved;
    });
  }, []);

  const shouldSuppressCloseAutoFocus = useCallback(
    () => openPopoverRef.current !== null,
    [],
  );

  if (!hasSubagents && !showContext) return null;

  return (
    <div className={s.peerRow} data-testid="composer-peer-capsules">
      {hasSubagents && subagents ? (
        <ComposerSubagentPopover
          sessionId={subagents.sessionId}
          ownerProfile={subagents.ownerProfile}
          subagents={subagents.subagents}
          open={openPopover === "subagent"}
          onOpenChange={handleSubagentOpenChange}
          shouldSuppressCloseAutoFocus={shouldSuppressCloseAutoFocus}
          onOpenSubagentDetail={subagents.onOpenSubagentDetail}
          onSubagentContinued={subagents.onSubagentContinued}
        />
      ) : null}
      {showContext && telemetry ? (
        <ComposerContextCapsule
          telemetry={telemetry}
          open={openPopover === "context"}
          onOpenChange={handleContextOpenChange}
          shouldSuppressCloseAutoFocus={shouldSuppressCloseAutoFocus}
        />
      ) : null}
    </div>
  );
}
