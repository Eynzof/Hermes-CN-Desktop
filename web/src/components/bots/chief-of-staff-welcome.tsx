import { CtrlArrowRightIcon } from "@hermes/icons";
import {
  CHIEF_OF_STAFF_ICEBREAKERS,
  CHIEF_OF_STAFF_WELCOME_INTRO,
  CHIEF_OF_STAFF_WELCOME_SUBTITLE,
} from "@/lib/bots/default-chief-of-staff";
import type { Agent } from "@/lib/bots/roster";
import { MemoryBridgeHint } from "@/components/memory/memory-bridge-hint";
import { AgentAvatar } from "./agent-avatar";
import s from "./bots.module.css";

export interface ChiefOfStaffWelcomeProps {
  agent: Agent;
  onSelectPrompt: (prompt: string) => void;
}

/**
 * 0-Token empty-state welcome card for the built-in "幕僚长" (`chief-of-staff`)
 * canonical chat. Renders intro copy and 4 clickable icebreakers that prefill
 * and focus the composer without writing any synthetic assistant messages.
 */
export function ChiefOfStaffWelcome({ agent, onSelectPrompt }: ChiefOfStaffWelcomeProps) {
  return (
    <section
      className={s.cosWelcome}
      aria-labelledby="chief-of-staff-welcome-title"
      data-testid="chief-of-staff-welcome"
    >
      <div className={s.cosWelcomeHead}>
        <AgentAvatar agent={agent} size={40} />
        <div className={s.cosWelcomeMeta}>
          <h2 id="chief-of-staff-welcome-title" className={s.cosWelcomeTitle}>
            {agent.label}
          </h2>
          <p className={s.cosWelcomeSub}>{CHIEF_OF_STAFF_WELCOME_SUBTITLE}</p>
        </div>
      </div>

      <div className={s.cosWelcomeIntro}>
        {CHIEF_OF_STAFF_WELCOME_INTRO.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>

      <MemoryBridgeHint />

      <div className={s.cosIcebreakerGrid}>
        {CHIEF_OF_STAFF_ICEBREAKERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={s.cosIcebreakerBtn}
            data-testid={`chief-of-staff-icebreaker-${item.id}`}
            onClick={() => onSelectPrompt(item.prompt)}
          >
            <span className={s.cosIcebreakerTop}>
              <strong className={s.cosIcebreakerLabel}>{item.label}</strong>
              <CtrlArrowRightIcon size={12} className={s.cosIcebreakerArrow} aria-hidden="true" />
            </span>
            <span className={s.cosIcebreakerPrompt}>{item.prompt}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
