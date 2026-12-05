import { memo, useMemo, useState, type ReactNode } from "react";
import { Check, Circle, CircleDot, Minus } from "lucide-react";
import { CopyButton } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  KIND_LABEL,
  formatStepDuration,
  kindOf,
  previewLines,
  resolveTool,
  stepText,
  toolCallParts,
  toolResultParts,
  type DiffRow,
  type ToolEvent,
  type ToolPart,
} from "@/lib/activity";
import { Collapse } from "./collapse";
import s from "./tool-step-detail.module.css";

/** 代码、输出默认显示的行数；diff 默认显示的行数。 */
const PREVIEW_LINES = 16;
const PREVIEW_DIFF_ROWS = 40;

function MoreToggle({ hidden, open, onToggle }: { hidden: number; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={s.more} onClick={onToggle} aria-expanded={open}>
      {open ? "收起" : `展开 · 还有 ${hidden} 行`}
    </button>
  );
}

function Copy({ text }: { text: string }) {
  return (
    <CopyButton text={text} variant="ghost" size="xs" className={s.copy} copiedLabel="已复制">
      复制
    </CopyButton>
  );
}

/** 等宽文本块：超过 PREVIEW_LINES 行时先收起。copyText：剪短显示时复制完整原文。 */
export function TextBlock({
  text,
  tone,
  label,
  copyText,
}: {
  text: string;
  tone?: "failed" | "command";
  label?: string;
  copyText?: string;
}) {
  const [open, setOpen] = useState(false);
  const { shown, hidden } = useMemo(() => previewLines(text, PREVIEW_LINES), [text]);
  return (
    <div className={s.block} data-tone={tone}>
      <div className={s.blockBar}>
        {label ? <span className={s.blockLabel}>{label}</span> : <span />}
        <Copy text={copyText ?? text} />
      </div>
      <pre className={s.pre}>{open ? text : shown}</pre>
      {hidden > 0 ? <MoreToggle hidden={hidden} open={open} onToggle={() => setOpen((v) => !v)} /> : null}
    </div>
  );
}

