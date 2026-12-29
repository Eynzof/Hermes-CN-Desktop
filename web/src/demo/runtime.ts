import { createElement } from "react";
import { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { activeArtifactSelectionAtom } from "@/hooks/use-artifacts";
import { suspendLiveGatewayForDemo } from "@/lib/gateway-client";
import { __resetOnboardingStateCacheForTests } from "@/lib/onboarding-state";
import { setDemoQueryClient } from "@/lib/query-client";
import { resetSoulStoresForTests } from "@/lib/soul-store";
import { enterDemoUiStore, exitDemoUiStore } from "@/lib/ui-store";
import { registerWorkbenchExtension } from "@/lib/workbench-extensions";
import { btwBySessionKeyAtom } from "@/stores/btw";
import {
  chatRuntimeBySessionAtom,
  gwSessionIdAtom,
  hydratePersistedChatAtoms,
} from "@/stores/chat";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { groupRoomsSnapshotAtom, groupRoomSummariesAtom } from "@/stores/group-chat-ui";
import { stoppingTurnsAtom } from "@/stores/stopping-turn";
import { subagentsBySessionAtom } from "@/stores/subagents";
import {
  activeProfileAtom,
  activeSessionIdAtom,
  hydratePersistedUiAtoms,
  sessionTipRedirectAtom,
} from "@/stores/ui";
import { DemoModeBanner } from "./components/demo-mode-banner";
import { DemoTourChip } from "./components/demo-tour-chip";
import { installDemoDesktopBridge, uninstallDemoDesktopBridge } from "./desktop-bridge";
import {
  clearDemoNotice,
  DEMO_DEFAULT_LANDING_ROUTE,
  getDemoModeSnapshot,
  getDemoNavigate,
  isDemoRoutePath,
  registerDemoRuntimeHooks,
  setDemoModeSnapshotInternal,
  stripDemoUrlParam,
  type DemoEntryContext,
  type EnterDemoModeOptions,
  type ExitDemoModeOptions,
  type ResetDemoModeOptions,
} from "./flag";
import { DemoGatewayClient } from "./gateway-client";
import { DemoKanbanEventBus } from "./kanban-events";
import { createDemoTransportHooks } from "./rest-router";
import {
  installDemoStorageSandbox,
  resetDemoStorageSandbox,
  uninstallDemoStorageSandbox,
} from "./storage-sandbox";
import { DemoStore } from "./store";

interface ActiveDemoInstance {
  store: DemoStore;
  gatewayClient: DemoGatewayClient;
  kanbanBus: DemoKanbanEventBus;
  queryClient: QueryClient;
  disposeExtension: () => void;
}

let activeInstance: ActiveDemoInstance | null = null;

function createDemoQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: false,
        networkMode: "always",
      },
      mutations: {
        networkMode: "always",
      },
    },
  });
}

function resetTransientJotaiAtoms(): void {
  const jotai = getDefaultStore();
  jotai.set(chatRuntimeBySessionAtom, {});
  jotai.set(activeArtifactSelectionAtom, null);
  jotai.set(groupRoomSummariesAtom, {});
  jotai.set(groupRoomsSnapshotAtom, undefined);
  jotai.set(sessionTipRedirectAtom, {});
  jotai.set(stoppingTurnsAtom, {});
  jotai.set(subagentsBySessionAtom, {});
  jotai.set(cliDelegationsBySessionAtom, {});
  jotai.set(btwBySessionKeyAtom, {});
}

function dispatchRuntimeChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("hermes-runtime-changed"));
  }
}

