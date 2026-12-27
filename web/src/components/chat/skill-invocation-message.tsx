import { useState } from "react";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";

import { skillInvocationPreview } from "@/lib/skill-invocation";
import { MessageText } from "./message-text";
import s from "./message-timeline.module.css";

export function SkillInvocationMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={s.skillInvocation} data-skill-invocation="true">
      {!expanded ? (
        <div className={s.skillInvocationPreview}>{skillInvocationPreview(text)}</div>
      ) : null}
      <Collapsible open={expanded} speed="fast">
        <div className={s.skillInvocationBody}>
          <MessageText text={text} />
        </div>
      </Collapsible>
      <button
        type="button"
        className={s.skillInvocationToggle}
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        <CollapsibleChevron open={expanded} size={12} speed="fast" />
        {expanded ? "收起技能内容" : "展开技能内容"}
      </button>
    </div>
  );
}
