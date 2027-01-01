import { getDefaultStore } from "jotai";
import {
  applyThemeToDOM,
  DEFAULT_THEME_CONFIG,
  normalizeThemeConfig,
  themeAtom,
} from "@hermes/shared-ui";
import {
  DEMO_EMBED_LANDING_ROUTE,
  getDemoModeSnapshot,
  getDemoNavigate,
  isDemoEmbedMode,
  isWebDemoBuild,
  resetDemoMode,
} from "./flag";

export type DemoEmbedSceneId =
  | "dev"
  | "office"
  | "visual"
  | "im"
  | "messaging"
  | "agents"
  | "groups"
  | "kanban"
  | "models"
  | "memory"
  | "capabilities"
  | "knowledge"
  | "voice"
  | "health"
  | "mcp"
  | "skills"
  | "computer-use"
  | "cron"
  | "artifacts";

export const SCENE_ROUTES: Readonly<Record<DemoEmbedSceneId, string>> = {
  dev: "/tasks/demo-dev-feature",
  office: "/tasks/demo-office-meeting",
  visual: "/tasks/demo-visual-cover",
  im: "/im/feishu",
  messaging: "/im/feishu",
  agents: "/agents",
  groups: "/groups/demo-room-launch",
  kanban: "/kanban",
  models: "/models",
  memory: "/memory",
  capabilities: "/capabilities",
  knowledge: "/knowledge",
  voice: "/voice",
  health: "/health",
  mcp: "/mcp",
  skills: "/skills",
  "computer-use": "/computer-use",
  cron: "/cron",
  artifacts: "/artifacts",
};

let installedCleanup: (() => void) | null = null;

function currentThemeShort(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const attr = document.documentElement.getAttribute("data-theme") ?? "";
  return attr.startsWith("dark") ? "dark" : "light";
}

function currentRoutePath(): string {
  if (typeof window === "undefined") return DEMO_EMBED_LANDING_ROUTE;
  const hash = window.location.hash || "";
  if (hash.startsWith("#/")) return hash.slice(1);
  return `${window.location.pathname || "/"}${window.location.search || ""}`;
}

export function applyDemoEmbedTheme(theme: "light" | "dark"): void {
  const store = getDefaultStore();
  const current = store.get(themeAtom) ?? DEFAULT_THEME_CONFIG;
  const nextThemeId = theme === "dark" ? "dark-modern" : "light-modern";
  const next = normalizeThemeConfig({
    ...current,
    theme: nextThemeId,
  });
  store.set(themeAtom, next);
  applyThemeToDOM(next);
  try {
    localStorage.setItem("hermes-theme-paint", nextThemeId);
  } catch {
    // Ignore restricted sandbox storage.
  }
  postDemoEmbedState("hermes-demo:state");
}

export function postDemoEmbedState(
  type: "hermes-demo:ready" | "hermes-demo:state",
  routeOverride?: string,
): void {
  if (typeof window === "undefined" || window.parent === window) return;
  if (!isDemoEmbedMode() && !isWebDemoBuild()) return;
  try {
    const snap = getDemoModeSnapshot();
    window.parent.postMessage(
      {
        type,
        route: routeOverride ?? currentRoutePath(),
        theme: currentThemeShort(),
        resetEpoch: snap.resetEpoch,
      },
      window.location.origin,
    );
  } catch {
    // Ignore cross-origin parent errors.
  }
}

function navigateEmbed(path: string): void {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const nav = getDemoNavigate();
  if (nav) {
    nav(normalized, { replace: false });
  } else if (typeof window !== "undefined") {
    window.location.hash = `#${normalized}`;
  }
  postDemoEmbedState("hermes-demo:state", normalized);
}

export function installDemoEmbedBridge(): () => void {
  if (typeof window === "undefined") return () => {};
  if (!isDemoEmbedMode() && !isWebDemoBuild()) return () => {};
  if (installedCleanup) return installedCleanup;

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;

    if (data.type === "hermes-demo:set-theme") {
      if (data.theme === "light" || data.theme === "dark") {
        applyDemoEmbedTheme(data.theme);
      }
      return;
    }

    if (data.type === "hermes-demo:navigate" && typeof data.path === "string" && data.path.trim()) {
      navigateEmbed(data.path.trim());
      return;
    }

    if (data.type === "hermes-demo:scene" && typeof data.scene === "string") {
      const target = SCENE_ROUTES[data.scene as DemoEmbedSceneId];
      if (target) {
        navigateEmbed(target);
      }
      return;
    }

    if (data.type === "hermes-demo:reset") {
      const targetRoute =
        typeof data.initialRoute === "string" && data.initialRoute.trim()
          ? data.initialRoute.trim()
          : DEMO_EMBED_LANDING_ROUTE;
      void resetDemoMode().then(() => {
        if (targetRoute !== DEMO_EMBED_LANDING_ROUTE) {
          navigateEmbed(targetRoute);
        }
        window.setTimeout(() => {
          postDemoEmbedState("hermes-demo:ready", targetRoute);
        }, 60);
      });
    }
  };

  window.addEventListener("message", onMessage);
  installedCleanup = () => {
    window.removeEventListener("message", onMessage);
    installedCleanup = null;
  };
  return installedCleanup;
}
