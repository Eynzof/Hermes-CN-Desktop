import type { SessionSwarmMode } from "@hermes/protocol";
import type { SessionSwarmModeController } from "./use-session-swarm-mode";
import s from "./subagent-swarm-bar.module.css";

const SWARM_MODE_OPTIONS: ReadonlyArray<{ value: SessionSwarmMode; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "swarm", label: "Swarm" },
  { value: "zerg", label: "Zerg" },
];

export function SwarmModeBar({ swarmMode }: { swarmMode: SessionSwarmModeController }) {
  const caption = swarmMode.notice
    ? { text: swarmMode.notice, tone: "neutral" as const, isNotice: true }
    : swarmMode.mode === "swarm"
      ? { text: "主动拆分独立子任务并行委派", tone: "neutral" as const, isNotice: false }
      : swarmMode.mode === "zerg"
        ? { text: "高并发多波次编队 · Token 消耗较高", tone: "warn" as const, isNotice: false }
        : null;

  return (
    <div className={s.swarmBar} data-testid="subagent-swarm-mode-bar">
      <div className={s.swarmRow}>
        <span className={s.swarmLabel}>蜂群模式</span>
        <div
          className={s.swarmSegmented}
          role="radiogroup"
          aria-label="蜂群模式"
        >
          {SWARM_MODE_OPTIONS.map((option) => {
            const selected = swarmMode.mode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={s.swarmOption}
                data-mode={option.value}
                disabled={swarmMode.busy || swarmMode.unsupported}
                onClick={() => {
                  if (!selected) void swarmMode.setMode(option.value);
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
      {caption ? (
        <p
          className={s.swarmCaption}
          data-tone={caption.tone === "warn" ? "warn" : undefined}
          role={caption.isNotice ? "status" : undefined}
        >
          {caption.text}
        </p>
      ) : null}
    </div>
  );
}

export { s as subagentSwarmStyles };
