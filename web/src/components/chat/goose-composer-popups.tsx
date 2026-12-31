import type { RefObject } from "react";
import {
  AiGitBranchIcon,
  AiSkillsIcon,
  ChatMentionIcon,
  DocFolderIcon,
  DocHtmlIcon,
  DocMarkdownIcon,
  ImChatBubbleIcon,
  NavAgentIcon,
} from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import type { ComposerSkillCandidate } from "@/lib/composer-skills";
import type { MentionCandidate, MentionKind } from "@/lib/composer-mentions";
import type { SlashCommandEntry } from "@/lib/slash-catalog";
import type { ComposerSkillPickerProps } from "./composer-types";
import s from "./goose-composer.module.css";
import t from "./goose-composer-slash-templates.module.css";

function MentionIcon({ kind }: { kind: MentionKind }) {
  switch (kind) {
    case "folder": return <DocFolderIcon aria-hidden="true" />;
    case "url": return <DocHtmlIcon aria-hidden="true" />;
    case "git": return <AiGitBranchIcon aria-hidden="true" />;
    case "session": return <ImChatBubbleIcon aria-hidden="true" />;
    case "file": return <DocMarkdownIcon aria-hidden="true" />;
    case "agent": return <NavAgentIcon aria-hidden="true" />;
    default: return <ChatMentionIcon aria-hidden="true" />;
  }
}

export interface ComposerPopupPanelsProps {
  skillPanelOpen: boolean;
  isSkillMode: boolean;
  skillPicker?: ComposerSkillPickerProps;
  commandCandidates: readonly SlashCommandEntry[];
  skillCandidates: readonly ComposerSkillCandidate[];
  skillActiveIndex: number;
  slashListRef: RefObject<HTMLDivElement | null>;
  onSkillHover: (index: number) => void;
  onSelectCommand: (candidate: SlashCommandEntry) => void;
  onSelectTemplate?: (fill: string) => void;
  onSelectSkill: (candidate: ComposerSkillCandidate) => void;
  mentionPanelOpen: boolean;
  mentionLoading: boolean;
  mentionCandidates: readonly MentionCandidate[];
  mentionActiveIndex: number;
  mentionListRef: RefObject<HTMLDivElement | null>;
  onMentionHover: (index: number) => void;
  onSelectMention: (candidate: MentionCandidate) => void;
}

