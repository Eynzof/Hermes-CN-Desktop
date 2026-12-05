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
const loadUpdates = () => import("@/routes/updates");
const loadPanel = () => import("@/routes/panel");
const loadDetail = () => import("@/routes/detail");
const loadHistory = () => import("@/routes/history");
const loadProjects = () => import("@/routes/projects");
const loadProjectDetail = () => import("@/routes/project-detail");
const loadKanban = () => import("@/routes/kanban");
const loadSkills = () => import("@/routes/skills");
const loadModels = () => import("@/routes/models");
const loadVoice = () => import("@/routes/voice");
const loadBackup = () => import("@/routes/backup");
const loadConfigMigration = () => import("@/routes/config-migration");
const loadMcp = () => import("@/routes/mcp");
const loadProfiles = () => import("@/routes/profiles");
const loadProfileBuilder = () => import("@/routes/profile-builder");
const loadMemory = () => import("@/routes/memory");
const loadExternalMemory = () => import("@/routes/external-memory");
const loadSoul = () => import("@/routes/soul");
const loadCron = () => import("@/routes/cron");
const loadImOnboarding = () => import("@/routes/im-onboarding");
const loadConsole = () => import("@/routes/console");
const loadHealth = () => import("@/routes/health");
const loadAnalytics = () => import("@/routes/analytics");
const loadLogs = () => import("@/routes/logs");
const loadDebug = () => import("@/routes/debug");
const loadAdvanced = () => import("@/routes/advanced");
const loadCodingAgents = () => import("@/routes/coding-agents");
const loadGuide = () => import("@/routes/guide");
const loadOfflineShell = () => import("@/routes/offline-shell");

const UpdatesRoute = lazy(() => loadUpdates().then((m) => ({ default: m.UpdatesRoute })));
const PanelRoute = lazy(() => loadPanel().then((m) => ({ default: m.PanelRoute })));
const DetailRoute = lazy(() => loadDetail().then((m) => ({ default: m.DetailRoute })));
const HistoryRoute = lazy(() => loadHistory().then((m) => ({ default: m.HistoryRoute })));
const ProjectsRoute = lazy(() => loadProjects().then((m) => ({ default: m.ProjectsRoute })));
const ProjectDetailRoute = lazy(() => loadProjectDetail().then((m) => ({ default: m.ProjectDetailRoute })));
const KanbanRoute = lazy(() => loadKanban().then((m) => ({ default: m.KanbanRoute })));
const SkillsRoute = lazy(() => loadSkills().then((m) => ({ default: m.SkillsRoute })));
const ModelsRoute = lazy(() => loadModels().then((m) => ({ default: m.ModelsRoute })));
const VoiceRoute = lazy(() => loadVoice().then((m) => ({ default: m.VoiceRoute })));
const BackupRoute = lazy(() => loadBackup().then((m) => ({ default: m.BackupRoute })));
const ConfigMigrationRoute = lazy(() => loadConfigMigration().then((m) => ({ default: m.ConfigMigrationRoute })));
const McpRoute = lazy(() => loadMcp().then((m) => ({ default: m.McpRoute })));
const ProfilesRoute = lazy(() => loadProfiles().then((m) => ({ default: m.ProfilesRoute })));
const ProfileBuilderRoute = lazy(() => loadProfileBuilder().then((m) => ({ default: m.ProfileBuilderRoute })));
const MemoryRoute = lazy(() => loadMemory().then((m) => ({ default: m.MemoryRoute })));
const ExternalMemoryRoute = lazy(() => loadExternalMemory().then((m) => ({ default: m.ExternalMemoryRoute })));
const SoulRoute = lazy(() => loadSoul().then((m) => ({ default: m.SoulRoute })));
const CronRoute = lazy(() => loadCron().then((m) => ({ default: m.CronRoute })));
const ImOnboardingRoute = lazy(() => loadImOnboarding().then((m) => ({ default: m.ImOnboardingRoute })));
const ConsoleRoute = lazy(() => loadConsole().then((m) => ({ default: m.ConsoleRoute })));
const HealthRoute = lazy(() => loadHealth().then((m) => ({ default: m.HealthRoute })));
const AnalyticsRoute = lazy(() => loadAnalytics().then((m) => ({ default: m.AnalyticsRoute })));
const LogsRoute = lazy(() => loadLogs().then((m) => ({ default: m.LogsRoute })));
const DebugRoute = lazy(() => loadDebug().then((m) => ({ default: m.DebugRoute })));
const ThemeRoute = lazy(() => loadAdvanced().then((m) => ({ default: m.ThemeRoute })));
const AdvancedRoute = lazy(() => loadAdvanced().then((m) => ({ default: m.AdvancedRoute })));
const CodingAgentsRoute = lazy(() => loadCodingAgents().then((m) => ({ default: m.CodingAgentsRoute })));
const GuideRoute = lazy(() => loadGuide().then((m) => ({ default: m.GuideRoute })));
const OfflineShell = lazy(() => loadOfflineShell().then((m) => ({ default: m.OfflineShell })));

