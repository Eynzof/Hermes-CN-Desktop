import { Component, Suspense, type ErrorInfo, type ReactNode } from "react";
import { matchPath, useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { NavDocsIcon } from "@hermes/icons";
import { ErrorBoundary } from "@/components/error-boundary";
import { debugBus } from "@/lib/debug-bus";
import {
  isReservedCommunityPath,
  matchesExtensionPath,
  useWorkbenchExtensions,
  workbenchExtensionItemKey,
  type WorkbenchExtension,
  type WorkbenchRailSlotOverride,
  type WorkbenchSidebarPaneExtension,
  type WorkbenchStartupGate,
} from "@/lib/workbench-extensions";
import s from "./workbench-rail-nav.module.css";

const DEFAULT_KNOWLEDGE_LABEL = "知识库";

interface ExtensionSlotBoundaryProps {
  children: ReactNode;
  fallback: ReactNode;
  resetKey?: string;
  slotLabel: string;
}

interface ExtensionSlotBoundaryState {
  failed: boolean;
  prevResetKey?: string;
}

class ExtensionSlotBoundary extends Component<
  ExtensionSlotBoundaryProps,
  ExtensionSlotBoundaryState
> {
  state: ExtensionSlotBoundaryState = {
    failed: false,
    prevResetKey: this.props.resetKey,
  };

  static getDerivedStateFromProps(
    props: ExtensionSlotBoundaryProps,
    state: ExtensionSlotBoundaryState,
  ): Partial<ExtensionSlotBoundaryState> | null {
    if (props.resetKey !== state.prevResetKey) {
      return { failed: false, prevResetKey: props.resetKey };
    }
    return null;
  }

  static getDerivedStateFromError(): Partial<ExtensionSlotBoundaryState> {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    debugBus.push({
      type: "exception",
      level: "error",
      summary: `[WorkbenchExtension:${this.props.slotLabel}] ${error.message}`,
      payload: { stack: error.stack, componentStack: info.componentStack },
    });
  }

  render() {
    if (this.state.failed) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function logExtensionCallbackError(slotLabel: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  debugBus.push({
    type: "exception",
    level: "error",
    summary: `[WorkbenchExtension:${slotLabel}] ${err.message}`,
    payload: { stack: err.stack },
  });
}

function safeIsHiddenOrFailed(slotLabel: string, fn: (() => boolean) | undefined): boolean {
  if (!fn) return false;
  try {
    return Boolean(fn());
  } catch (error) {
    logExtensionCallbackError(slotLabel, error);
    return true;
  }
}

function StartupGateResetErrorBoundary({ children }: { children: ReactNode }) {
  const location = useLocation();
  return <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>;
}

function SlotRenderer({ render }: { render: () => ReactNode }) {
  return <>{render()}</>;
}

function StartupGateRunner({
  gate,
  children,
}: {
  gate: WorkbenchStartupGate;
  children: ReactNode;
}) {
  return <>{gate.render(children)}</>;
}

function ExtensionStartupLoadingFallback() {
  return <div className="route-loading" data-route-loading="true" />;
}

export function resolveKnowledgeRailSlot(
  extensions: readonly WorkbenchExtension[],
): WorkbenchRailSlotOverride | null {
  for (let i = extensions.length - 1; i >= 0; i -= 1) {
    const slot = extensions[i].railSlots?.knowledge;
    if (slot) return slot;
  }
  return null;
}

export function matchesRegisteredExtensionRoute(
  pathname: string,
  extensions: readonly WorkbenchExtension[],
): boolean {
  for (const ext of extensions) {
    if (!ext.routes) continue;
    for (const route of ext.routes) {
      if (matchPath({ path: route.path, end: true }, pathname) !== null) {
        return true;
      }
    }
  }
  return false;
}

export function useHasActiveKnowledgeRailSlot(): boolean {
  const extensions = useWorkbenchExtensions();
  const location = useLocation();
  const slot = resolveKnowledgeRailSlot(extensions);
  if (!slot) return false;
  if (safeIsHiddenOrFailed("knowledge-rail.hidden", slot.hidden)) return false;
  return matchesExtensionPath(location.pathname, slot.path, slot.matchPaths);
}

/**
 * Returns true when the current location belongs to either the active
 * knowledge rail slot or any registered extension route, suppressing fallback
 * highlighting on the default "对话" rail item.
 */
export function useIsWorkbenchExtensionActive(): boolean {
  const extensions = useWorkbenchExtensions();
  const location = useLocation();
  if (extensions.length === 0) return false;
  const slot = resolveKnowledgeRailSlot(extensions);
  if (
    slot &&
    !safeIsHiddenOrFailed("knowledge-rail.hidden", slot.hidden) &&
    matchesExtensionPath(location.pathname, slot.path, slot.matchPaths)
  ) {
    return true;
  }
  return matchesRegisteredExtensionRoute(location.pathname, extensions);
}

interface KnowledgeRailSlotBodyProps {
  slot: WorkbenchRailSlotOverride;
}

function KnowledgeRailSlotBody({ slot }: KnowledgeRailSlotBodyProps) {
  const location = useLocation();
  const navigate = useNavigate();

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
      try {
        slot.onSelect(navigate);
      } catch (error) {
        logExtensionCallbackError("knowledge-rail.onSelect", error);
      }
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

export interface WorkbenchKnowledgeRailSlotProps {
  fallback: ReactNode;
}

export function WorkbenchKnowledgeRailSlot({ fallback }: WorkbenchKnowledgeRailSlotProps) {
  const extensions = useWorkbenchExtensions();
  const location = useLocation();
  const slot = resolveKnowledgeRailSlot(extensions);

  if (!slot) {
    return <>{fallback}</>;
  }

  return (
    <ExtensionSlotBoundary
      slotLabel="knowledge-rail"
      fallback={<>{fallback}</>}
      resetKey={`${slot.path}:${location.pathname}`}
    >
      <KnowledgeRailSlotBody slot={slot} />
    </ExtensionSlotBoundary>
  );
}

export function resolveMatchingSidebarPane(
  extensions: readonly WorkbenchExtension[],
  pathname: string,
): { readonly key: string; readonly pane: WorkbenchSidebarPaneExtension } | null {
  if (isReservedCommunityPath(pathname)) {
    return null;
  }
  for (let i = extensions.length - 1; i >= 0; i -= 1) {
    const ext = extensions[i];
    if (!ext.sidebarPanes) continue;
    for (const pane of ext.sidebarPanes) {
      let matched = false;
      try {
        matched = Boolean(pane.matchPath(pathname));
      } catch (error) {
        logExtensionCallbackError(`sidebarPane:${ext.id}:${pane.id}`, error);
      }
      if (matched) {
        return { key: workbenchExtensionItemKey(ext.id, pane.id), pane };
      }
    }
  }
  return null;
}

/**
 * Returns true ONLY when an extension registers a route that directly claims
 * `/knowledge` itself (not a sub-route like `/knowledge/team`).
 */
export function hasExtensionKnowledgeRoute(
  extensions: readonly WorkbenchExtension[],
): boolean {
  return extensions.some((ext) =>
    (ext.routes ?? []).some(
      (r) => matchPath({ path: r.path, end: true }, "/knowledge") !== null,
    ),
  );
}

export function hasExtensionKnowledgeOverride(
  extensions: readonly WorkbenchExtension[],
): boolean {
  return (
    resolveKnowledgeRailSlot(extensions) !== null ||
    hasExtensionKnowledgeRoute(extensions)
  );
}

export function isStandaloneKnowledgeRailOnly(
  pathname: string,
  activeTab: string | null,
  extensions: readonly WorkbenchExtension[],
): boolean {
  const isKnowledgePath = pathname === "/knowledge" || pathname.startsWith("/knowledge/");
  if (!isKnowledgePath || activeTab !== null) return false;
  if (hasExtensionKnowledgeRoute(extensions)) return false;
  return resolveMatchingSidebarPane(extensions, pathname) === null;
}

/**
 * Returns true when a route uses the full-width `rail-only` shell layout
 * (Rail 1 locked at 72px, Rail 2 docked pane hidden):
 * - standalone `/knowledge` (when no extension claims its route or sidebar pane)
 * - `/kanban` and `/kanban/*` (under the workbench tab or null, with no extension sidebar pane;
 *   `"kanban"` is also reserved in `RESERVED_COMMUNITY_ROUTE_PREFIXES` so built-in Kanban cannot
 *   be hijacked by extension sidebar panes)
 */
export function isWorkbenchRailOnlyRoute(
  pathname: string,
  activeTab: string | null,
  extensions: readonly WorkbenchExtension[],
): boolean {
  if (isStandaloneKnowledgeRailOnly(pathname, activeTab, extensions)) {
    return true;
  }
  const isKanbanPath = pathname === "/kanban" || pathname.startsWith("/kanban/");
  if (!isKanbanPath) return false;
  if (activeTab !== null && activeTab !== "workbench") return false;
  return resolveMatchingSidebarPane(extensions, pathname) === null;
}

export function WorkbenchExtensionSidebarPane({
  paneKey,
  pane,
  pathname,
  fallback,
}: {
  paneKey: string;
  pane: WorkbenchSidebarPaneExtension;
  pathname: string;
  fallback: ReactNode;
}) {
  return (
    <ExtensionSlotBoundary
      key={paneKey}
      slotLabel={`sidebarPane:${pane.id}`}
      fallback={fallback}
      resetKey={`${paneKey}:${pathname}`}
    >
      <SlotRenderer render={pane.render} />
    </ExtensionSlotBoundary>
  );
}

export function useHasWorkbenchAccountSlots(): boolean {
  const extensions = useWorkbenchExtensions();
  return extensions.some((ext) => (ext.accountSlots?.length ?? 0) > 0);
}

export function WorkbenchAccountSlots() {
  const extensions = useWorkbenchExtensions();
  const items = extensions.flatMap((ext) =>
    (ext.accountSlots ?? []).map((slot) => {
      const key = workbenchExtensionItemKey(ext.id, slot.id);
      return (
        <ExtensionSlotBoundary
          key={key}
          slotLabel={`accountSlot:${ext.id}:${slot.id}`}
          fallback={null}
        >
          <SlotRenderer render={slot.render} />
        </ExtensionSlotBoundary>
      );
    }),
  );
  if (items.length === 0) return null;
  return <>{items}</>;
}

export function WorkbenchBannerSlots() {
  const extensions = useWorkbenchExtensions();
  const items = extensions.flatMap((ext) =>
    (ext.bannerSlots ?? []).map((slot) => {
      const key = workbenchExtensionItemKey(ext.id, slot.id);
      return (
        <ExtensionSlotBoundary
          key={key}
          slotLabel={`bannerSlot:${ext.id}:${slot.id}`}
          fallback={null}
        >
          <SlotRenderer render={slot.render} />
        </ExtensionSlotBoundary>
      );
    }),
  );
  if (items.length === 0) return null;
  return <>{items}</>;
}

export function WorkbenchStartupGates({ children }: { children: ReactNode }) {
  const extensions = useWorkbenchExtensions();
  const inRouter = useInRouterContext();
  const gates = extensions.flatMap((ext) =>
    (ext.startupGates ?? []).map((gate) => ({ extId: ext.id, gate })),
  );
  if (gates.length === 0) {
    return <>{children}</>;
  }
  const wrapped = (
    <Suspense fallback={<ExtensionStartupLoadingFallback />}>
      {gates.reduceRight<ReactNode>(
        (acc, { extId, gate }) => (
          <StartupGateRunner key={workbenchExtensionItemKey(extId, gate.id)} gate={gate}>
            {acc}
          </StartupGateRunner>
        ),
        children,
      )}
    </Suspense>
  );
  return inRouter ? (
    <StartupGateResetErrorBoundary>{wrapped}</StartupGateResetErrorBoundary>
  ) : (
    <ErrorBoundary>{wrapped}</ErrorBoundary>
  );
}
