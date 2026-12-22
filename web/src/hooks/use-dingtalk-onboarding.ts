import { useEffect, useRef } from "react";
import { atom, useAtom } from "jotai";
import type {
  ImOnboardingApplyInput,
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
import { useVisibleInterval } from "@/hooks/use-visible-interval";

interface DingtalkSession {
  /** 这次扫码属于哪个档案；切到别的档案后不显示，也不会存进去。 */
  home: string;
  flow: ImOnboardingBeginResult | null;
  poll: ImOnboardingPollResult | null;
  save: "idle" | "saving" | "saved" | "failed";
  /** 最近一次保存用的是手填的密钥，结果要显示在手填区。 */
  manual: boolean;
  result: ImOnboardingApplyResult | null;
  saveError: string | null;
}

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
  const [stored, setStored] = useAtom(dingtalkSessionAtom);
  const pollInFlight = useRef(false);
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
        setStored({ home, flow: next, poll: null, save: "idle", manual: false, result: null, saveError: null });
        onReady?.();
      },
    });
  };

  const pollOnce = () => {
    const flowId = flow?.flowId;
    if (!flowId || pollInFlight.current) return;
    pollInFlight.current = true;
    poll.mutateAsync({ platform: "dingtalk", flowId })
      .then((next) => setStored((prev) => (prev?.flow?.flowId === flowId ? { ...prev, poll: next } : prev)))
      .catch(() => undefined) // 显示在 poll.error 里；网络恢复后自动继续
      .finally(() => { pollInFlight.current = false; });
  };
  const polling = Boolean(flow) && !TERMINAL.has(status ?? "");
  useVisibleInterval(pollOnce, polling ? Math.max(2, flow?.intervalSeconds ?? 3) * 1000 : null, { catchUpOnVisible: true });

  const save = async (credentials?: DingtalkManualCredentials) => {
    const home = await resolveHome();
    if (!home) return;
    const flowId = credentials ? undefined : flow?.flowId;
    const input: ImOnboardingApplyInput = {
      platform: "dingtalk",
      flowId,
      manualCredentials: credentials,
      settings: {},
      restartGateway: true,
    };
    const base = session ?? { home, flow: null, poll: null };
    const finish = (next: Pick<DingtalkSession, "save" | "result" | "saveError">) =>
      setStored((prev) => (prev?.home === home && prev.flow?.flowId === base.flow?.flowId ? { ...prev, ...next } : prev));
    setStored({ ...base, manual: Boolean(credentials), save: "saving", result: null, saveError: null });
    apply.mutateAsync(input).then(
      (result) => finish({ save: "saved", result, saveError: null }),
      (error) => finish({ save: "failed", result: null, saveError: errorText(error) }),
    );
  };

  // 扫码成功后自动保存并启动，用户不用再点一次。
  const readyToSave = status === "confirmed" && session?.save === "idle";
  useEffect(() => {
    if (readyToSave) void save();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每个二维码只自动保存一次，由 session.save 控制
  }, [readyToSave]);

  return {
    stateQuery,
    flow,
    pollResult: session?.poll ?? null,
    status,
    polling,
    credential: session?.poll?.credentialSummary ?? null,
    saveState: session?.save ?? "idle",
    savedManually: session?.manual ?? false,
    result: session?.result ?? null,
    beginError: begin.error,
    pollError: polling ? poll.error : null,
    saveError: session?.saveError ?? null,
    beginning: begin.isPending,
    busy: begin.isPending || session?.save === "saving",
    start,
    pollOnce,
    save,
  };
}