function fence(text: string): string {
  const longest = Math.max(2, ...Array.from(text.matchAll(/`+/g), (m) => m[0].length));
  return "`".repeat(longest + 1);
}

/**
 * 带语言的代码交给聊天同款 Markdown 渲染（同一套高亮），外框、语言标签、复制按钮用本面板的；
 * 超长时先只渲染前几行。full：剪短显示的 JSON 复制时给完整原文。
 */
function CodePart({ text, lang, startLine, full }: { text: string; lang?: string; startLine?: number; full?: string }) {
  const [open, setOpen] = useState(false);
  const { shown, hidden } = useMemo(() => previewLines(text, PREVIEW_LINES), [text]);
  if (!lang || lang === "sh") {
    return (
      <TextBlock
        text={text}
        copyText={full}
        tone={lang === "sh" ? "command" : undefined}
        label={lang === "sh" ? "命令" : undefined}
      />
    );
  }
  const body = open ? text : shown;
  const marker = fence(body);
  const label = startLine !== undefined && startLine > 1 ? `${lang} · 从第 ${startLine} 行起` : lang;
  return (
    <div className={s.block} data-kind="code">
      <div className={s.blockBar}>
        <span className={s.blockLabel}>{label}</span>
        <Copy text={full ?? text} />
      </div>
      <div className={s.highlighted}>
        <MarkdownText text={`${marker}${lang}\n${body}\n${marker}`} />
      </div>
      {hidden > 0 ? <MoreToggle hidden={hidden} open={open} onToggle={() => setOpen((v) => !v)} /> : null}
    </div>
  );
}

const CHECK_MARK = { done: "[x]", active: "[-]", pending: "[ ]", cancelled: "[~]" } as const;

function DiffPart({ rows }: { rows: DiffRow[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? rows : rows.slice(0, PREVIEW_DIFF_ROWS);
  const hidden = rows.length - shown.length;
  const added = rows.filter((r) => r.mark === "+").length;
  const removed = rows.filter((r) => r.mark === "-").length;
  return (
    <div className={s.block}>
      <div className={s.blockBar}>
        <span className={s.blockLabel}>
          <span className={s.added}>+{added}</span> <span className={s.removed}>−{removed}</span>
        </span>
        <Copy text={rows.map((r) => `${r.mark === "@" ? "" : r.mark}${r.text}`).join("\n")} />
      </div>
      <div className={s.diff} role="table" aria-label="改动">
        {shown.map((row, i) => (
          <div key={i} className={s.diffRow} data-mark={row.mark} role="row">
            <span className={s.diffMark} aria-hidden="true">
              {row.mark === "@" ? "" : row.mark}
            </span>
            <span className={s.diffText}>{row.text || " "}</span>
          </div>
        ))}
      </div>
      {hidden > 0 || open ? <MoreToggle hidden={rows.length - PREVIEW_DIFF_ROWS} open={open} onToggle={() => setOpen((v) => !v)} /> : null}
    </div>
  );
}

const CHECK_ICON = { done: Check, active: CircleDot, pending: Circle, cancelled: Minus } as const;

function PartView({ part }: { part: ToolPart }): ReactNode {
  switch (part.kind) {
    case "code":
      return <CodePart text={part.text} lang={part.lang} startLine={part.startLine} full={part.full} />;
    case "path":
      return (
        <div className={s.path}>
          <span className={s.pathText}>{part.path}</span>
          {part.extra ? <span className={s.pathExtra}>· {part.extra}</span> : null}
          <Copy text={part.path} />
        </div>
      );
    case "diff":
      return <DiffPart rows={part.rows} />;
    case "facts":
      return (
        <div className={s.facts}>
          {part.items.map((item, i) => (
            <span key={i} className={s.fact}>
              <span className={s.factKey}>{item.key}</span>
              {item.value !== undefined ? <span className={s.factValue}>{item.value}</span> : null}
            </span>
          ))}
        </div>
      );
    case "checklist": {
      const done = part.items.filter((item) => item.status === "done").length;
      return (
        <div className={s.block} data-kind="checklist">
          <div className={s.blockBar}>
            <span className={s.blockLabel}>
              清单 {done}/{part.items.length}
            </span>
            <Copy text={part.items.map((item) => `- ${CHECK_MARK[item.status]} ${item.text}`).join("\n")} />
          </div>
          <ul className={s.checklist}>
            {part.items.map((item, i) => {
              const Icon = CHECK_ICON[item.status];
              return (
                <li key={i} className={s.checkItem} data-status={item.status}>
                  <Icon className={s.checkIcon} size={16} aria-hidden="true" />
                  <span>{item.text}</span>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }
    case "fields":
      return (
        <dl className={s.fields}>
          {part.rows.map((row) =>
            row.form === "short" ? (
              <div key={row.key} className={s.fieldShort}>
                <dt className={s.fieldKey}>{row.key}</dt>
                <dd className={s.fieldValue}>{row.value}</dd>
              </div>
            ) : (
              <div key={row.key} className={s.fieldLong}>
                <dt className={s.fieldKey}>{row.key}</dt>
                <dd className={s.fieldBlock}>
                  <TextBlock text={row.value} copyText={row.full} label={row.form === "json" ? "JSON" : undefined} />
                </dd>
              </div>
            ),
          )}
        </dl>
      );
    case "lead":
      return <div className={s.lead}>{part.text}</div>;
    case "markdown":
      return (
        <div className={s.markdown}>
          <MarkdownText text={part.text} />
        </div>
      );
    case "output":
      return <TextBlock text={part.text} tone={part.failed ? "failed" : undefined} label={part.failed ? "错误输出" : "输出"} />;
    case "none":
      return <div className={s.none}>{part.text}</div>;
  }
}

function Parts({ parts }: { parts: ToolPart[] }) {
  return (
    <>
      {parts.map((part, i) => (
        <PartView key={i} part={part} />
      ))}
    </>
  );
}

/** 子 agent 里的调用：一行一个，可再展开。 */
function SubSteps({ events }: { events: ToolEvent[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className={s.sub}>
      <div className={s.caption}>子 agent 里的 {events.length} 个调用</div>
      {events.map((event) => {
        const kind = kindOf(resolveTool(event.name, event.args).name);
        const expanded = open === event.id;
        return (
          <div key={event.id}>
            <button
              type="button"
              className={s.subRow}
              data-status={event.status}
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : event.id)}
            >
              <span className={s.subLabel}>{KIND_LABEL[kind]}</span>
              <span className={s.subText}>{stepText(event)}</span>
              <span className={s.subMeta}>{event.status === "error" ? "失败" : event.status === "running" ? "进行中" : formatStepDuration(event.durationMs)}</span>
            </button>
            <Collapse open={expanded}>{() => <ToolStepDetail event={event} />}</Collapse>
          </div>
        );
      })}
    </div>
  );
}

export interface ToolStepDetailProps {
  event: ToolEvent;
  /** 这一步派出的子 agent 里的调用。 */
  childEvents?: ToolEvent[];
}

/** 再展开一步：调用（命令/补丁/参数）和结果（输出/diff/字段）。 */
export const ToolStepDetail = memo(function ToolStepDetail({ event, childEvents = [] }: ToolStepDetailProps) {
  const result = useMemo(() => toolResultParts(event), [event]);
  const call = useMemo(() => {
    const parts = toolCallParts(event);
    // 结果里已经有真正落盘的 diff 时，调用里由 old/new 拼出来的那份就不重复显示。
    return result.some((part) => part.kind === "diff") ? parts.filter((part) => part.kind !== "diff") : parts;
  }, [event, result]);
  return (
    <div className={s.detail}>
      <Parts parts={call} />
      {event.status === "running" ? (
        <div className={s.none}>还在运行，结果出来后显示在这里</div>
      ) : result.length > 0 ? (
        <>
          <div className={s.caption}>结果</div>
          <Parts parts={result} />
        </>
      ) : null}
      {childEvents.length > 0 ? <SubSteps events={childEvents} /> : null}
    </div>
  );
});