// Press-time preloading (lib/route-hold): the same loaders React.lazy uses,
// keyed by pathname, so a held navigation can start the chunk on press.
const ROUTE_CHUNKS: Array<[RegExp, () => Promise<unknown>]> = [
  [/^\/$/, loadPanel],
  [/^\/tasks\/[^/]+$/, loadDetail],
  [/^\/history$/, loadHistory],
  [/^\/projects$/, loadProjects],
  [/^\/projects\/[^/]+$/, loadProjectDetail],
  [/^\/kanban$/, loadKanban],
  [/^\/skills$/, loadSkills],
  [/^\/models$/, loadModels],
  [/^\/voice$/, loadVoice],
  [/^\/backup$/, loadBackup],
  [/^\/config-migration$/, loadConfigMigration],
  [/^\/mcp$/, loadMcp],
  [/^\/profiles$/, loadProfiles],
  [/^\/profiles\/new$/, loadProfileBuilder],
  [/^\/memory$/, loadMemory],
  [/^\/(memconfig|openviking|hindsight)$/, loadExternalMemory],
  [/^\/soul$/, loadSoul],
  [/^\/cron$/, loadCron],
  [/^\/im(\/|$)/, loadImOnboarding],
  [/^\/console$/, loadConsole],
  [/^\/health$/, loadHealth],
  [/^\/analytics$/, loadAnalytics],
  [/^\/logs$/, loadLogs],
  [/^\/debug$/, loadDebug],
  [/^\/(theme|common|notifications|config|connection|kernel|env|about|advanced)(\/|$)/, loadAdvanced],
  [/^\/coding-agents$/, loadCodingAgents],
  [/^\/updates$/, loadUpdates],
  [/^\/guide$/, loadGuide],
];

export function routeChunkFor(pathname: string): (() => Promise<unknown>) | null {
  for (const [pattern, load] of ROUTE_CHUNKS) if (pattern.test(pathname)) return load;
  return null;
}

function NewTaskRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/", search }} replace />;
}

// Wrap each route's content in a local ErrorBoundary so a single page crash
// keeps AppShell (sidebar + nav) usable instead of blanking the whole app via
// the root boundary. Each route element mounts its own boundary, which resets
// naturally on navigation. (#37)
function withBoundary(node: ReactNode) {
  return <ErrorBoundary>{node}</ErrorBoundary>;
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
  return (
    <>
      <AppShell>
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            <Route path="/" element={withBoundary(<PanelRoute />)} />
            <Route path="/new" element={<NewTaskRedirect />} />
            <Route path="/tasks/:taskId" element={withBoundary(<DetailRoute />)} />
            <Route path="/history" element={withBoundary(<HistoryRoute />)} />
            <Route path="/projects" element={withBoundary(<ProjectsRoute />)} />
            <Route path="/projects/:workspacePath" element={withBoundary(<ProjectDetailRoute />)} />
            <Route path="/kanban" element={withBoundary(<KanbanRoute />)} />
            <Route path="/skills" element={withBoundary(<SkillsRoute />)} />
            <Route path="/models" element={withBoundary(<ModelsRoute />)} />
            <Route path="/voice" element={withBoundary(<VoiceRoute />)} />
            <Route path="/backup" element={withBoundary(<BackupRoute />)} />
            <Route path="/config-migration" element={withBoundary(<ConfigMigrationRoute />)} />
            <Route path="/mcp" element={withBoundary(<McpRoute />)} />
            <Route path="/profiles" element={withBoundary(<ProfilesRoute />)} />
            <Route path="/profiles/new" element={withBoundary(<ProfileBuilderRoute />)} />
            <Route path="/memory" element={withBoundary(<MemoryRoute />)} />
            <Route path="/memconfig" element={withBoundary(<ExternalMemoryRoute page="config" />)} />
            <Route path="/openviking" element={withBoundary(<ExternalMemoryRoute page="openviking" />)} />
            <Route path="/hindsight" element={withBoundary(<ExternalMemoryRoute page="hindsight" />)} />
            <Route path="/wander-memory/*" element={<Navigate to="/memory" replace />} />
            <Route path="/soul" element={withBoundary(<SoulRoute />)} />
            <Route path="/cron" element={withBoundary(<CronRoute />)} />
            <Route path="/im/*" element={withBoundary(<ImOnboardingRoute />)} />
            <Route path="/console" element={withBoundary(<ConsoleRoute />)} />
            <Route path="/health" element={withBoundary(<HealthRoute />)} />
            <Route path="/analytics" element={withBoundary(<AnalyticsRoute />)} />
            <Route path="/logs" element={withBoundary(<LogsRoute />)} />
            <Route path="/debug" element={withBoundary(<DebugRoute />)} />
            <Route path="/theme" element={withBoundary(<ThemeRoute />)} />
            <Route path="/common" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/notifications" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/config" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/connection" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/kernel" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/env" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/coding-agents" element={withBoundary(<CodingAgentsRoute />)} />
            <Route path="/updates" element={withBoundary(<UpdatesRoute />)} />
            <Route path="/about" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/advanced/*" element={withBoundary(<AdvancedRoute />)} />
            <Route path="/settings" element={<Navigate to="/common" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AppShell>
      <ProfileSwitchOverlay />
      <RuntimeUpdateOverlay />
      <ConnectionAuthBanner />
      <CommandPalette />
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
    content = withSuspense(withBoundary(<GuideRoute />));
  } else if (!backendReady) {
    content = withSuspense(<OfflineShell />);
  } else {
    content = <BackendApp />;
  }

  return <div lang="zh-CN" data-hermes-platform={platform}>{content}<DesktopUpdateNotifier /></div>;
}
