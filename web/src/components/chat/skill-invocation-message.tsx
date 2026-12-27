import { useState } from "react";
import { CtrlChevronDownIcon, CtrlChevronUpIcon } from "@hermes/icons";

import { skillInvocationPreview } from "@/lib/skill-invocation";
import { MessageText } from "./message-text";
import s from "./message-timeline.module.css";

export function SkillInvocationMessage({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={s.skillInvocation} data-skill-invocation="true">
      {expanded ? (
        <div className={s.skillInvocationBody}>
          <MessageText text={text} />
        </div>
      ) : (
        <div className={s.skillInvocationPreview}>{skillInvocationPreview(text)}</div>
      )}
      <button
        type="button"
        className={s.skillInvocationToggle}
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        {expanded ? <CtrlChevronUpIcon size={16} aria-hidden="true" /> : <CtrlChevronDownIcon size={16} aria-hidden="true" />}
        {expanded ? "收起技能内容" : "展开技能内容"}
      </button>
    </div>
  );
}
