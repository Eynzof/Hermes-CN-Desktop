import { createContext, useContext, useMemo, type ReactNode } from "react";

export interface TimelineSubagentSlotValue {
  /** Session ID bound to this timeline slot (stable even while hidden in Keep-Alive pool). */
  sessionId?: string;
  /** Profile scope bound to this timeline slot. */
  ownerProfile?: string;
  /** False when this pane sits hidden inside TimelinePool's Keep-Alive cache. */
  active: boolean;
}

export const TimelineSubagentSlotContext = createContext<TimelineSubagentSlotValue | null>(null);

export function useTimelineSubagentSlot(): TimelineSubagentSlotValue | null {
  return useContext(TimelineSubagentSlotContext);
}

export function TimelineSubagentSlotProvider({
  sessionId,
  ownerProfile,
  active,
  children,
}: TimelineSubagentSlotValue & { children: ReactNode }) {
  const value = useMemo<TimelineSubagentSlotValue>(
    () => ({ sessionId, ownerProfile, active }),
    [active, ownerProfile, sessionId],
  );
  return (
    <TimelineSubagentSlotContext.Provider value={value}>
      {children}
    </TimelineSubagentSlotContext.Provider>
  );
}
