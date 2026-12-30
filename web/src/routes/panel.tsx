import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { LoadingState } from "@hermes/shared-ui";
import { useSessions } from "@/hooks/use-sessions";
import {
  chatSessionSummaryMapAtom,
  isSessionRunningFromSummary,
  mergeLiveRuntimeSummaries,
} from "@/lib/session-activity";
import { isClosedHomeDraft } from "@/components/app-shell/workbench-chat-helpers";
import { FirstRunChecklist } from "@/components/panel/first-run-checklist";
import { PanelComposer } from "@/components/panel/panel-composer";
import { PanelHero } from "@/components/panel/panel-hero";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import s from "./panel.module.css";

const TODAY_START_SEC = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
};

export function PanelRoute() {
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const { data, isLoading } = useSessions();

  const sessions = useMemo(
    () => mergeLiveRuntimeSummaries(data?.sessions ?? [], summaryBySession)
      .filter((session) => !isClosedHomeDraft(session)),
    [data?.sessions, summaryBySession],
  );

  const activeCount = useMemo(
    () => sessions.filter((session) => isSessionRunningFromSummary(session, summaryBySession)).length,
    [summaryBySession, sessions],
  );

  const todayStats = useMemo(() => {
    const start = TODAY_START_SEC();
    let completed = 0;
    let needsAttention = 0;
    for (const sess of sessions) {
      if (sess.ended_at != null && sess.ended_at >= start) {
        if (sess.end_reason === "error" || sess.end_reason === "interrupted") {
          needsAttention += 1;
        } else {
          completed += 1;
        }
      }
    }
    return { completed, needsAttention };
  }, [sessions]);

  return (
    <main className={s.pageWrap}>
      <div className={s.pageContent}>
        <div className={s.heroSlot} data-send-depart="hero">
          <PanelHero
            activeCount={activeCount}
            completedToday={todayStats.completed}
            needsAttention={todayStats.needsAttention}
            hasAnySession={sessions.length > 0}
          />
        </div>

        <section className={s.section} data-hide-heading="true">
          <h2 className={s.srOnly}>新对话</h2>
          <PanelComposer />
          <div className={s.belowComposer} data-send-depart="below">
            <FirstRunChecklist sessionsCount={sessions.length} sessionsLoading={isLoading} />
            <PlacementSlot
              slot="chat.empty_state"
              variant="compact"
              requireVerified
              className={s.emptyStateSlot}
            />
          </div>
        </section>

        {isLoading && <LoadingState variant="block" label="正在加载对话…" />}
      </div>
    </main>
  );
}
