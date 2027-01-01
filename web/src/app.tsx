import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { DEFAULT_THEME_CONFIG, hydrateThemeAtom, usePlatform, type ThemeConfig } from "@hermes/shared-ui";
import { lazy, Suspense, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { registerInterfaceScaleShortcut } from "@/lib/interface-scale";
import { routeLoaders } from "@/lib/route-preload";
import { useBootstrapActiveProfile } from "@/hooks/use-profiles";
import { useManagedCoreLanguageReconcile } from "@/components/core-language-reconciler";
import { readUiValue, removeUiValue } from "@/lib/ui-store";
import { UPDATE_ROUTE_KEY } from "@/lib/software-update";
import { afterFirstPaint } from "@/lib/first-paint";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { isDemoEmbedMode, isDemoMode, isWebDemoBuild } from "@/demo/flag";
import { startRemoteConfigPoller } from "@/lib/remote-config";
import {
  PING_INTERVAL_MS,
  sendFeatureUsageTelemetryIfDue,
  sendPerfTelemetryIfDue,
  sendStabilityTelemetryIfDue,
  sendTelemetryPingIfDue,
  sendTokenUsageTelemetryIfDue,
} from "@/lib/telemetry";
import { captureColdStartBucketOnce } from "@/lib/telemetry-payloads";
import { clearTelemetryRouteContext, setTelemetryRouteContext } from "@/lib/telemetry-gate";
import { PerfNavigation } from "@/lib/telemetry-perf-routes";
import { installPerfProbes, schedulePerfCheck } from "@/lib/telemetry-perf-probes";
import { useRouteVisitTelemetry } from "@/lib/telemetry-hooks";
import { ErrorBoundary } from "@/components/error-boundary";
import { GatewayRuntime } from "@/components/gateway-runtime";
import { ProfileSwitchOverlay } from "@/components/profile-switch-overlay";
import { RuntimeUpdateOverlay } from "@/components/runtime-update-overlay";
import { DesktopUpdateNotifier } from "@/components/desktop-update-notifier";
import { ConnectionAuthBanner } from "@/components/connection-auth-banner";
import { AppShell } from "@/components/app-shell/app-shell";
import {
  WorkbenchStartupGates,
  hasExtensionKnowledgeRoute as resolveHasExtensionKnowledgeRoute,
} from "@/components/app-shell/workbench-extension-slots";
import { useWorkbenchExtensions, workbenchExtensionItemKey } from "@/lib/workbench-extensions";
import { CommandPalette } from "@/components/command-palette";
import { CronResultNotifier } from "@/hooks/use-cron-results";
import { KanbanRuntime } from "@/components/kanban/runtime";
import { NotificationActivationListener } from "@/components/notification-activation-listener";
import { TrayNavigationListener } from "@/components/tray-navigation-listener";
import { QuitConfirmDialog } from "@/components/quit-confirm-dialog";
import { MemoryBridgeSync } from "@/components/memory/memory-bridge-hint";
import { PendingMemoryDialogHost } from "@/components/memory/pending-memory-dialog";
import { runtime } from "@/lib/runtime";
import {
  getRuntimeTransitionSnapshot,
  shouldKeepWorkbenchDuringTransition,
  subscribeRuntimeTransition,
} from "@/lib/runtime-transition";
import { applyBlobMotionMode, blobMotionModeAtom, profileSwitchingAtom, runtimeUpdatingAtom } from "@/stores/ui";

// ---------------------------------------------------------------------------
// Route-level code splitting.
//
// Every route is loaded with React.lazy() so each page ships as its own chunk
// and is fetched + parsed only when the user actually navigates to it. Before
// this, all ~30 route modules were statically imported here, which pulled the
// whole app (xterm, recharts, katex, mermaid, cmdk, ...) into the startup
// bundle — the production build merged the app into the 3.3 MB mermaid chunk,
// so the first paint had to download and parse ~3.8 MB of JS.
//
// The app shell (sidebar/topbar/statusbar + the overlays below) stays eager:
// it is the chrome that must render immediately. Only route *pages* are
// deferred; on navigation the lazy chunk loads once and is then cached.
// ---------------------------------------------------------------------------
const UpdatesRoute = lazy(() => routeLoaders.updates().then((m) => ({ default: m.UpdatesRoute })));
const PanelRoute = lazy(() => routeLoaders.panel().then((m) => ({ default: m.PanelRoute })));
const DetailRoute = lazy(() => routeLoaders.detail().then((m) => ({ default: m.DetailRoute })));
const HistoryRoute = lazy(() => routeLoaders.history().then((m) => ({ default: m.HistoryRoute })));
const ProjectsRoute = lazy(() => routeLoaders.projects().then((m) => ({ default: m.ProjectsRoute })));
const ProjectDetailRoute = lazy(() => routeLoaders.projectDetail().then((m) => ({ default: m.ProjectDetailRoute })));
const KanbanRoute = lazy(() => routeLoaders.kanban().then((m) => ({ default: m.KanbanRoute })));
const ArtifactsRoute = lazy(() => routeLoaders.artifacts().then((m) => ({ default: m.ArtifactsRoute })));
const GroupsRoute = lazy(() => routeLoaders.groups().then((m) => ({ default: m.GroupsRoute })));
const GroupRoomRoute = lazy(() => routeLoaders.groupRoom().then((m) => ({ default: m.GroupRoomRoute })));
const AgentsRoute = lazy(() => routeLoaders.agents().then((m) => ({ default: m.AgentsRoute })));
const CapabilitiesRoute = lazy(() => routeLoaders.capabilities().then((m) => ({ default: m.CapabilitiesRoute })));
const SkillsRoute = lazy(() => routeLoaders.skills().then((m) => ({ default: m.SkillsRoute })));
const PluginsRoute = lazy(() => import("@/routes/plugins").then((m) => ({ default: m.PluginsRoute })));
const ModelsRoute = lazy(() => routeLoaders.models().then((m) => ({ default: m.ModelsRoute })));
const ModelsAuxiliaryRoute = lazy(() => routeLoaders.modelsAuxiliary().then((m) => ({ default: m.ModelsAuxiliaryRoute })));
const ModelsContextRoute = lazy(() => routeLoaders.modelsContext().then((m) => ({ default: m.ModelsContextRoute })));
const ModelsMoaRoute = lazy(() => routeLoaders.modelsMoa().then((m) => ({ default: m.ModelsMoaRoute })));
const SubscriptionsRoute = lazy(() => routeLoaders.subscriptions().then((m) => ({ default: m.SubscriptionsRoute })));
const WebSearchRoute = lazy(() => routeLoaders.webSearch().then((m) => ({ default: m.WebSearchRoute })));
const BrowserSettingsRoute = lazy(() => routeLoaders.browserSettings().then((m) => ({ default: m.BrowserSettingsRoute })));
const ComputerUseRoute = lazy(() => import("@/routes/computer-use").then((m) => ({ default: m.ComputerUseRoute })));
const VisionSettingsRoute = lazy(() => routeLoaders.visionSettings().then((m) => ({ default: m.VisionSettingsRoute })));
const ImageGenRoute = lazy(() => routeLoaders.imageGen().then((m) => ({ default: m.ImageGenRoute })));
const VoiceRoute = lazy(() => routeLoaders.voice().then((m) => ({ default: m.VoiceRoute })));
const BackupRoute = lazy(() => routeLoaders.backup().then((m) => ({ default: m.BackupRoute })));
const ConfigMigrationRoute = lazy(() => routeLoaders.configMigration().then((m) => ({ default: m.ConfigMigrationRoute })));
const McpRoute = lazy(() => routeLoaders.mcp().then((m) => ({ default: m.McpRoute })));
const ProfilesRoute = lazy(() => routeLoaders.profiles().then((m) => ({ default: m.ProfilesRoute })));
const ProfileBuilderRoute = lazy(() => routeLoaders.profileBuilder().then((m) => ({ default: m.ProfileBuilderRoute })));
const MemoryRoute = lazy(() => routeLoaders.memory().then((m) => ({ default: m.MemoryRoute })));
const MemoryBridgeRoute = lazy(() => routeLoaders.memoryBridge().then((m) => ({ default: m.MemoryBridgeRoute })));
const ExternalMemoryRoute = lazy(() => routeLoaders.externalMemory().then((m) => ({ default: m.ExternalMemoryRoute })));
const WikiRoute = lazy(() => routeLoaders.wiki().then((m) => ({ default: m.WikiRoute })));
const SoulRoute = lazy(() => routeLoaders.soul().then((m) => ({ default: m.SoulRoute })));
const CronRoute = lazy(() => routeLoaders.cron().then((m) => ({ default: m.CronRoute })));
const ImOnboardingRoute = lazy(() => routeLoaders.imOnboarding().then((m) => ({ default: m.ImOnboardingRoute })));
const ConsoleRoute = lazy(() => routeLoaders.console().then((m) => ({ default: m.ConsoleRoute })));
const HealthRoute = lazy(() => routeLoaders.health().then((m) => ({ default: m.HealthRoute })));
const AnalyticsRoute = lazy(() => routeLoaders.analytics().then((m) => ({ default: m.AnalyticsRoute })));
const LogsRoute = lazy(() => routeLoaders.logs().then((m) => ({ default: m.LogsRoute })));
const DebugRoute = lazy(() => routeLoaders.debug().then((m) => ({ default: m.DebugRoute })));
const BackgroundRoute = lazy(() => routeLoaders.background().then((m) => ({ default: m.BackgroundRoute })));
const ThemeRoute = lazy(() => routeLoaders.advanced().then((m) => ({ default: m.ThemeRoute })));
const AdvancedRoute = lazy(() => routeLoaders.advanced().then((m) => ({ default: m.AdvancedRoute })));
const CodingAgentsRoute = lazy(() => routeLoaders.codingAgents().then((m) => ({ default: m.CodingAgentsRoute })));
const MobileAccessRoute = lazy(() => import("@/routes/mobile-access").then((m) => ({ default: m.MobileAccessRoute })));
const GuideRoute = lazy(() => routeLoaders.guide().then((m) => ({ default: m.GuideRoute })));
const OfflineShell = lazy(() => routeLoaders.offlineShell().then((m) => ({ default: m.OfflineShell })));

function NewTaskRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/", search }} replace />;
}

