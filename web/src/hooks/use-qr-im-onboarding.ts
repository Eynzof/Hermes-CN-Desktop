import { useEffect, useMemo, useRef } from "react";
import { atom, useAtom } from "jotai";
import type {
  ImManualCredentials,
  ImOnboardingApplyResult,
  ImOnboardingBeginResult,
  ImOnboardingPollResult,
} from "@hermes/protocol";
import {
  useApplyImOnboarding,
  useBeginImOnboarding,
  useImOnboardingState,
  usePollImOnboarding,
} from "@/hooks/use-im-onboarding";
import {
  captureHomeChannelWriteFence,
  isFenceAbortError,
  isWriteFenceValid,
  useEnableMessagingPlatform,
  useHomeChannelConnectionScope,
  type HomeChannelWriteFence,
} from "@/hooks/use-home-channel";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import { useVisibleInterval } from "@/hooks/use-visible-interval";
import { recordFeatureUsed, type TelemetryFeatureId } from "@/lib/telemetry-features";

const QR_IM_FEATURE_ID: Record<QrImPlatform, TelemetryFeatureId> = {
  dingtalk: "im_dingtalk",
  wecom: "im_wecom",
  qqbot: "im_qq",
};

export type QrImPlatform = "dingtalk" | "wecom" | "qqbot";

export interface QrImSave {
  state: "idle" | "saving" | "saved" | "failed";
  result: ImOnboardingApplyResult | null;
  error: string | null;
  /** 凭据落盘成功，但重新启用平台（PUT enabled:true）失败时的提示。 */
  enableError?: string | null;
  /** 失败当次捕获的原始写围栏，重试启用严格沿用，严禁重新捕获新后端。 */
  enableRetryFence?: HomeChannelWriteFence | null;
  enableRetryProfile?: string | null;
  enableRetryHome?: string | null;
  /** 保存前正在运行的网关进程；没在运行为 null，没查到为 undefined。 */
  gatewayBefore?: number | null;
}

const NOT_SAVED: QrImSave = {
  state: "idle",
  result: null,
  error: null,
  enableError: null,
  enableRetryFence: null,
  enableRetryProfile: null,
  enableRetryHome: null,
};

export interface QrImSession {
  /** 这次接入属于哪个档案；切到别的档案后不显示，也不会存进去。 */
  home: string;
  flow: ImOnboardingBeginResult | null;
  poll: ImOnboardingPollResult | null;
  /** 扫码、手填、单独改设置各记各的：手填保存过，不能让扫码的结果没人保存。 */
  scan: QrImSave;
  manual: QrImSave;
  settings: QrImSave;
  latest: "scan" | "manual" | "settings";
  /**
   * 扫码成功时手填正在保存：先等手填的结果（waiting）。没存成就照常自动保存扫码的；
   * 存成了就不自动换（kept），由用户决定。
   */
  held: "no" | "waiting" | "kept";
}

const newSession = (home: string, flow: ImOnboardingBeginResult | null = null): QrImSession => ({
  home,
  flow,
  poll: null,
  scan: NOT_SAVED,
  manual: NOT_SAVED,
  settings: NOT_SAVED,
  latest: "scan",
  held: "no",
});

/** 放在页面外并按平台隔离：企业审批或扫码确认可能耗时，离开页面再回来时可接着等，且不同平台互不串台。 */
export const qrImSessionsAtom = atom<Partial<Record<QrImPlatform, QrImSession>>>({});

type SessionUpdate = QrImSession | null | ((prev: QrImSession | null) => QrImSession | null);

function createPlatformSessionAtom(platform: QrImPlatform) {
  return atom(
    (get) => get(qrImSessionsAtom)[platform] ?? null,
    (get, set, update: SessionUpdate) => {
      const map = get(qrImSessionsAtom);
      const prev = map[platform] ?? null;
      const next = typeof update === "function" ? update(prev) : update;
      if (next === null) {
        const rest = { ...map };
        delete rest[platform];
        set(qrImSessionsAtom, rest);
        return;
      }
      set(qrImSessionsAtom, { ...map, [platform]: next });
    },
  );
}

const PLATFORM_SESSION_ATOMS = {
  dingtalk: createPlatformSessionAtom("dingtalk"),
  wecom: createPlatformSessionAtom("wecom"),
  qqbot: createPlatformSessionAtom("qqbot"),
} as const;

export const dingtalkSessionAtom = PLATFORM_SESSION_ATOMS.dingtalk;
export const wecomSessionAtom = PLATFORM_SESSION_ATOMS.wecom;
export const qqbotSessionAtom = PLATFORM_SESSION_ATOMS.qqbot;

const TERMINAL = new Set(["confirmed", "expired", "denied", "failed"]);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface UseQrImOnboardingOptions {
  /** 扫码自动保存或手填保存时附加的平台设置（如企业微信群聊策略）。 */
  getSettings?: () => Record<string, string>;
}

