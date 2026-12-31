import { lazy, Suspense } from "react";
import s from "./terminal-workspace.module.css";

// Strictly lazy-loaded so `@xterm/*` (vendor-terminal chunk) NEVER enters the startup bundle.
const LazyTerminalWorkspace = lazy(() => import("./terminal-workspace"));

export interface GlobalTerminalDockProps {
  variant?: "console" | "rail";
  fallbackHomePath?: string | null;
  profile?: string;
}

/**
 * Lazy boundary mounting the unified V2.1 terminal workspace inside `/console`
 * or Right Preview Rail `<TerminalTab />` without leaking `@xterm/*` into cold start.
 */
export function GlobalTerminalDock({
  variant = "console",
  fallbackHomePath = null,
  profile,
}: GlobalTerminalDockProps) {
  return (
    <Suspense
      fallback={
        <div className={s.loadingPane} data-testid="terminal-loading-fallback">
          正在加载终端引擎…
        </div>
      }
    >
      <LazyTerminalWorkspace
        variant={variant}
        fallbackHomePath={fallbackHomePath}
        profile={profile}
      />
    </Suspense>
  );
}