// Wrap each route's content in a local ErrorBoundary so a single page crash
// keeps AppShell (sidebar + nav) usable instead of blanking the whole app via
// the root boundary. Passing `resetKey` clears the boundary on route change.
function withBoundary(node: ReactNode, resetKey?: string) {
  return <ErrorBoundary resetKey={resetKey}>{node}</ErrorBoundary>;
}

// Minimal Suspense fallback while a lazy route chunk loads. Kept dependency-
// free on purpose: it must render even before the route chunk (which may carry
// the heavy page libraries) has been fetched and parsed.
function RouteLoadingFallback() {
  return <div className="route-loading" data-route-loading="true" />;
}

function withSuspense(node: ReactNode) {
  return <Suspense fallback={<RouteLoadingFallback />}>{node}</Suspense>;
}

function BackendApp() {
  useBootstrapActiveProfile();
  useManagedCoreLanguageReconcile();
  const { pathname } = useLocation();
  const extensions = useWorkbenchExtensions();
  const bound = (node: ReactNode) => withBoundary(node, pathname);
  const hasExtensionKnowledgeOverride = resolveHasExtensionKnowledgeRoute(extensions);
  return (
    <>
      <WorkbenchStartupGates>
        <AppShell>
          <PerfNavigation fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route path="/" element={bound(<PanelRoute />)} />
              <Route path="/new" element={<NewTaskRedirect />} />
              <Route path="/tasks/:taskId" element={bound(<DetailRoute />)} />
              <Route path="/history" element={bound(<HistoryRoute />)} />
              <Route path="/projects" element={bound(<ProjectsRoute />)} />
              <Route path="/projects/:workspacePath" element={bound(<ProjectDetailRoute />)} />
              <Route path="/kanban" element={bound(<KanbanRoute />)} />
              <Route path="/artifacts" element={bound(<ArtifactsRoute />)} />
              <Route path="/groups" element={bound(<GroupsRoute />)} />
              <Route path="/groups/:roomId" element={bound(<GroupRoomRoute />)} />
              <Route path="/agents" element={bound(<AgentsRoute />)} />
              <Route path="/capabilities" element={bound(<CapabilitiesRoute />)} />
              <Route path="/skills" element={bound(<SkillsRoute />)} />
              <Route path="/plugins" element={bound(<PluginsRoute />)} />
              <Route path="/models" element={bound(<ModelsRoute />)} />
              <Route path="/models/auxiliary" element={bound(<ModelsAuxiliaryRoute />)} />
              <Route path="/models/context" element={bound(<ModelsContextRoute />)} />
              <Route path="/models/moa" element={bound(<ModelsMoaRoute />)} />
              <Route path="/subscriptions" element={bound(<SubscriptionsRoute />)} />
              <Route path="/web" element={bound(<WebSearchRoute />)} />
              <Route path="/browser" element={bound(<BrowserSettingsRoute />)} />
              <Route path="/computer-use" element={bound(<ComputerUseRoute />)} />
              <Route path="/vision" element={bound(<VisionSettingsRoute />)} />
              <Route path="/image-gen" element={bound(<ImageGenRoute />)} />
              <Route path="/voice" element={bound(<VoiceRoute />)} />
              <Route path="/backup" element={bound(<BackupRoute />)} />
              <Route path="/config-migration" element={bound(<ConfigMigrationRoute />)} />
              <Route path="/mcp" element={bound(<McpRoute />)} />
              <Route path="/profiles" element={bound(<ProfilesRoute />)} />
              <Route path="/profiles/new" element={bound(<ProfileBuilderRoute />)} />
              <Route path="/memory" element={bound(<MemoryRoute />)} />
              <Route path="/memory/bridge" element={bound(<MemoryBridgeRoute />)} />
              <Route path="/memory/wiki" element={<Navigate to="/wiki" replace />} />
              <Route path="/wiki" element={bound(withSuspense(<WikiRoute />))} />
              <Route path="/memory/providers/:provider" element={bound(<ExternalMemoryRoute />)} />
              <Route path="/memconfig" element={bound(<ExternalMemoryRoute page="config" />)} />
              <Route path="/openviking" element={bound(<ExternalMemoryRoute page="openviking" />)} />
              <Route path="/hindsight" element={bound(<ExternalMemoryRoute page="hindsight" />)} />
              <Route path="/wander-memory/*" element={<Navigate to="/memory" replace />} />
              <Route path="/soul" element={bound(<SoulRoute />)} />
              <Route path="/cron" element={bound(<CronRoute />)} />
              <Route path="/im/*" element={bound(<ImOnboardingRoute />)} />
              <Route path="/console" element={bound(<ConsoleRoute />)} />
              <Route path="/health" element={bound(<HealthRoute />)} />
              <Route path="/analytics" element={bound(<AnalyticsRoute />)} />
              <Route path="/logs" element={bound(<LogsRoute />)} />
              <Route path="/debug" element={bound(<DebugRoute />)} />
              <Route path="/theme" element={bound(<ThemeRoute />)} />
              <Route path="/common" element={bound(<AdvancedRoute />)} />
              <Route path="/notifications" element={bound(<AdvancedRoute />)} />
              <Route path="/security" element={bound(<AdvancedRoute />)} />
              <Route path="/config" element={bound(<AdvancedRoute />)} />
              <Route path="/connection" element={bound(<AdvancedRoute />)} />
              <Route path="/webapp-access" element={bound(<AdvancedRoute />)} />
              <Route path="/external-access" element={bound(<AdvancedRoute />)} />
              <Route path="/mobile-access" element={bound(<MobileAccessRoute />)} />
              <Route path="/kernel" element={bound(<AdvancedRoute />)} />
              <Route path="/background" element={bound(<BackgroundRoute />)} />
              <Route path="/env" element={bound(<AdvancedRoute />)} />
              <Route path="/env-vars" element={bound(<AdvancedRoute />)} />
              <Route path="/coding-agents" element={bound(<CodingAgentsRoute />)} />
              <Route path="/updates" element={bound(<UpdatesRoute />)} />
              <Route path="/about" element={bound(<AdvancedRoute />)} />
              <Route path="/advanced/*" element={bound(<AdvancedRoute />)} />
              <Route path="/settings" element={<Navigate to="/common" replace />} />
              {extensions.flatMap((ext) =>
                (ext.routes ?? []).map((route) => (
                  <Route
                    key={workbenchExtensionItemKey(ext.id, route.path)}
                    path={route.path}
                    element={bound(withSuspense(route.element))}
                  />
                )),
              )}
              {!hasExtensionKnowledgeOverride ? (
                <Route path="/knowledge" element={bound(withSuspense(<WikiRoute standalone />))} />
              ) : null}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </PerfNavigation>
        </AppShell>
        <CommandPalette />
        <PendingMemoryDialogHost />
      </WorkbenchStartupGates>
      <ProfileSwitchOverlay />
      <RuntimeUpdateOverlay />
      <ConnectionAuthBanner />
      <NotificationActivationListener />
      <TrayNavigationListener />
      <CronResultNotifier />
      <MemoryBridgeSync />
      <GatewayRuntime />
      <KanbanRuntime />
    </>
  );
}

