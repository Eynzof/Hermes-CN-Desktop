import type {
  CodingAgentsCheckResult,
  EnvironmentCheckResult,
  ImOnboardingApplyResult,
  ImOnboardingStateInput,
  ImOnboardingStateResult,
  LocalSubscriptionPresenceResult,
  RuntimeInfo,
  YoloModeStatus,
} from "@hermes/protocol";
import { sha256Digest } from "@/lib/sha256-fallback";
import type { BackgroundServiceSnapshot } from "@/lib/runtime-background";
import { emitDemoNotice } from "./flag";
import { DEMO_WORKSPACE_ROOT } from "./fixtures/media";
import type { DemoStore } from "./store";

type DesktopBridge = NonNullable<Window["hermesDesktop"]>;

let savedBridge: Window["hermesDesktop"] | undefined;
let bridgeInstalled = false;

const DEMO_READONLY_MESSAGE = "演示模式仅作离线预览，退出后即可操作本机文件、终端或真实账号。";

function demoRevision(content: string): string {
  const digest = sha256Digest(new TextEncoder().encode(content));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}

function notifyReadOnly(detail?: string): void {
  emitDemoNotice(detail ?? DEMO_READONLY_MESSAGE, {
    actionLabel: "退出演示",
  });
}

function buildImState(store: DemoStore, input: ImOnboardingStateInput): ImOnboardingStateResult {
  const platform = input.platform;
  const info = store.messagingPlatforms.find((p) => p.id === platform);
  const configured: ImOnboardingStateResult["configured"] = {};
  for (const envVar of info?.env_vars ?? []) {
    configured[envVar.key] = {
      isSet: Boolean(envVar.is_set),
      redactedValue: envVar.redacted_value ?? null,
    };
  }
  if (platform === "feishu") {
    configured.FEISHU_ALLOW_ALL_USERS = {
      isSet: store.imFeishuAllowAllUsers,
      value: store.imFeishuAllowAllUsers ? "true" : "false",
      redactedValue: store.imFeishuAllowAllUsers ? "true" : "false",
    };
    configured.FEISHU_ALLOWED_USERS = {
      isSet: store.imFeishuAllowedUsers.trim().length > 0,
      value: store.imFeishuAllowedUsers || undefined,
      redactedValue: store.imFeishuAllowedUsers.trim() || null,
    };
  }
  return {
    platform,
    currentProfile: store.activeProfile,
    hermesHome: "/demo/.hermes",
    envPath: "/demo/.hermes/.env",
    configured,
    feishuGroupPolicy: platform === "feishu" ? store.imFeishuGroupPolicy : null,
    dingtalkOpenToAll: false,
    openToAll: false,
    wecomGroupPolicy: "pairing",
    qqGroupPolicy: "pairing",
  };
}

