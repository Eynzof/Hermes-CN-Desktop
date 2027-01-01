import type {
  ConnectionConfigView,
  EnvironmentCheckResult,
  ImOnboardingApplyInput,
  ImOnboardingApplyResult,
  ImOnboardingStateInput,
  ImOnboardingStateResult,
  RuntimeInfo,
} from "@hermes/protocol";
import type { ComputerUseDriverInfo } from "@/lib/computer-use";
import type {
  NetworkProxyConfig,
  NetworkProxyStatus,
  NetworkProxyTarget,
  NetworkProxyTestResult,
} from "@/lib/tauri-bridge";
import type { DemoStore } from "./store";

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function redactMask(raw: string): string {
  const clean = raw.trim();
  if (clean.length <= 8) return "demo-****";
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

function ensureImSettings(store: DemoStore, platform: string) {
  let entry = store.v111.imPlatformSettings[platform];
  if (!entry) {
    entry = {
      groupPolicy: "pairing",
      allowAllUsers: false,
      allowedUsers: "",
      openToAll: false,
      dmPolicy: "pairing",
    };
    store.v111.imPlatformSettings[platform] = entry;
  }
  return entry;
}

const IM_ENV_PREFIX: Readonly<Record<string, string>> = {
  feishu: "FEISHU",
  weixin: "WEIXIN",
  dingtalk: "DINGTALK",
  wecom: "WECOM",
  qqbot: "QQ",
  telegram: "TELEGRAM",
};

export function buildDemoImState(
  store: DemoStore,
  input: ImOnboardingStateInput,
): ImOnboardingStateResult {
  const platform = input.platform;
  const platformKey: string = platform;
  const info = store.messagingPlatforms.find((p) => p.id === platformKey);
  const prefs = ensureImSettings(store, platformKey);
  const configured: ImOnboardingStateResult["configured"] = {};
  for (const envVar of info?.env_vars ?? []) {
    const plainValue =
      typeof (envVar as Record<string, unknown>).value === "string"
        ? String((envVar as Record<string, unknown>).value)
        : undefined;
    configured[envVar.key] = {
      isSet: Boolean(envVar.is_set),
      redactedValue: envVar.redacted_value ?? null,
      ...(plainValue !== undefined ? { value: plainValue } : {}),
    };
  }
  const prefix = IM_ENV_PREFIX[platformKey] ?? platformKey.toUpperCase();
  if (platformKey === "feishu") {
    if (store.envVars.FEISHU_ALLOW_ALL_USERS && !store.envVars.FEISHU_ALLOW_ALL_USERS.is_set) {
      store.imFeishuAllowAllUsers = false;
    }
    if (store.envVars.FEISHU_ALLOWED_USERS && !store.envVars.FEISHU_ALLOWED_USERS.is_set) {
      store.imFeishuAllowedUsers = "";
    }
    if (store.envVars.FEISHU_GROUP_POLICY && !store.envVars.FEISHU_GROUP_POLICY.is_set) {
      store.imFeishuGroupPolicy = "disabled";
    }
    prefs.allowAllUsers = store.imFeishuAllowAllUsers;
    prefs.allowedUsers = store.imFeishuAllowedUsers;
    prefs.groupPolicy = store.imFeishuGroupPolicy;
  }
  configured[`${prefix}_ALLOW_ALL_USERS`] = {
    isSet: prefs.allowAllUsers,
    value: prefs.allowAllUsers ? "true" : "false",
    redactedValue: prefs.allowAllUsers ? "true" : "false",
  };
  configured[`${prefix}_ALLOWED_USERS`] = {
    isSet: prefs.allowedUsers.trim().length > 0,
    value: prefs.allowedUsers || undefined,
    redactedValue: prefs.allowedUsers.trim() || null,
  };
  return {
    platform,
    currentProfile: store.activeProfile,
    hermesHome: "/demo/.hermes",
    envPath: "/demo/.hermes/.env",
    configured,
    feishuGroupPolicy: platform === "feishu" ? prefs.groupPolicy : null,
    dingtalkOpenToAll: platform === "dingtalk" ? prefs.openToAll : false,
    openToAll: prefs.openToAll,
    wecomGroupPolicy: platform === "wecom" ? prefs.groupPolicy : "pairing",
    qqGroupPolicy: platform === "qqbot" ? prefs.groupPolicy : "pairing",
  };
}

export function applyDemoImOnboarding(
  store: DemoStore,
  input: ImOnboardingApplyInput,
): ImOnboardingApplyResult {
  const settings = input.settings ?? {};
  const manual = input.manualCredentials ?? {};
  const written: ImOnboardingApplyResult["written"] = {};
  const platform = input.platform;
  const prefs = ensureImSettings(store, platform);
  const info = store.messagingPlatforms.find((p) => p.id === platform);

  const setPlatformField = (key: string, rawVal: string | undefined, isSecret = false) => {
    if (typeof rawVal !== "string") return;
    const clean = rawVal.trim();
    const redacted = clean ? (isSecret ? redactMask(clean) : clean) : null;
    written[key] = {
      isSet: clean.length > 0,
      value: isSecret ? undefined : clean || undefined,
      redactedValue: redacted,
    };
    if (info) {
      const field = info.env_vars.find((v) => v.key === key);
      if (field) {
        field.is_set = clean.length > 0;
        field.redacted_value = redacted;
      }
    }
  };

  const platformKey: string = platform;
  if (platformKey === "feishu") {
    setPlatformField("FEISHU_APP_ID", manual.appId, false);
    setPlatformField("FEISHU_APP_SECRET", manual.appSecret, true);
  } else if (platformKey === "weixin") {
    setPlatformField("WEIXIN_ACCOUNT_ID", manual.accountId, false);
    setPlatformField("WEIXIN_TOKEN", manual.token, true);
  } else if (platformKey === "dingtalk") {
    setPlatformField("DINGTALK_CLIENT_ID", manual.clientId ?? manual.appId, false);
    setPlatformField("DINGTALK_CLIENT_SECRET", manual.clientSecret ?? manual.appSecret, true);
  } else if (platformKey === "wecom") {
    setPlatformField("WECOM_BOT_ID", manual.botId ?? manual.appId, false);
    setPlatformField("WECOM_SECRET", manual.botSecret ?? manual.appSecret, true);
  } else if (platformKey === "qqbot") {
    setPlatformField("QQ_APP_ID", manual.appId, false);
    setPlatformField("QQ_CLIENT_SECRET", manual.appSecret ?? manual.clientSecret, true);
  } else if (platformKey === "telegram") {
    setPlatformField("TELEGRAM_BOT_TOKEN", manual.token, true);
  }

  for (const [key, val] of Object.entries(settings)) {
    const clean = String(val ?? "").trim();
    if (key.endsWith("_ALLOW_ALL_USERS")) {
      const boolVal = clean.toLowerCase() === "true";
      prefs.allowAllUsers = boolVal;
      prefs.openToAll = boolVal;
      if (platform === "feishu") store.imFeishuAllowAllUsers = boolVal;
      written[key] = { isSet: boolVal, value: boolVal ? "true" : "false", redactedValue: boolVal ? "true" : "false" };
    } else if (key.endsWith("_ALLOWED_USERS")) {
      prefs.allowedUsers = clean;
      if (platform === "feishu") store.imFeishuAllowedUsers = clean;
      written[key] = { isSet: clean.length > 0, value: clean || undefined, redactedValue: clean || null };
    } else if (key.endsWith("_GROUP_POLICY") && clean) {
      prefs.groupPolicy = clean;
      if (platform === "feishu") store.imFeishuGroupPolicy = clean;
      written[key] = { isSet: true, value: clean, redactedValue: clean };
    } else if (key.endsWith("_DM_POLICY") && clean) {
      prefs.dmPolicy = clean;
      prefs.openToAll = clean === "open";
      written[key] = { isSet: true, value: clean, redactedValue: clean };
    } else {
      setPlatformField(key, clean, /secret|token/i.test(key));
    }
  }

  if (info && Object.keys(manual).some((k) => Boolean((manual as Record<string, unknown>)[k]))) {
    info.enabled = true;
    info.configured = true;
    info.state = "connected";
    info.updated_at = new Date().toISOString();
  }

  return {
    ok: true,
    platform,
    currentProfile: store.activeProfile,
    envPath: "/demo/.hermes/.env",
    written,
    restart: {
      requested: Boolean(input.restartGateway),
      ok: true,
      message: `${info?.name ?? platform} 演示配置与访问策略已在沙箱中生效。`,
    },
  };
}

export function createDemoV111BridgeHelpers(
  store: DemoStore,
  nowIso: string,
  notifyReadOnly: (detail?: string) => void,
) {
  return {
    getConnectionConfig: async (): Promise<ConnectionConfigView> => ({
      mode: "managed",
      localUrl: "http://127.0.0.1:9120",
      remoteUrl: "",
      remoteTokenSet: false,
      remoteAuthMode: "token",
      remoteSessionSet: false,
      envOverride: false,
      effectiveMode: "managed",
    }),
    proxyGetStatus: async (): Promise<NetworkProxyStatus> =>
      cloneJson(store.v111.networkProxyStatus),
    proxyTestDraft: async (input: {
      config: NetworkProxyConfig;
      target: NetworkProxyTarget;
    }): Promise<NetworkProxyTestResult> => ({
      target: input.target,
      status: "ok",
      elapsedMs: input.target === "xai" ? 112 : 68,
      route: input.config.mode === "direct" ? "direct" : "proxy",
      httpStatus: 200,
    }),
    proxySaveConfig: async (input: {
      config: NetworkProxyConfig;
      restartGateway?: boolean;
    }): Promise<NetworkProxyStatus> => {
      const nextVersion = store.v111.networkProxyStatus.savedVersion + 1;
      const restarted = Boolean(input.restartGateway);
      store.v111.networkProxyStatus = {
        ...store.v111.networkProxyStatus,
        config: cloneJson(input.config),
        savedVersion: nextVersion,
        desktopVersion: nextVersion,
        gatewayVersion: restarted ? nextVersion : store.v111.networkProxyStatus.gatewayVersion,
        gatewayRestartRequired: !restarted,
        gatewayError: null,
      };
      store.v111.coreNetworkProxyStatus = {
        ...store.v111.coreNetworkProxyStatus,
        mode: input.config.mode,
        effectiveScheme:
          input.config.mode === "manual"
            ? input.config.manual.scheme
            : input.config.mode === "system"
              ? "http"
              : null,
      };
      return cloneJson(store.v111.networkProxyStatus);
    },
    proxyResetToSystem: async (input?: {
      restartGateway?: boolean;
    }): Promise<NetworkProxyStatus> => {
      const nextVersion = store.v111.networkProxyStatus.savedVersion + 1;
      const restarted = Boolean(input?.restartGateway);
      store.v111.networkProxyStatus = {
        ...store.v111.networkProxyStatus,
        config: { ...store.v111.networkProxyStatus.config, mode: "system" },
        savedVersion: nextVersion,
        desktopVersion: nextVersion,
        gatewayVersion: restarted ? nextVersion : store.v111.networkProxyStatus.gatewayVersion,
        gatewayRestartRequired: !restarted,
        gatewayError: null,
      };
      store.v111.coreNetworkProxyStatus = {
        ...store.v111.coreNetworkProxyStatus,
        mode: "system",
        effectiveScheme: "http",
      };
      return cloneJson(store.v111.networkProxyStatus);
    },
    computerUseDriverInfo: async (): Promise<ComputerUseDriverInfo> => ({
      platform: "darwin",
      arch: "arm64",
      version: "0.4.2",
      assetName: "cua-driver-darwin-arm64.tar.gz",
      expectedSha256: "8f3c91a4b2d0e7c6a1f9e3485c7b204d9a61f0e8c3b5a7d1e2f4c8a9b0d2e4f6",
      packageSizeBytes: 14_800_000,
      mirrorUrl: "https://mirror.wanderminds.cn/cua-driver/0.4.2/cua-driver-darwin-arm64.tar.gz",
      upstreamUrl: "https://github.com/trycua/cua/releases/download/v0.4.2/cua-driver-darwin-arm64.tar.gz",
      managedBinaryPath: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
      installedByDesktop: true,
      activeGatewayHasManagedEnv: true,
      appBundlePath: "/Applications/CuaDriver.app",
      inApplicationsDir: true,
      needsApplicationsInstall: false,
    }),
    onComputerUseInstallProgress: () => () => undefined,
    computerUseOpenPermissionSettings: async ({ target }: { target: "accessibility" | "screen_recording" }) => {
      notifyReadOnly("演示模式不会打开本机系统权限设置。");
      return { ok: true, target };
    },
    computerUseRevealDriverApp: async () => {
      notifyReadOnly("演示模式不会在访达中打开本机目录。");
      return { ok: true, appBundlePath: "/Applications/CuaDriver.app" };
    },
    environmentCheck: async (): Promise<EnvironmentCheckResult> => ({
      generatedAtMs: Date.now(),
      platform: "macos",
      arch: "arm64",
      runtimeRoot: "/demo/runtime",
      hermesHome: "/demo/.hermes",
      currentProfile: store.activeProfile,
      items: [
        { id: "current-runtime-record", category: "runtime", label: "内置社区内核记录", status: "ok", required: true, summary: "v1.0.3-cn.19（cn.19）已安装", version: "1.0.3-cn.19", path: "/demo/runtime/current.json" },
        { id: "runtime-executable", category: "runtime", label: "内核可执行文件", status: "ok", required: true, summary: "v1.0.3-cn.19 校验通过", version: "1.0.3-cn.19", path: "/demo/runtime/1.0.3-cn.19/hermes" },
        { id: "hermes-home", category: "paths", label: "档案数据目录", status: "ok", required: true, summary: "/demo/.hermes 可读写", path: "/demo/.hermes" },
        { id: "runtime-root", category: "paths", label: "运行时根目录", status: "ok", required: true, summary: "/demo/runtime 可读写", path: "/demo/runtime" },
        { id: "gateway-runtime-dir", category: "paths", label: "网关运行目录", status: "ok", required: true, summary: "/demo/.hermes/run 可读写", path: "/demo/.hermes/run" },
        { id: "tool-git", category: "tools", label: "Git", status: "ok", required: false, summary: "git 2.47.1 可用", version: "2.47.1" },
        { id: "tool-node", category: "tools", label: "Node.js", status: "ok", required: false, summary: "node 22.14.0 可用", version: "22.14.0" },
        { id: "tool-rg", category: "tools", label: "ripgrep", status: "ok", required: false, summary: "rg 14.1.1 可用", version: "14.1.1" },
        { id: "browser-playwright", category: "browser", label: "Playwright", status: "ok", required: false, summary: "本机 Chromium 无头驱动就绪", version: "1.52.0" },
      ],
    }),
    getRuntimeInfo: async (): Promise<RuntimeInfo> => ({
      mode: "managed",
      packaged: true,
      platform: "macos",
      arch: "arm64",
      runtimeRoot: "/demo/runtime",
      currentRecordPath: "/demo/runtime/current.json",
      versionsDir: "/demo/runtime/versions",
      downloadsDir: "/demo/runtime/downloads",
      gatewayRuntimeDir: "/demo/.hermes/run",
      updatesConfigured: true,
      current: {
        schemaVersion: 2,
        runtimeVersion: "1.0.3-cn.19",
        kernelVersion: "1.0.3-cn.19",
        runtimeFlavor: "cn",
        runtimeRevision: 19,
        platform: "macos",
        arch: "arm64",
        path: "/demo/runtime/1.0.3-cn.19",
        executablePath: "/demo/runtime/1.0.3-cn.19/hermes",
        source: "bundled",
        installedAt: nowIso,
      },
      process: {
        apiBaseUrl: "http://127.0.0.1:9120",
        gatewayUrl: "ws://127.0.0.1:9120/api/ws",
        hermesHome: "/demo/.hermes",
        hermesHomeBase: "/demo/.hermes",
        currentProfile: store.activeProfile,
        ownsProcess: true,
        pid: 40960,
        commandArgs: ["dashboard", "--port", "9120"],
        sessionTokenPresent: true,
        gatewayWsRelayActive: false,
      },
    } as RuntimeInfo),
  };
}
