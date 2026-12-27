import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { DEFAULT_THEME_CONFIG, hydrateThemeAtom, themeAtom, themeWriteAtom, usePlatform, type ThemeConfig } from "@hermes/shared-ui";
import { lazy, Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useSetAtom, useStore } from "jotai";
import { scaleForShortcut } from "@/lib/interface-scale";
import { useBootstrapActiveProfile } from "@/hooks/use-profiles";
import { readUiValue, removeUiValue } from "@/lib/ui-store";
import { UPDATE_ROUTE_KEY } from "@/lib/software-update";
import { sendTelemetryPingIfDue, sendTokenUsageTelemetryIfDue } from "@/lib/telemetry";
import { ErrorBoundary } from "@/components/error-boundary";
import { ProfileSwitchOverlay } from "@/components/profile-switch-overlay";
import { RuntimeUpdateOverlay } from "@/components/runtime-update-overlay";
import { DesktopUpdateNotifier } from "@/components/desktop-update-notifier";
import { ConnectionAuthBanner } from "@/components/connection-auth-banner";
import { AppShell } from "@/components/app-shell/app-shell";
import { CommandPalette } from "@/components/command-palette";
import { CronResultNotifier } from "@/hooks/use-cron-results";
import { KanbanRuntime } from "@/components/kanban/runtime";
import { NotificationActivationListener } from "@/components/notification-activation-listener";
import { PendingMemoryDialogHost } from "@/components/memory/pending-memory-dialog";
import { runtime } from "@/lib/runtime";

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
const UpdatesRoute = lazy(() => import("@/routes/updates").then((m) => ({ default: m.UpdatesRoute })));
const PanelRoute = lazy(() => import("@/routes/panel").then((m) => ({ default: m.PanelRoute })));
const DetailRoute = lazy(() => import("@/routes/detail").then((m) => ({ default: m.DetailRoute })));
const HistoryRoute = lazy(() => import("@/routes/history").then((m) => ({ default: m.HistoryRoute })));
const ProjectsRoute = lazy(() => import("@/routes/projects").then((m) => ({ default: m.ProjectsRoute })));
const ProjectDetailRoute = lazy(() => import("@/routes/project-detail").then((m) => ({ default: m.ProjectDetailRoute })));
const KanbanRoute = lazy(() => import("@/routes/kanban").then((m) => ({ default: m.KanbanRoute })));
const ArtifactsRoute = lazy(() => import("@/routes/artifacts").then((m) => ({ default: m.ArtifactsRoute })));
const GroupsRoute = lazy(() => import("@/routes/groups").then((m) => ({ default: m.GroupsRoute })));
const GroupRoomRoute = lazy(() => import("@/routes/group-room").then((m) => ({ default: m.GroupRoomRoute })));
const AgentsRoute = lazy(() => import("@/routes/agents").then((m) => ({ default: m.AgentsRoute })));
const SkillsRoute = lazy(() => import("@/routes/skills").then((m) => ({ default: m.SkillsRoute })));
const ModelsRoute = lazy(() => import("@/routes/models").then((m) => ({ default: m.ModelsRoute })));
const VoiceRoute = lazy(() => import("@/routes/voice").then((m) => ({ default: m.VoiceRoute })));
const BackupRoute = lazy(() => import("@/routes/backup").then((m) => ({ default: m.BackupRoute })));
const ConfigMigrationRoute = lazy(() => import("@/routes/config-migration").then((m) => ({ default: m.ConfigMigrationRoute })));
const McpRoute = lazy(() => import("@/routes/mcp").then((m) => ({ default: m.McpRoute })));
const ProfilesRoute = lazy(() => import("@/routes/profiles").then((m) => ({ default: m.ProfilesRoute })));
const ProfileBuilderRoute = lazy(() => import("@/routes/profile-builder").then((m) => ({ default: m.ProfileBuilderRoute })));
const MemoryRoute = lazy(() => import("@/routes/memory").then((m) => ({ default: m.MemoryRoute })));
const ExternalMemoryRoute = lazy(() => import("@/routes/external-memory").then((m) => ({ default: m.ExternalMemoryRoute })));
const SoulRoute = lazy(() => import("@/routes/soul").then((m) => ({ default: m.SoulRoute })));
const CronRoute = lazy(() => import("@/routes/cron").then((m) => ({ default: m.CronRoute })));
const ImOnboardingRoute = lazy(() => import("@/routes/im-onboarding").then((m) => ({ default: m.ImOnboardingRoute })));
const ConsoleRoute = lazy(() => import("@/routes/console").then((m) => ({ default: m.ConsoleRoute })));
const HealthRoute = lazy(() => import("@/routes/health").then((m) => ({ default: m.HealthRoute })));
const AnalyticsRoute = lazy(() => import("@/routes/analytics").then((m) => ({ default: m.AnalyticsRoute })));
const LogsRoute = lazy(() => import("@/routes/logs").then((m) => ({ default: m.LogsRoute })));
const DebugRoute = lazy(() => import("@/routes/debug").then((m) => ({ default: m.DebugRoute })));
const ThemeRoute = lazy(() => import("@/routes/advanced").then((m) => ({ default: m.ThemeRoute })));
const AdvancedRoute = lazy(() => import("@/routes/advanced").then((m) => ({ default: m.AdvancedRoute })));
const CodingAgentsRoute = lazy(() => import("@/routes/coding-agents").then((m) => ({ default: m.CodingAgentsRoute })));
const GuideRoute = lazy(() => import("@/routes/guide").then((m) => ({ default: m.GuideRoute })));
const OfflineShell = lazy(() => import("@/routes/offline-shell").then((m) => ({ default: m.OfflineShell })));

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
  const { pathname } = useLocation();
  const bound = (node: ReactNode) => withBoundary(node, pathname);
  return (
    <>
      <AppShell>
        <Suspense fallback={<RouteLoadingFallback />}>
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
            <Route path="/skills" element={bound(<SkillsRoute />)} />
            <Route path="/models" element={bound(<ModelsRoute />)} />
            <Route path="/voice" element={bound(<VoiceRoute />)} />
            <Route path="/backup" element={bound(<BackupRoute />)} />
            <Route path="/config-migration" element={bound(<ConfigMigrationRoute />)} />
            <Route path="/mcp" element={bound(<McpRoute />)} />
            <Route path="/profiles" element={bound(<ProfilesRoute />)} />
            <Route path="/profiles/new" element={bound(<ProfileBuilderRoute />)} />
            <Route path="/memory" element={bound(<MemoryRoute />)} />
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
            <Route path="/config" element={bound(<AdvancedRoute />)} />
            <Route path="/connection" element={bound(<AdvancedRoute />)} />
            <Route path="/kernel" element={bound(<AdvancedRoute />)} />
            <Route path="/env" element={bound(<AdvancedRoute />)} />
            <Route path="/coding-agents" element={bound(<CodingAgentsRoute />)} />
            <Route path="/updates" element={bound(<UpdatesRoute />)} />
            <Route path="/about" element={bound(<AdvancedRoute />)} />
            <Route path="/advanced/*" element={bound(<AdvancedRoute />)} />
            <Route path="/settings" element={<Navigate to="/common" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AppShell>
      <ProfileSwitchOverlay />
      <RuntimeUpdateOverlay />
      <ConnectionAuthBanner />
      <CommandPalette />
      <NotificationActivationListener />
      <CronResultNotifier />
      <KanbanRuntime />
      <PendingMemoryDialogHost />
    </>
  );
}

