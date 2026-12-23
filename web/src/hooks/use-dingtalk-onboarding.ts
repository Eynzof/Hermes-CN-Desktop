import { useEffect, useRef } from "react";
import { atom, useAtom } from "jotai";
import type {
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
import { useStatus } from "@/hooks/use-status";
import { useVisibleInterval } from "@/hooks/use-visible-interval";

export interface DingtalkSave {
  state: "idle" | "saving" | "saved" | "failed";
  result: ImOnboardingApplyResult | null;
  error: string | null;
  /** 保存前正在运行的网关进程；没在运行为 null，没查到为 undefined。 */
  gatewayBefore?: number | null;
}
const NOT_SAVED: DingtalkSave = { state: "idle", result: null, error: null };

interface DingtalkSession {
  /** 这次接入属于哪个档案；切到别的档案后不显示，也不会存进去。 */
  home: string;
  flow: ImOnboardingBeginResult | null;
  poll: ImOnboardingPollResult | null;
  /** 扫码和手填各记各的：手填保存过，不能让扫码的结果没人保存。 */
  scan: DingtalkSave;
  manual: DingtalkSave;
  latest: "scan" | "manual";
  /**
   * 扫码成功时手填正在保存：先等手填的结果（waiting）。没存成就照常自动保存扫码的；
   * 存成了就不自动换（kept），由用户决定。
   */
  held: "no" | "waiting" | "kept";
}
const newSession = (home: string, flow: ImOnboardingBeginResult | null = null): DingtalkSession =>
  ({ home, flow, poll: null, scan: NOT_SAVED, manual: NOT_SAVED, latest: "scan", held: "no" });

/** 放在页面外：企业审批可能要很久，用户离开页面再回来时要能接着等。 */
export const dingtalkSessionAtom = atom<DingtalkSession | null>(null);

const TERMINAL = new Set(["confirmed", "expired", "denied", "failed"]);

export type DingtalkManualCredentials = { clientId: string; clientSecret: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useDingtalkOnboarding() {
  const stateQuery = useImOnboardingState("dingtalk");
  const begin = useBeginImOnboarding();
  const poll = usePollImOnboarding();
  const apply = useApplyImOnboarding("dingtalk");
  const statusQuery = useStatus();
  const [stored, setStored] = useAtom(dingtalkSessionAtom);
  const pollInFlight = useRef(false);
  const saveInFlight = useRef(false);
  const home = stateQuery.data?.hermesHome;
  const session = stored && stored.home === home ? stored : null;
  const flow = session?.flow ?? null;
  const status = session?.poll?.status ?? flow?.status;

  // 页面刚打开、配置还没读完时就点了按钮：等读完再继续，不能没有反应。
  // 读不到时原因在 stateQuery.error 里，由页面显示。
  const resolveHome = async () => home ?? (await stateQuery.refetch({ cancelRefetch: false })).data?.hermesHome;

  const start = async (onReady?: () => void) => {
    const home = await resolveHome();
    if (!home) return;
    poll.reset();
    begin.mutate({ platform: "dingtalk" }, {
      onSuccess: (next) => {
        setStored(newSession(home, next));
        onReady?.();
      },
    });
  };

  const pollOnce = () => {
    const flowId = flow?.flowId;
    if (!flowId || pollInFlight.current) return;
    pollInFlight.current = true;
    poll.mutateAsync({ platform: "dingtalk", flowId })
      .then((next) => setStored((prev) => (prev?.flow?.flowId === flowId
        ? { ...prev, poll: next, held: next.status === "confirmed" && prev.manual.state === "saving" ? "waiting" : prev.held }
        : prev)))
      .catch(() => undefined) // 显示在 poll.error 里；网络恢复后自动继续
      .finally(() => { pollInFlight.current = false; });
  };
  const polling = Boolean(flow) && !TERMINAL.has(status ?? "");
  useVisibleInterval(pollOnce, polling ? Math.max(2, flow?.intervalSeconds ?? 3) * 1000 : null, { catchUpOnVisible: true });

  /** 不带参数 = 保存扫码的机器人；带参数 = 保存手填的。同一时间只有一个在保存。 */
  const save = async (credentials?: DingtalkManualCredentials) => {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    try {
      const target = await resolveHome();
      if (!target) return;
      const kind = credentials ? "manual" : "scan";
      const flowId = credentials ? undefined : flow?.flowId;
      const update = (next: DingtalkSave) => setStored((prev) => {
        const base = prev?.home === target ? prev : next.state === "saving" ? newSession(target) : null;
        // 结果回来时已经切了档案，或换了新的二维码：不要盖掉现在的状态。
        if (!base || (flowId && base.flow?.flowId !== flowId)) return prev;
        let held = kind === "scan" ? "no" as const : base.held;
        if (held === "waiting" && next.state === "saved") held = "kept";
        if (held === "waiting" && next.state === "failed") held = "no";
        return { ...base, [kind]: next, latest: kind, held };
      });
      update({ state: "saving", result: null, error: null });
      // 记下旧网关是哪个进程：重启失败后，换了进程才说明新配置生效了。
      const before = await statusQuery.refetch();
      const gatewayBefore = before.isSuccess
        ? before.data.gateway_running ? before.data.gateway_pid ?? undefined : null
        : undefined;
      await apply.mutateAsync({
        platform: "dingtalk",
        flowId,
        manualCredentials: credentials,
        settings: {},
        restartGateway: true,
        expectedHermesHome: target,
      }).then(
        (result) => update({ state: "saved", result, error: null, gatewayBefore }),
        (error) => update({ state: "failed", result: null, error: errorText(error) }),
      );
    } finally {
      saveInFlight.current = false;
    }
  };

  const saving = session?.scan.state === "saving" || session?.manual.state === "saving";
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
    /** 最近一次保存，不管是扫码还是手填。 */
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
  };
}
