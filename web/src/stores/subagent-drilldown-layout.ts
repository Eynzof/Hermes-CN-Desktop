import { atom } from "jotai";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";

export type SubagentDrilldownLayout = "canvas" | "drawer";

export const SUBAGENT_DRILLDOWN_LAYOUT_KEY = "hermes.subagent-drilldown-layout";

export function normalizeSubagentDrilldownLayout(value: unknown): SubagentDrilldownLayout {
  return value === "drawer" ? "drawer" : "canvas";
}

const subagentDrilldownLayoutBaseAtom = atom<SubagentDrilldownLayout>(
  normalizeSubagentDrilldownLayout(readUiValue(SUBAGENT_DRILLDOWN_LAYOUT_KEY, "canvas")),
);

subagentDrilldownLayoutBaseAtom.onMount = (setValue) => {
  const syncFromUiStore = () => {
    setValue(
      normalizeSubagentDrilldownLayout(readUiValue(SUBAGENT_DRILLDOWN_LAYOUT_KEY, "canvas")),
    );
  };
  syncFromUiStore();
  return subscribeUiKey(SUBAGENT_DRILLDOWN_LAYOUT_KEY, syncFromUiStore);
};

/**
 * Persisted layout preference for Layer 3 Subagent Drill-Down:
 * - `"canvas"` (default): full-width overlay covering the chat column (zero horizontal squishing).
 * - `"drawer"`: wide right slide-over drawer (`min(640px, 68%)`) anchored to the chat column.
 */
export const subagentDrilldownLayoutAtom = atom(
  (get) => get(subagentDrilldownLayoutBaseAtom),
  (_get, set, next: SubagentDrilldownLayout) => {
    const normalized = normalizeSubagentDrilldownLayout(next);
    if (writeUiValue(SUBAGENT_DRILLDOWN_LAYOUT_KEY, normalized) === false) return;
    set(subagentDrilldownLayoutBaseAtom, normalized);
  },
);