function subscribeRuntime(listener: () => void) {
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

export function App() {
  const backendReady = useSyncExternalStore(subscribeRuntime, () => runtime.isBackendReady());
  const backendRestarting = useSyncExternalStore(subscribeRuntime, () => runtime.isBackendRestarting());
  const guideState = useSyncExternalStore(subscribeRuntime, () => runtime.getGuideState());
  const runtimeTransition = useSyncExternalStore(
    subscribeRuntimeTransition,
    getRuntimeTransitionSnapshot,
  );
  const profileSwitching = useAtomValue(profileSwitchingAtom);
  const runtimeUpdating = useAtomValue(runtimeUpdatingAtom);
  const blobMotionMode = useAtomValue(blobMotionModeAtom);
  useEffect(() => {
    applyBlobMotionMode(blobMotionMode);
  }, [blobMotionMode]);
  const hadWorkbenchRef = useRef(backendReady);
  const keepingWorkbench = shouldKeepWorkbenchDuringTransition({
    backendReady,
    backendRestarting,
    transitionActive: runtimeTransition.active,
    profileSwitchingActive: profileSwitching.active,
    runtimeUpdatingActive: runtimeUpdating.active,
    hadReadyWorkbench: hadWorkbenchRef.current,
  });
  useEffect(() => {
    if (backendReady) {
      hadWorkbenchRef.current = true;
    } else if (!keepingWorkbench) {
      hadWorkbenchRef.current = false;
    }
  }, [backendReady, keepingWorkbench]);
  const platform = usePlatform();
  const hydrateTheme = useSetAtom(hydrateThemeAtom);
  const store = useStore();
  useEffect(() => {
    if (platform === "web") return;
    return registerInterfaceScaleShortcut(store);
  }, [platform, store]);

  const location = useLocation();
  setTelemetryRouteContext(location.pathname, location.search);
  useEffect(() => () => clearTelemetryRouteContext(), []);
  useEffect(() => {
    if (backendReady) captureColdStartBucketOnce();
  }, [backendReady]);
  const isGuide = location.pathname === "/guide";
  const isFirstRunGuide =
    guideState === "pending" ||
    (isGuide && new URLSearchParams(location.search).get("replay") !== "1");
  useEffect(() => {
    const persisted = readUiValue<Partial<ThemeConfig>>("hermes-theme", DEFAULT_THEME_CONFIG);
    const urlThemeParam =
      typeof window !== "undefined" && (isWebDemoBuild() || isDemoEmbedMode())
        ? new URLSearchParams(window.location.search).get("theme")
        : null;
    hydrateTheme({
      ...persisted,
      ...(urlThemeParam === "dark"
        ? { theme: "dark-modern" }
        : urlThemeParam === "light"
          ? { theme: "light-modern" }
          : {}),
    });
  }, [hydrateTheme]);
  useEffect(() => {
    if (isWebDemoBuild() || isDemoMode()) return;
    return afterFirstPaint(startRemoteConfigPoller);
  }, []);
  useRouteVisitTelemetry(location.pathname, !isFirstRunGuide && keepingWorkbench);
  useEffect(() => afterFirstPaint(() => {
    if (isFirstRunGuide || isWebDemoBuild() || isDemoMode()) return;
    const stopProbes = installPerfProbes();
    let jitterElapsed = false;
    const cancelInitial = schedulePerfCheck(() => {
      jitterElapsed = true;
      if (isAppVisible()) void sendPerfTelemetryIfDue();
    });
    const check = () => {
      if (jitterElapsed) void sendPerfTelemetryIfDue();
      void sendTelemetryPingIfDue();
      void sendStabilityTelemetryIfDue();
      if (backendReady) {
        void sendTokenUsageTelemetryIfDue();
        void sendFeatureUsageTelemetryIfDue();
      }
    };
    check();
    const timer = window.setInterval(() => { if (isAppVisible()) check(); }, PING_INTERVAL_MS);
    const unsubscribe = subscribeAppVisibility((visible) => { if (visible) check(); });
    return () => {
      cancelInitial();
      stopProbes();
      window.clearInterval(timer);
      unsubscribe();
    };
  }), [isFirstRunGuide, backendReady]);

  useEffect(() => {
    const savedRoute = readUiValue<string | null>(UPDATE_ROUTE_KEY, null);
    if (savedRoute?.startsWith("#/")) {
      removeUiValue(UPDATE_ROUTE_KEY);
      window.location.hash = savedRoute;
    }
  }, []);

  let content: ReactNode;
  if (isGuide) {
    content = withSuspense(withBoundary(<GuideRoute />, location.pathname));
  } else if (guideState === "pending") {
    content = <Navigate to="/guide" replace />;
  } else if (!keepingWorkbench) {
    content = withSuspense(<OfflineShell />);
  } else {
    content = <BackendApp />;
  }

  return <div lang="zh-CN" data-hermes-platform={platform}>{content}<DesktopUpdateNotifier /><QuitConfirmDialog /></div>;
}