export function useQrImOnboarding<TCredentials extends ImManualCredentials = ImManualCredentials>(
  platform: QrImPlatform,
  options?: UseQrImOnboardingOptions,
) {
  const activeProfile = useActiveProfileName();
  const connectionScope = useHomeChannelConnectionScope();
  const stateQuery = useImOnboardingState(platform);
  const begin = useBeginImOnboarding();
  const poll = usePollImOnboarding();
  const apply = useApplyImOnboarding(platform);
  const enablePlatform = useEnableMessagingPlatform(platform);
  const statusQuery = useStatus();
  const sessionAtom = useMemo(() => PLATFORM_SESSION_ATOMS[platform], [platform]);
  const [stored, setStored] = useAtom(sessionAtom);
  const pollInFlight = useRef(false);
  const saveInFlight = useRef(false);
  const getSettingsRef = useRef(options?.getSettings);
  getSettingsRef.current = options?.getSettings;

  const home = stateQuery.data?.hermesHome;
  const session = stored && stored.home === home ? stored : null;
  const flow = session?.flow ?? null;
  const status = session?.poll?.status ?? flow?.status;

  // Automatically clear stale enable retry states if backend/profile ownership changed.
  useEffect(() => {
    if (!session) return;
    const scanStale = Boolean(session.scan.enableRetryFence && !isWriteFenceValid(session.scan.enableRetryFence));
    const manualStale = Boolean(session.manual.enableRetryFence && !isWriteFenceValid(session.manual.enableRetryFence));
    if (!scanStale && !manualStale) return;
    setStored((prev) => {
      if (!prev || prev.home !== home) return prev;
      return {
        ...prev,
        scan: scanStale
          ? { ...prev.scan, enableError: null, enableRetryFence: null, enableRetryProfile: null, enableRetryHome: null }
          : prev.scan,
        manual: manualStale
          ? { ...prev.manual, enableError: null, enableRetryFence: null, enableRetryProfile: null, enableRetryHome: null }
          : prev.manual,
      };
    });
  }, [activeProfile, connectionScope, home, session, setStored]);

  // 页面刚打开、配置还没读完时就点了按钮：等读完再继续，不能没有反应。
  // 读不到时原因在 stateQuery.error 里，由页面显示。
  const resolveHome = async () =>
    home ?? (await stateQuery.refetch({ cancelRefetch: false })).data?.hermesHome;

  const start = async (onReady?: () => void) => {
    const resolved = await resolveHome();
    if (!resolved) return;
    poll.reset();
    begin.mutate({ platform }, {
      onSuccess: (next) => {
        setStored(newSession(resolved, next));
        onReady?.();
      },
    });
  };

  const pollOnce = () => {
    const flowId = flow?.flowId;
    if (!flowId || pollInFlight.current) return;
    pollInFlight.current = true;
    poll
      .mutateAsync({ platform, flowId })
      .then((next) =>
        setStored((prev) =>
          prev?.flow?.flowId === flowId
            ? {
                ...prev,
                poll: next,
                held:
                  next.status === "confirmed" && prev.manual.state === "saving"
                    ? "waiting"
                    : prev.held,
              }
            : prev,
        ),
      )
      .catch(() => undefined) // 显示在 poll.error 里；网络恢复后自动继续
      .finally(() => {
        pollInFlight.current = false;
      });
  };

  const polling = Boolean(flow) && !TERMINAL.has(status ?? "");
  useVisibleInterval(
    pollOnce,
    polling ? Math.max(2, flow?.intervalSeconds ?? 3) * 1000 : null,
    { catchUpOnVisible: true },
  );

  const runApply = async (
    kind: "scan" | "manual" | "settings",
    payload: {
      flowId?: string;
      manualCredentials?: TCredentials;
      settings: Record<string, string>;
    },
  ) => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    try {
      const originFence = captureHomeChannelWriteFence();
      const target = await resolveHome();
      if (!target) return;
      const originProfile = stateQuery.data?.currentProfile ?? activeProfile;
      const update = (next: QrImSave) =>
        setStored((prev) => {
          const base =
            prev?.home === target
              ? prev
              : next.state === "saving"
                ? newSession(target)
                : null;
          // 结果回来时已经切了档案，或换了新的二维码：不要盖掉现在的状态。
          if (!base || (payload.flowId && base.flow?.flowId !== payload.flowId)) return prev;
          let held = kind === "scan" ? ("no" as const) : base.held;
          if (kind === "manual") {
            if (held === "waiting" && next.state === "saved") held = "kept";
            if (held === "waiting" && next.state === "failed") held = "no";
          }
          return { ...base, [kind]: next, latest: kind, held };
        });
      update({ state: "saving", result: null, error: null });
      // 记下旧网关是哪个进程：重启失败后，换了进程才说明新配置生效了。
      const before = await statusQuery.refetch();
      const gatewayBefore = before.isSuccess
        ? before.data.gateway_running
          ? (before.data.gateway_pid ?? undefined)
          : null
        : undefined;
      let appliedResult: ImOnboardingApplyResult | null = null;
      await apply
        .mutateAsync({
          platform,
          flowId: payload.flowId,
          manualCredentials: payload.manualCredentials,
          settings: payload.settings,
          restartGateway: true,
          expectedHermesHome: target,
        })
        .then(
          (result) => {
            appliedResult = result;
            recordFeatureUsed(QR_IM_FEATURE_ID[platform]);
            update({ state: "saved", result, error: null, enableError: null, gatewayBefore });
          },
          (error) => update({ state: "failed", result: null, error: errorText(error), enableError: null }),
        );
      // Deliberate scan/manual reconnect restores enabled:true in config.yaml.
      // Policy-only saves (`kind === "settings"`) must never re-enable an explicitly disabled platform.
      if (appliedResult && (kind === "scan" || kind === "manual")) {
        try {
          await enablePlatform.mutateAsync({ profile: originProfile, fence: originFence });
        } catch (error) {
          if (!isFenceAbortError(error) && isWriteFenceValid(originFence)) {
            update({
              state: "saved",
              result: appliedResult,
              error: null,
              enableError: errorText(error),
              enableRetryFence: originFence,
              enableRetryProfile: originProfile,
              enableRetryHome: target,
              gatewayBefore,
            });
          }
        }
      }
    } finally {
      saveInFlight.current = false;
    }
  };

  /** 凭据已保存但启用 PUT 失败时，严格沿用失败当次的原始写围栏重试启用平台。 */
  const retryEnable = async (kind?: "scan" | "manual") => {
    const targetKind = kind ?? (session?.latest === "manual" ? "manual" : "scan");
    const targetHome = home;
    const failedSave = session?.[targetKind];
    const originFence = failedSave?.enableRetryFence ?? null;
    const originProfile = failedSave?.enableRetryProfile ?? activeProfile;
    const expectedHome = failedSave?.enableRetryHome ?? targetHome;
    if (!targetHome || !originFence) return;
    const clearStale = () =>
      setStored((prev) =>
        prev?.home === targetHome
          ? {
              ...prev,
              [targetKind]: {
                ...prev[targetKind],
                enableError: null,
                enableRetryFence: null,
                enableRetryProfile: null,
                enableRetryHome: null,
              },
            }
          : prev,
      );
    if (!isWriteFenceValid(originFence) || (expectedHome && targetHome !== expectedHome)) {
      clearStale();
      return;
    }
    try {
      await enablePlatform.mutateAsync({ profile: originProfile, fence: originFence });
      if (isWriteFenceValid(originFence)) clearStale();
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(originFence)) {
        clearStale();
        return;
      }
      setStored((prev) =>
        prev?.home === targetHome
          ? {
              ...prev,
              [targetKind]: {
                ...prev[targetKind],
                enableError: errorText(error),
                enableRetryFence: originFence,
                enableRetryProfile: originProfile,
                enableRetryHome: expectedHome,
              },
            }
          : prev,
      );
    }
  };

  /** 不带参数 = 保存扫码的机器人；带凭据 = 保存手填的。同一时间只有一个在保存。 */
  const save = async (credentials?: TCredentials, settingsOverride?: Record<string, string>) => {
    const kind = credentials ? "manual" : "scan";
    const flowId = credentials ? undefined : flow?.flowId;
    const settings = settingsOverride ?? getSettingsRef.current?.() ?? {};
    await runApply(kind, { flowId, manualCredentials: credentials, settings });
  };

  /** 仅保存平台设置（如切换群聊策略），复用已保存凭据且不干扰扫码状态。 */
  const saveSettings = async (settings: Record<string, string>) => {
    await runApply("settings", { flowId: undefined, manualCredentials: undefined, settings });
  };

  const saving =
    session?.scan.state === "saving" ||
    session?.manual.state === "saving" ||
    session?.settings.state === "saving";
  // 扫码成功后自动保存并启动，用户不用再点一次。正在换新二维码时，旧码的结果不要了。
  const unsaved = status === "confirmed" && session?.scan.state === "idle";
  const readyToSave = unsaved && !saving && session?.held === "no" && !begin.isPending;
  useEffect(() => {
    if (readyToSave) void save();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个二维码只自动保存一次，由 session.scan 控制
  }, [readyToSave]);
  const latest = session?.[session.latest] ?? NOT_SAVED;

  return {
    stateQuery,
    flow,
    pollResult: session?.poll ?? null,
    status,
    polling,
    credential: session?.poll?.credentialSummary ?? null,
    scanSave: session?.scan ?? NOT_SAVED,
    manualSave: session?.manual ?? NOT_SAVED,
    settingsSave: session?.settings ?? NOT_SAVED,
    /** 最近一次保存，不管是扫码、手填还是改设置。 */
    latestSave: latest,
    /** 扫码的机器人建好了，但因为手填的刚存成，没有自动换过去。 */
    scanHeld: unsaved && !saving && session?.held === "kept",
    beginError: begin.error,
    pollError: polling ? poll.error : null,
    beginning: begin.isPending,
    busy: begin.isPending || saving,
    start,
    pollOnce,
    save,
    saveSettings,
    retryEnable,
  };
}