export function createDemoDesktopBridge(
  store: DemoStore,
  realBridge?: DesktopBridge,
): DesktopBridge {
  const passZoom = realBridge?.setUiZoom?.bind(realBridge);
  const nowIso = new Date(store.createdAtMs).toISOString();

  return {
    windowType: realBridge?.windowType ?? "tauri",
    request: async () => ({
      ok: false,
      status: 503,
      statusText: "Demo Mode",
      headers: {},
      body: JSON.stringify({ error: "demo_mode_ipc_blocked" }),
    }),
    externalRequest: async () => {
      throw new Error("演示模式已拦截外部网络请求");
    },
    // Artifact preview sandbox: returning undefined/rejecting or omitting causes
    // PageRenderer to use pure-memory `<iframe srcDoc>` with live theme sync.
    artifactSandboxInfo: undefined,
    externalMemory: undefined,
    mcpDiscovery: undefined,
    softwareUpdateSnapshot: undefined,
    onSoftwareUpdateState: undefined,
    onNotificationActivated: () => () => undefined,
    onTrayNavigate: () => () => undefined,
    onQuitConfirmRequested: () => () => undefined,
    onBackgroundSettingsChanged: () => () => undefined,
    onAutostartChanged: () => () => undefined,
    onFileDrop: () => () => undefined,
    onPreviewFileChanged: () => () => undefined,
    onSystemResume: () => () => undefined,
    onMainWindowShown: () => () => undefined,
    consumePendingTrayRoute: () => null,
    takePendingTrayRoute: async () => null,
    backgroundNotifyNetworkOnline: async () => true,

    // Memory (in-memory only!)
    readMemory: async () => JSON.parse(JSON.stringify(store.memoryInfo)),
    addMemoryEntry: async (content: string) => {
      const clean = content.trim();
      if (!clean) return { success: false, error: "记忆内容不能为空" };
      store.memoryInfo.memory.entries.push({
        index: store.memoryInfo.memory.entries.length,
        content: clean,
      });
      store.syncMemoryMetadata();
      return { success: true };
    },
    updateMemoryEntry: async (index: number, content: string) => {
      const entry = store.memoryInfo.memory.entries[index];
      if (!entry) return { success: false, error: "找不到该记忆条目" };
      entry.content = content.trim();
      store.syncMemoryMetadata();
      return { success: true };
    },
    removeMemoryEntry: async (index: number) => {
      if (index < 0 || index >= store.memoryInfo.memory.entries.length) return false;
      store.memoryInfo.memory.entries.splice(index, 1);
      store.memoryInfo.memory.entries = store.memoryInfo.memory.entries.map((item, idx) => ({
        index: idx,
        content: item.content,
      }));
      store.syncMemoryMetadata();
      return true;
    },
    writeUserProfile: async (content: string) => {
      store.memoryInfo.user.content = content;
      store.memoryInfo.user.charCount = content.length;
      store.memoryInfo.user.lastModified = Date.now();
      return { success: true };
    },

    // Soul version/preset store (H238)
    soulStoreRead: async ({ profile, name }) =>
      store.soulStoreFiles.get(`${profile}/${name}`) ?? null,
    soulStoreWrite: async ({ profile, name, content }) => {
      store.soulStoreFiles.set(`${profile}/${name}`, content);
      return true;
    },
    soulStoreRemove: async ({ profile, name }) => {
      store.soulStoreFiles.delete(`${profile}/${name}`);
      return true;
    },

    // Group chat watchdog
    managedGatewayStatus: async () => ({ phase: "running" }),
    startManagedGateway: async () => ({ handled: true }),

    // IM onboarding preview
    imOnboardingState: async (input) => buildImState(store, input),
    imOnboardingBegin: async (input) => {
      notifyReadOnly("演示模式不会扫码绑定真实消息账号，退出演示后即可连接飞书或微信。");
      return {
        flowId: "demo-readonly",
        platform: input.platform,
        status: "cancelled",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 60_000,
        message: "演示模式仅作预览，退出演示后可绑定真实账号。",
      };
    },
    imOnboardingPoll: async (input) => ({
      flowId: input.flowId,
      platform: input.platform,
      status: "cancelled",
      intervalSeconds: 5,
      expiresAtMs: Date.now(),
      message: "演示模式不执行真实轮询。",
    }),
    imOnboardingApply: async (input) => {
      const settings = input.settings ?? {};
      const written: ImOnboardingApplyResult["written"] = {};
      if (input.platform === "feishu") {
        if (typeof settings.FEISHU_ALLOW_ALL_USERS === "string") {
          store.imFeishuAllowAllUsers = settings.FEISHU_ALLOW_ALL_USERS.trim().toLowerCase() === "true";
          written.FEISHU_ALLOW_ALL_USERS = {
            isSet: store.imFeishuAllowAllUsers,
            value: store.imFeishuAllowAllUsers ? "true" : "false",
            redactedValue: store.imFeishuAllowAllUsers ? "true" : "false",
          };
        }
        if (typeof settings.FEISHU_ALLOWED_USERS === "string") {
          store.imFeishuAllowedUsers = settings.FEISHU_ALLOWED_USERS.trim();
          written.FEISHU_ALLOWED_USERS = {
            isSet: store.imFeishuAllowedUsers.length > 0,
            value: store.imFeishuAllowedUsers || undefined,
            redactedValue: store.imFeishuAllowedUsers || null,
          };
        }
        if (typeof settings.FEISHU_GROUP_POLICY === "string" && settings.FEISHU_GROUP_POLICY.trim()) {
          store.imFeishuGroupPolicy = settings.FEISHU_GROUP_POLICY.trim();
          written.FEISHU_GROUP_POLICY = {
            isSet: true,
            value: store.imFeishuGroupPolicy,
            redactedValue: store.imFeishuGroupPolicy,
          };
        }
      }
      return {
        ok: true,
        platform: input.platform,
        currentProfile: store.activeProfile,
        envPath: "/demo/.hermes/.env",
        written,
        restart: {
          requested: Boolean(input.restartGateway),
          ok: true,
          message: "演示网关已模拟重启，飞书访问策略与群聊开关已在沙箱中生效。",
        },
      };
    },

    // Media & virtual workspace files
    readAttachmentDataUrl: async (path: string) => {
      const found = store.mediaFiles.get(path);
      if (found) return found;
      throw new Error("演示媒体文件不存在");
    },
    registerWorkspacePreviewRoot: async () => ({ baseUrl: "https://demo.invalid", nonce: "demo" }),
    readWorkspaceFile: async ({ path }) => {
      const resolved = store.resolveWorkspaceFile(path);
      if (!resolved) {
        return {
          text: `// 演示工作区未找到文件：${path}\n`,
          byteSize: 40,
          binary: false,
          truncated: false,
        };
      }
      return {
        sha256: demoRevision(resolved.content),
        text: resolved.content,
        byteSize: resolved.content.length,
        binary: false,
        truncated: false,
      };
    },
    writeWorkspaceFile: async ({ path, content, expectedSha256 }) => {
      const source = store.resolveWorkspaceFile(path);
      if (!source || demoRevision(source.content) !== expectedSha256) {
        throw Object.assign(new Error("文件已在磁盘上发生变化"), { code: "preview_conflict" });
      }
      const rel = path.startsWith(DEMO_WORKSPACE_ROOT)
        ? path.slice(DEMO_WORKSPACE_ROOT.length).replace(/^\/+/, "")
        : path.replace(/^\/+/, "");
      store.workspaceFiles.set(rel, content);
      return { path: `${DEMO_WORKSPACE_ROOT}/${rel}`, sha256: demoRevision(content) };
    },
    watchPreviewFile: async () => ({ watchId: "demo-watch-1" }),
    stopPreviewFileWatch: async () => true,

    // Virtual Git review pane
    git: {
      review: {
        list: async () => ({
          files: JSON.parse(JSON.stringify(store.gitReviewFiles)),
          base: "origin/main",
          isRepo: true,
        }),
        diff: async ({ filePath }) => store.gitDiffs[filePath] ?? "",
        stage: async ({ filePath }) => {
          for (const file of store.gitReviewFiles) {
            if (!filePath || file.path === filePath) file.staged = true;
          }
          return { ok: true };
        },
        unstage: async ({ filePath }) => {
          for (const file of store.gitReviewFiles) {
            if (!filePath || file.path === filePath) file.staged = false;
          }
          return { ok: true };
        },
        revert: async () => {
          notifyReadOnly("演示模式不会还原真实 Git 仓库改动。");
          return { ok: false };
        },
        revParse: async () => "d904fb46demo",
        commit: async () => {
          notifyReadOnly("演示模式不会执行真实 Git 提交或推送。");
          return { ok: false };
        },
        commitContext: async () => ({
          diff: Object.values(store.gitDiffs).join("\n"),
          recent: "d904fb46 feat(desktop): H241 navigation IA overhaul",
        }),
        push: async () => {
          notifyReadOnly("演示模式不会推送代码到远程仓库。");
          return { ok: false };
        },
        shipInfo: async () => ({ ghReady: false, pr: null }),
        createPr: async () => {
          notifyReadOnly("演示模式不会创建真实 Pull Request。");
          throw new Error("演示模式仅作预览");
        },
      },
      worktree: {
        list: async () => [
          {
            path: DEMO_WORKSPACE_ROOT,
            branch: "feat/shortcut-export-redact",
            isMain: true,
            detached: false,
            locked: false,
          },
        ],
        add: async () => {
          notifyReadOnly("演示模式不会创建真实 Git Worktree。");
          throw new Error("演示模式仅作预览");
        },
        remove: async () => {
          notifyReadOnly("演示模式不会移除真实 Git Worktree。");
          throw new Error("演示模式仅作预览");
        },
      },
      branch: {
        list: async () => [
          { name: "feat/shortcut-export-redact", checkedOut: true, isDefault: false, worktreePath: DEMO_WORKSPACE_ROOT },
          { name: "main", checkedOut: false, isDefault: true, worktreePath: null },
        ],
        switch: async ({ branch }) => ({ branch }),
      },
      repoStatus: async () => ({
        branch: "feat/shortcut-export-redact",
        defaultBranch: "main",
        detached: false,
        ahead: 1,
        behind: 0,
        staged: store.gitReviewFiles.filter((f) => f.staged).length,
        unstaged: store.gitReviewFiles.filter((f) => !f.staged).length,
        untracked: 0,
        conflicted: 0,
        changed: store.gitReviewFiles.length,
        added: 82,
        removed: 8,
      }),
    },

    // Terminal (safe simulated notice — never spawns real PTY!)
    terminalStart: async () => {
      notifyReadOnly("演示模式不拉起本机终端进程，退出演示后可直接使用内置终端。");
      throw new Error("演示模式已禁用真实本地终端");
    },
    terminalOpenExternal: async () => {
      notifyReadOnly("演示模式不打开系统终端。");
      return { ok: false, terminal: "demo", cwd: DEMO_WORKSPACE_ROOT, command: "" };
    },
    onTerminalOutput: () => () => undefined,

    // Silent OS notifications & green system snapshots
    desktopNotify: async () => ({
      delivered: false,
      focused: true,
      attentionRequested: false,
    }),
    getYoloMode: async (): Promise<YoloModeStatus> => ({
      enabled: false,
      effective: false,
    }),
    setYoloMode: async () => {
      notifyReadOnly("演示模式不会更改安全审批策略。");
      return {
        ok: false,
        enabled: false,
        effective: false,
        restarted: false,
        error: "演示模式只读预览",
      };
    },
    environmentCheck: async (): Promise<EnvironmentCheckResult> => ({
      platform: "macos",
      checks: [],
      ok: true,
    } as unknown as EnvironmentCheckResult),
    codingAgentsCheck: async (): Promise<CodingAgentsCheckResult> => ({
      agents: [],
    } as unknown as CodingAgentsCheckResult),
    localSubscriptionsDiscover: async (): Promise<LocalSubscriptionPresenceResult> => ({
      providers: [],
    } as unknown as LocalSubscriptionPresenceResult),
    getRuntimeInfo: async (): Promise<RuntimeInfo> => ({
      installed: true,
      running: true,
      runtimeVersion: "1.0.10-demo",
      kernelVersion: "1.0.10-demo",
      hermesHome: "/demo/.hermes",
      installedAt: nowIso,
    } as unknown as RuntimeInfo),
    backgroundStatus: async (): Promise<BackgroundServiceSnapshot> => ({
      settings: {
        closeBehavior: "keep-background",
        preventAppNap: true,
        preventSleepDuringWork: true,
        preventSleepOnAcGateway: false,
        wakeReconnectEnabled: true,
        confirmBeforeQuit: true,
      },
      dashboard: {
        connectionMode: "managed",
        running: true,
        ownsProcess: true,
        apiBaseUrl: "http://127.0.0.1:9120",
        port: 9120,
        pid: 40960,
        kernelVersion: "1.0.10-demo",
        autoRestartCount: 0,
        supervisorPaused: false,
        lastError: null,
      },
      gateway: {
        running: true,
        state: "running",
        watchdogPhase: "running",
        pid: 40961,
        restarting: false,
        platforms: [
          { id: "feishu", state: "connected", errorCode: null, errorMessage: null },
          { id: "weixin", state: "connected", errorCode: null, errorMessage: null },
        ],
        activeSessions: store.sessions.size,
        activeAgents: 3,
        lastStatusAtMs: Date.now(),
        lastWakeAtMs: null,
        lastWakeReason: null,
      },
      sleepGuard: {
        appNapGuarded: true,
        idleSleepPrevented: false,
        activeWorkLeases: 0,
        externalActiveTasks: 0,
        acGatewayActive: true,
        onAcPower: true,
        activeReasons: [],
      },
      autostart: { enabled: true },
      activeTurns: 0,
      activities: [],
      trayAvailable: true,
    }),
    autostartStatus: async () => ({ enabled: true }),

    // Read-only OS / lifecycle guards
    pickFiles: async () => {
      notifyReadOnly();
      return { canceled: true, paths: [] };
    },
    pickDirectory: async () => {
      notifyReadOnly();
      return { canceled: true, paths: [] };
    },
    createWorkspaceProject: async () => {
      notifyReadOnly();
      return { canceled: true, paths: [] };
    },
    openWorkspacePath: async () => {
      notifyReadOnly();
      return { ok: false, status: 403, statusText: "Demo", headers: {}, body: "" };
    },
    revealInFileManager: async () => {
      notifyReadOnly();
    },
    openExternalUrl: async () => {
      notifyReadOnly("演示模式不会打开外部链接。");
      return { ok: true, message: "演示模式已拦截外部链接" };
    },
    openArtifactInBrowser: async () => {
      notifyReadOnly("演示模式仅在应用内预览产物，不打开外部浏览器。");
    },
    saveArtifactExport: async () => {
      notifyReadOnly("演示模式不写入本机磁盘文件。");
      return null;
    },
    saveDownloadFile: async () => {
      notifyReadOnly("演示模式不保存文件到本机磁盘。");
      return { ok: false, canceled: true, bytes: 0 };
    },
    switchProfile: async () => {
      notifyReadOnly("演示模式不切换真实档案，请退出演示后操作。");
      return { ok: false, error: "演示模式只读预览" };
    },
    startManagedRuntime: async () => {
      notifyReadOnly("演示模式不启停真实本地内核。");
      return { ok: false, backendReady: true, guideState: "completed" } as never;
    },
    stopManagedRuntime: async () => {
      notifyReadOnly("演示模式不启停真实本地内核。");
      return { ok: false, backendReady: true, guideState: "completed" } as never;
    },
    restartManagedRuntime: async () => {
      notifyReadOnly("演示模式不重启真实本地内核。");
      return { ok: false, backendReady: true, guideState: "completed" } as never;
    },
    setGuideState: async () => ({
      ok: true,
      backendReady: true,
      guideState: "completed",
    } as never),

    // Safe visual zoom pass-through
    ...(passZoom ? { setUiZoom: passZoom } : {}),
  };
}

export function installDemoDesktopBridge(store: DemoStore): void {
  if (typeof window === "undefined") return;
  if (!bridgeInstalled) {
    savedBridge = window.hermesDesktop;
    bridgeInstalled = true;
  }
  window.hermesDesktop = createDemoDesktopBridge(store, savedBridge);
}

export function uninstallDemoDesktopBridge(): void {
  if (typeof window === "undefined" || !bridgeInstalled) return;
  window.hermesDesktop = savedBridge;
  savedBridge = undefined;
  bridgeInstalled = false;
}