export function ComposerPopupPanels({
  skillPanelOpen,
  isSkillMode,
  skillPicker,
  commandCandidates,
  skillCandidates,
  skillActiveIndex,
  slashListRef,
  onSkillHover,
  onSelectCommand,
  onSelectTemplate,
  onSelectSkill,
  mentionPanelOpen,
  mentionLoading,
  mentionCandidates,
  mentionActiveIndex,
  mentionListRef,
  onMentionHover,
  onSelectMention,
}: ComposerPopupPanelsProps) {
  const totalCandidates = commandCandidates.length + skillCandidates.length;
  const activeCommand =
    !isSkillMode && skillActiveIndex >= 0 && skillActiveIndex < commandCandidates.length
      ? commandCandidates[skillActiveIndex]
      : undefined;
  const activeTemplates = activeCommand?.templates ?? [];
  const hasGroupedCommands =
    !isSkillMode && commandCandidates.some((candidate) => Boolean(candidate.group));

  return (
    <>
      {skillPanelOpen ? (
        <div className={s.skillPanel} role="listbox" aria-label={isSkillMode ? "选择技能" : "斜杠命令"}>
          <div className={s.skillPanelHead}>
            <span>
              <AiSkillsIcon aria-hidden="true" />
              {isSkillMode ? "选择技能" : "斜杠命令"}
            </span>
            <small>Enter / Tab 选择，Esc 关闭</small>
          </div>
          {isSkillMode && skillPicker?.loading && totalCandidates === 0 ? (
            <LoadingState className={s.skillPanelState} variant="inline" label="正在读取已启用的技能…" />
          ) : isSkillMode && skillPicker?.error && totalCandidates === 0 ? (
            <div className={s.skillPanelState} data-tone="error">
              {skillPicker.error}
            </div>
          ) : isSkillMode && totalCandidates === 0 ? (
            <div className={s.skillPanelState}>没有匹配的技能</div>
          ) : totalCandidates > 0 ? (
            <div ref={slashListRef} className={s.skillList}>
              {commandCandidates.length > 0 && skillCandidates.length > 0 && !isSkillMode && !hasGroupedCommands ? (
                <div className={s.skillGroupHead} role="presentation">命令</div>
              ) : null}
              {commandCandidates.map((candidate, index) => {
                const groupLabel = hasGroupedCommands ? (candidate.group ?? "常用命令") : null;
                const prevGroupLabel =
                  hasGroupedCommands && index > 0
                    ? (commandCandidates[index - 1]?.group ?? "常用命令")
                    : null;
                const showGroupHead = Boolean(groupLabel && groupLabel !== prevGroupLabel);
                return (
                  <div key={`cmd-${candidate.token}`}>
                    {showGroupHead ? (
                      <div className={s.skillGroupHead} role="presentation">{groupLabel}</div>
                    ) : null}
                    <button
                      type="button"
                      className={s.skillOption}
                      data-active={index === skillActiveIndex}
                      data-kind="command"
                      role="option"
                      aria-selected={index === skillActiveIndex}
                      onMouseEnter={() => onSkillHover(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => onSelectCommand(candidate)}
                    >
                      <span className={s.skillCommand}>
                        {candidate.command}
                        {candidate.argsHint ? ` ${candidate.argsHint}` : ""}
                      </span>
                      <span className={s.skillMain}>
                        <span className={s.skillName}>{candidate.displayName}</span>
                        <span className={s.skillDesc}>{candidate.description}</span>
                      </span>
                      <span className={s.skillMeta}>{candidate.category}</span>
                    </button>
                  </div>
                );
              })}
              {skillCandidates.length > 0 && !isSkillMode ? (
                <div className={s.skillGroupHead} role="presentation">技能</div>
              ) : null}
              {skillCandidates.map((candidate, index) => {
                const combinedIndex = commandCandidates.length + index;
                return (
                  <button
                    key={candidate.skill.name}
                    type="button"
                    className={s.skillOption}
                    data-active={combinedIndex === skillActiveIndex}
                    data-kind="skill"
                    role="option"
                    aria-selected={combinedIndex === skillActiveIndex}
                    onMouseEnter={() => onSkillHover(combinedIndex)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onSelectSkill(candidate)}
                  >
                    <span className={s.skillCommand}>{candidate.command}</span>
                    <span className={s.skillMain}>
                      <span className={s.skillName}>{candidate.displayName}</span>
                      <span className={s.skillDesc}>{candidate.description}</span>
                    </span>
                    <span className={s.skillMeta}>
                      {candidate.originLabel} · {candidate.categoryLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {activeTemplates.length > 0 && onSelectTemplate ? (
            <div className={t.slashTemplates} data-testid="slash-templates-bar">
              <span className={t.slashTemplatesLabel}>快捷模板</span>
              {activeTemplates.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  className={t.templateChip}
                  title={tpl.fill}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelectTemplate(tpl.fill)}
                >
                  <span>{tpl.label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {mentionPanelOpen ? (
        <div className={s.skillPanel} role="listbox" aria-label="插入引用">
          <div className={s.skillPanelHead}>
            <span>
              <ChatMentionIcon aria-hidden="true" />
              插入引用
            </span>
            <small>Enter / Tab 选择，Esc 关闭</small>
          </div>
          {mentionLoading && mentionCandidates.length === 0 ? (
            <LoadingState className={s.skillPanelState} variant="inline" label="正在搜索…" />
          ) : mentionCandidates.length === 0 ? (
            <div className={s.skillPanelState}>没有匹配的引用</div>
          ) : (
            <div ref={mentionListRef} className={s.skillList}>
              {mentionCandidates.map((candidate, index) => (
                <button
                  key={`${candidate.kind}-${candidate.insertText}-${index}`}
                  type="button"
                  className={s.skillOption}
                  data-active={index === mentionActiveIndex}
                  data-kind="mention"
                  role="option"
                  aria-selected={index === mentionActiveIndex}
                  onMouseEnter={() => onMentionHover(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelectMention(candidate)}
                >
                  <span className={s.skillCommand}>
                    <MentionIcon kind={candidate.kind} />
                  </span>
                  <span className={s.skillMain}>
                    <span className={s.skillName}>{candidate.display}</span>
                    {candidate.meta ? (
                      <span className={s.skillDesc}>{candidate.meta}</span>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}
