/**
 * Single source of truth for lazy route module loaders + intent-based hover/focus
 * chunk preloading.
 *
 * Sharing these loader functions between `React.lazy()` in `app.tsx` and
 * `preloadRoute()` guarantees Vite resolves the exact same chunk and each chunk
 * is fetched at most once before the user clicks.
 */

export const routeLoaders = {
  updates: () => import("@/routes/updates"),
  panel: () => import("@/routes/panel"),
  detail: () => import("@/routes/detail"),
  history: () => import("@/routes/history"),
  projects: () => import("@/routes/projects"),
  projectDetail: () => import("@/routes/project-detail"),
  kanban: () => import("@/routes/kanban"),
  artifacts: () => import("@/routes/artifacts"),
  groups: () => import("@/routes/groups"),
  groupRoom: () => import("@/routes/group-room"),
  agents: () => import("@/routes/agents"),
  capabilities: () => import("@/routes/capabilities"),
  skills: () => import("@/routes/skills"),
  models: () => import("@/routes/models"),
  modelsAuxiliary: () => import("@/routes/models-auxiliary"),
  modelsContext: () => import("@/routes/models-context"),
  modelsMoa: () => import("@/routes/models-moa"),
  subscriptions: () => import("@/routes/subscriptions"),
  webSearch: () => import("@/routes/web-search"),
  browserSettings: () => import("@/routes/browser-settings"),
  visionSettings: () => import("@/routes/vision-settings"),
  imageGen: () => import("@/routes/image-gen"),
  voice: () => import("@/routes/voice"),
  backup: () => import("@/routes/backup"),
  configMigration: () => import("@/routes/config-migration"),
  mcp: () => import("@/routes/mcp"),
  profiles: () => import("@/routes/profiles"),
  profileBuilder: () => import("@/routes/profile-builder"),
  memory: () => import("@/routes/memory"),
  memoryBridge: () => import("@/routes/memory-bridge"),
  externalMemory: () => import("@/routes/external-memory"),
  wiki: () => import("@/routes/wiki"),
  soul: () => import("@/routes/soul"),
  cron: () => import("@/routes/cron"),
  imOnboarding: () => import("@/routes/im-onboarding"),
  console: () => import("@/routes/console"),
  health: () => import("@/routes/health"),
  analytics: () => import("@/routes/analytics"),
  logs: () => import("@/routes/logs"),
  debug: () => import("@/routes/debug"),
  background: () => import("@/routes/background"),
  advanced: () => import("@/routes/advanced"),
  codingAgents: () => import("@/routes/coding-agents"),
  guide: () => import("@/routes/guide"),
  offlineShell: () => import("@/routes/offline-shell"),
} as const;

export type RouteLoaderKey = keyof typeof routeLoaders;

const preloadedKeys = new Set<string>();
const preloadedPromises = new Map<string, Promise<void>>();
const settledKeys = new Set<string>();

function runPreload(key: string, loader: () => Promise<unknown>): void {
  if (preloadedKeys.has(key)) return;
  preloadedKeys.add(key);
  const promise = loader()
    .then(() => {
      settledKeys.add(key);
    })
    .catch(() => {
      // Allow retry if a transient network/dev-server error occurred.
      preloadedKeys.delete(key);
      preloadedPromises.delete(key);
    });
  preloadedPromises.set(key, promise);
}

/**
 * Wait briefly for an already-started route/chunk preload to settle before
 * navigating so `React.lazy()` renders on frame 0 without a Suspense flash.
 * Resolves immediately if already settled or if no preload was initiated.
 */
export async function awaitRoutePreload(
  key: RouteLoaderKey | "markdown-renderer",
  timeoutMs = 250,
): Promise<void> {
  if (settledKeys.has(key)) return;
  const inFlight = preloadedPromises.get(key);
  if (!inFlight) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      inFlight,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function routeKeyForPath(rawPath: string): RouteLoaderKey | null {
  const path = rawPath.split(/[?#]/, 1)[0] || "/";
  if (path === "/" || path === "/new") return "panel";
  if (path.startsWith("/tasks/")) return "detail";
  if (path === "/history") return "history";
  if (path === "/projects") return "projects";
  if (path.startsWith("/projects/")) return "projectDetail";
  if (path === "/kanban") return "kanban";
  if (path === "/artifacts" || path.startsWith("/artifacts/")) return "artifacts";
  if (path === "/groups") return "groups";
  if (path.startsWith("/groups/")) return "groupRoom";
  if (path === "/agents") return "agents";
  if (path === "/capabilities") return "capabilities";
  if (path === "/skills") return "skills";
  if (path === "/models") return "models";
  if (path === "/models/auxiliary") return "modelsAuxiliary";
  if (path === "/models/context") return "modelsContext";
  if (path === "/models/moa") return "modelsMoa";
  if (path === "/subscriptions" || path.startsWith("/subscriptions/")) return "subscriptions";
  if (path === "/web") return "webSearch";
  if (path === "/browser") return "browserSettings";
  if (path === "/vision") return "visionSettings";
  if (path === "/image-gen") return "imageGen";
  if (path === "/voice") return "voice";
  if (path === "/backup") return "backup";
  if (path === "/config-migration") return "configMigration";
  if (path === "/mcp") return "mcp";
  if (path === "/profiles/new") return "profileBuilder";
  if (path === "/profiles") return "profiles";
  if (path === "/memory/bridge") return "memoryBridge";
  if (path === "/wiki" || path.startsWith("/wiki/") || path === "/memory/wiki" || path === "/knowledge") return "wiki";
  if (path === "/memory") return "memory";
  if (
    path === "/memconfig" ||
    path === "/openviking" ||
    path === "/hindsight" ||
    path.startsWith("/memory/providers/")
  ) {
    return "externalMemory";
  }
  if (path === "/soul") return "soul";
  if (path === "/cron") return "cron";
  if (path.startsWith("/im")) return "imOnboarding";
  if (path === "/console") return "console";
  if (path === "/health") return "health";
  if (path === "/analytics") return "analytics";
  if (path === "/logs") return "logs";
  if (path === "/debug") return "debug";
  if (path === "/background") return "background";
  if (path === "/coding-agents") return "codingAgents";
  if (path === "/updates") return "updates";
  if (path === "/guide") return "guide";
  if (
    path === "/theme" ||
    path === "/common" ||
    path === "/notifications" ||
    path === "/security" ||
    path === "/config" ||
    path === "/connection" ||
    path === "/webapp-access" ||
    path === "/external-access" ||
    path === "/kernel" ||
    path === "/env" ||
    path === "/env-vars" ||
    path === "/about" ||
    path === "/settings" ||
    path.startsWith("/advanced")
  ) {
    return "advanced";
  }
  return null;
}

/**
 * Warm the lazy JS chunk(s) for a target route path on hover/focus intent.
 * Safe to call repeatedly; deduplicated per loader key.
 */
export function preloadRoute(rawPath: string): void {
  const key = routeKeyForPath(rawPath);
  if (!key) return;
  runPreload(key, routeLoaders[key]);
  // Hovering a chat session warms the markdown renderer alongside DetailRoute
  // so clicking into a conversation skips both route and markdown Suspense frames.
  if (key === "detail") {
    runPreload("markdown-renderer", () => import("@/components/chat/markdown-renderer"));
  }
}

export function __resetRoutePreloadForTests(): void {
  preloadedKeys.clear();
  preloadedPromises.clear();
  settledKeys.clear();
}
