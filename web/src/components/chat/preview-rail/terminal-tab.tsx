import { GlobalTerminalDock } from "@/components/console/global-terminal-dock";

export interface TerminalTabProps {
  workspaceRoot?: string;
  profile?: string;
}

/**
 * Right Preview Rail「终端」tab: reuses the exact same unified V2.1 terminal
 * workspace & shared persistent PTY pool as `/console` (zero bottom dock,
 * zero split, zero port scanner).
 */
export function TerminalTab({ workspaceRoot, profile }: TerminalTabProps) {
  return (
    <GlobalTerminalDock
      variant="rail"
      fallbackHomePath={workspaceRoot || null}
      profile={profile}
    />
  );
}