function subscribeRuntime(listener: () => void) {
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

export function App() {
  const backendReady = useSyncExternalStore(subscribeRuntime, () => runtime.isBackendReady());
  const platform = usePlatform();
  const hydrateTheme = useSetAtom(hydrateThemeAtom);
  const store = useStore();
  useEffect(() => {
    if (platform === "web") return;
    const mac = navigator.platform.startsWith("Mac");
    const onKeyDown = (event: KeyboardEvent) => {
      const current = store.get(themeAtom).scale;
      const scale = scaleForShortcut(event, current, mac);
      if (scale === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      if (scale !== current) store.set(themeWriteAtom, { scale });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [platform, store]);

  const location = useLocation();
  useEffect(() => {
    hydrateTheme(readUiValue<Partial<ThemeConfig>>("hermes-theme", DEFAULT_THEME_CONFIG));
  }, [hydrateTheme]);
  useEffect(() => {
    void sendTelemetryPingIfDue();
    if (runtime.isBackendReady()) void sendTokenUsageTelemetryIfDue();
  }, []);

  useEffect(() => {
    const savedRoute = readUiValue<string | null>(UPDATE_ROUTE_KEY, null);
    if (savedRoute?.startsWith("#/")) {
      removeUiValue(UPDATE_ROUTE_KEY);
      window.location.hash = savedRoute;
    }
  }, []);

  const isGuide = location.pathname === "/guide";
  let content: ReactNode;
  if (isGuide) {
    content = withSuspense(withBoundary(<GuideRoute />, location.pathname));
  } else if (!backendReady) {
    content = withSuspense(<OfflineShell />);
  } else {
    content = <BackendApp />;
  }

  return <div lang="zh-CN" data-hermes-platform={platform}>{content}<DesktopUpdateNotifier /></div>;
}
