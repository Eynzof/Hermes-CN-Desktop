import { useEffect, useMemo, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { useNavigate } from "react-router-dom";
import { LoadingState } from "@hermes/shared-ui";
import { activeSessionIdAtom } from "@/stores/ui";
import { useSessions } from "@/hooks/use-sessions";
import {
  chatSessionSummaryMapAtom,
  isSessionRunningFromSummary,
  mergeLiveRuntimeSummaries,
} from "@/lib/session-activity";
import {
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
} from "@/lib/session-ui-state";
import { FirstRunChecklist } from "@/components/panel/first-run-checklist";
import { PanelComposer } from "@/components/panel/panel-composer";
import { PanelHero } from "@/components/panel/panel-hero";
import { TaskCard } from "@/components/panel/task-card";
import type { SessionSummary } from "@hermes/protocol";
import s from "./panel.module.css";

const TODAY_START_SEC = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
};

interface SectionProps {
  title: string;
  meta?: React.ReactNode;
  hideHeading?: boolean;
  children: React.ReactNode;
}

function Section({ title, meta, hideHeading, children }: SectionProps) {
  return (
    <section className={s.section} data-hide-heading={hideHeading ? "true" : undefined}>
      {hideHeading ? (
        <h2 className={s.srOnly}>{title}</h2>
      ) : (
        <div className={s.sectionHead}>
          <h2 className={s.sectionTitle}>{title}</h2>
          {meta && <div className={s.sectionMeta}>{meta}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function PanelRoute() {
  const [, setActiveId] = useAtom(activeSessionIdAtom);
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const { data, isLoading } = useSessions();
  const navigate = useNavigate();
  const [sessionTitleOverrides, setSessionTitleOverrides] = useState(readSessionTitleOverrides);
  const [exiting, setExiting] = useState(false);

  useEffect(() => {
    return subscribeSessionUiStateChanges(() => {
      setSessionTitleOverrides(readSessionTitleOverrides());
    });
  }, []);

  const sessions = useMemo(
    () =>
      mergeLiveRuntimeSummaries(
        (data?.sessions ?? []).flatMap((session) => {
          const title = sessionTitleOverrides[session.id];
          return title ? [{ ...session, title }] : [session];
        }),
        summaryBySession,
      ),
    [data?.sessions, summaryBySession, sessionTitleOverrides],
  );

  const active = useMemo(
    () => sessions.filter((session) => isSessionRunningFromSummary(session, summaryBySession)),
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

  const goSession = (sess: SessionSummary) => {
    setActiveId(sess.id);
    navigate(`/tasks/${sess.id}`);
  };

  return (
    <main className={s.pageWrap}>
      <div className={s.pageContent} data-exiting={exiting ? "true" : undefined}>
        <div className={s.heroSlot}>
          <PanelHero
            activeCount={active.length}
            completedToday={todayStats.completed}
            needsAttention={todayStats.needsAttention}
            hasAnySession={sessions.length > 0}
          />
        </div>

        <Section title="新对话" hideHeading>
          <PanelComposer onSendingChange={setExiting} />
          <div className={s.belowComposer}>
            <FirstRunChecklist sessionsCount={sessions.length} sessionsLoading={isLoading} />
          </div>
        </Section>

        {isLoading && <LoadingState variant="block" label="正在加载对话…" />}

        {active.length > 0 && (
          <div className={s.belowComposer}>
            <Section
              title="正在执行"
              meta={`${active.length} 个对话`}
            >
              <div className={s.taskGrid}>
                {active.map((sess) => (
                  <TaskCard key={sess.id} session={sess} onClick={() => goSession(sess)} />
                ))}
              </div>
            </Section>
          </div>
        )}
      </div>
    </main>
  );
}