function resolveDefaultReturnPath(): string {
  if (typeof window === "undefined") return "/";
  const hash = window.location.hash;
  if (hash && hash.startsWith("#/")) {
    const raw = hash.slice(1);
    const cleaned = raw.replace(/([?&])demo=(?:1|true)(?:&|$)/, "$1").replace(/[?&]$/, "");
    return cleaned || "/";
  }
  const pathname = window.location.pathname || "/";
  const params = new URLSearchParams(window.location.search || "");
  params.delete("demo");
  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

function rollbackDemoSandbox(partial: Partial<ActiveDemoInstance> | null): void {
  clearDemoNotice();
  partial?.disposeExtension?.();
  partial?.gatewayClient?.close();
  partial?.kanbanBus?.clear();
  partial?.queryClient?.clear();
  activeInstance = null;

  const jotai = getDefaultStore();
  uninstallDemoDesktopBridge();
  uninstallDemoStorageSandbox();
  resetSoulStoresForTests();
  exitDemoUiStore(() => {
    resetTransientJotaiAtoms();
    __resetOnboardingStateCacheForTests();
    hydratePersistedUiAtoms(jotai);
    hydratePersistedChatAtoms(jotai);
  });
  __resetOnboardingStateCacheForTests();

  registerDemoRuntimeHooks(null);
  setDemoQueryClient(null);
  setDemoModeSnapshotInternal({
    active: false,
    entering: false,
    exitingTargetPath: null,
    entryContext: null,
    tourOpen: true,
    activeProfile: "default",
    notice: null,
  });
  dispatchRuntimeChanged();
}

function mountDemoInstance(entryContext: DemoEntryContext, resetEpoch: number): ActiveDemoInstance {
  const store = new DemoStore();
  const kanbanBus = new DemoKanbanEventBus();
  const gatewayClient = new DemoGatewayClient(store);
  const transport = createDemoTransportHooks(store, kanbanBus);
  const queryClient = createDemoQueryClient();
  let disposeExtension: (() => void) | undefined;

  try {
    // Pause and close any live GatewayClient BEFORE switching hooks so the live
    // socket never keeps reconnecting in the background while Demo Mode is active.
    suspendLiveGatewayForDemo();
    installDemoDesktopBridge(store);
    resetSoulStoresForTests();
    enterDemoUiStore(store.uiStoreSeedKv, store.turnStats, "default");
    __resetOnboardingStateCacheForTests();

    registerDemoRuntimeHooks({
      transport,
      gatewayClient,
      kanbanEvents: kanbanBus.open,
      resolveArtifactFileUrl: (slug, version, path) =>
        store.getArtifactDataUrl(slug, version, path) ?? "",
    });
    setDemoQueryClient(queryClient);

    disposeExtension = registerWorkbenchExtension({
      id: "hermes-demo-mode",
      bannerSlots: [
        { id: "demo-mode-banner", render: () => createElement(DemoModeBanner) },
        { id: "demo-tour-chip", render: () => createElement(DemoTourChip) },
      ],
    });

    const jotai = getDefaultStore();
    resetTransientJotaiAtoms();
    hydratePersistedUiAtoms(jotai);
    hydratePersistedChatAtoms(jotai);
    jotai.set(activeProfileAtom, "default");
    jotai.set(activeSessionIdAtom, "demo-dev-feature");
    jotai.set(gwSessionIdAtom, "demo-dev-feature");
    jotai.set(activeArtifactSelectionAtom, {
      slug: "desktop-export-preview",
      profile: "default",
      sessionId: "demo-dev-feature",
      version: 2,
      view: "preview",
    });

    const defaultTourOpen =
      typeof window === "undefined" || window.innerWidth <= 0 ? true : window.innerWidth > 1200;

    setDemoModeSnapshotInternal({
      active: true,
      entering: false,
      exitingTargetPath: null,
      resetEpoch,
      entryContext,
      tourOpen: defaultTourOpen,
      activeProfile: "default",
      notice: null,
    });

    dispatchRuntimeChanged();

    return {
      store,
      gatewayClient,
      kanbanBus,
      queryClient,
      disposeExtension,
    };
  } catch (error) {
    rollbackDemoSandbox({ store, gatewayClient, kanbanBus, queryClient, disposeExtension });
    throw error;
  }
}

export async function enterDemoRuntime(options: EnterDemoModeOptions = {}): Promise<void> {
  if (activeInstance) return;

  const returnPath = options.returnPath || resolveDefaultReturnPath();
  const entryContext: DemoEntryContext = {
    returnPath,
    enteredFromGuide: options.enteredFromGuide ?? returnPath.startsWith("/guide"),
    hadConfiguredModel: options.hadConfiguredModel ?? true,
  };

  try {
    installDemoStorageSandbox();
    const nextEpoch = getDemoModeSnapshot().resetEpoch + 1;
    activeInstance = mountDemoInstance(entryContext, nextEpoch);

    const navigate = options.navigate ?? getDemoNavigate();
    navigate?.(options.initialRoute ?? DEMO_DEFAULT_LANDING_ROUTE, { replace: true });
  } catch (error) {
    if (!activeInstance) {
      rollbackDemoSandbox(null);
    }
    throw error;
  }
}

export async function resetDemoRuntime(options: ResetDemoModeOptions = {}): Promise<void> {
  const prev = activeInstance;
  const entryContext = getDemoModeSnapshot().entryContext ?? {
    returnPath: "/",
    enteredFromGuide: false,
    hadConfiguredModel: true,
  };

  clearDemoNotice();
  if (prev) {
    prev.disposeExtension();
    prev.gatewayClient.close();
    prev.kanbanBus.clear();
    prev.queryClient.clear();
  }
  resetDemoStorageSandbox();

  const nextEpoch = getDemoModeSnapshot().resetEpoch + 1;
  activeInstance = mountDemoInstance(entryContext, nextEpoch);

  const navigate = options.navigate ?? getDemoNavigate();
  navigate?.(DEMO_DEFAULT_LANDING_ROUTE, { replace: true });
}

export async function exitDemoRuntime(options: ExitDemoModeOptions = {}): Promise<void> {
  const snapshot = getDemoModeSnapshot();
  const rawTarget = options.targetPath ?? snapshot.entryContext?.returnPath ?? "/";
  const targetPath = isDemoRoutePath(rawTarget.split("?")[0] ?? "") ? "/" : rawTarget;
  const prev = activeInstance;
  activeInstance = null;

  // 1. Strip `?demo=1` from window.location.search/hash (covers HashRouter in Tauri too)
  //    and schedule navigation AWAY from `/tasks/demo-*` BEFORE flipping `active: false`.
  //    Because React Router v7 wraps `navigate()` in `startTransition()` (TransitionLane)
  //    while `useSyncExternalStore` commits on SyncLane, we also stamp `exitingTargetPath`
  //    so `DemoModeRouterHost` holds off mounting `<App key="live">` until the router has
  //    actually committed the non-demo route.
  clearDemoNotice();
  stripDemoUrlParam();
  const navigate = options.navigate ?? getDemoNavigate();
  navigate?.(targetPath, { replace: true });

  // 2. Tear down demo extension/socket/bus while keeping hooks active until restoration completes.
  if (prev) {
    prev.disposeExtension();
    prev.gatewayClient.close();
    prev.kanbanBus.clear();
  }

  // 3. Restore real bridge, storage, soul & ui-store (suppressing persistence while rehydrating).
  uninstallDemoDesktopBridge();
  uninstallDemoStorageSandbox();
  resetSoulStoresForTests();

  const jotai = getDefaultStore();
  exitDemoUiStore(() => {
    resetTransientJotaiAtoms();
    __resetOnboardingStateCacheForTests();
    hydratePersistedUiAtoms(jotai);
    hydratePersistedChatAtoms(jotai);
  });
  __resetOnboardingStateCacheForTests();

  // 4. Finally release demo hooks, clear demo QueryClient, and flip `active: false` with
  //    `exitingTargetPath` armed until `DemoModeRouterHost` confirms route commit.
  registerDemoRuntimeHooks(null);
  setDemoQueryClient(null);
  prev?.queryClient.clear();

  setDemoModeSnapshotInternal({
    active: false,
    entering: false,
    exitingTargetPath: targetPath,
    entryContext: null,
    tourOpen: true,
    activeProfile: "default",
    notice: null,
  });

  dispatchRuntimeChanged();
}

/** Inspection helper for tests verifying live DemoStore mutations & resets. */
export function getActiveDemoStoreForTests(): DemoStore | null {
  return activeInstance?.store ?? null;
}
