import { NavAgentIcon } from "@hermes/icons";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { useAgents } from "@/hooks/use-agents";
import type { TeammateIncoming, TeammateReplies, TeammateReply } from "@/lib/bots/teammate-messages";
import s from "./bots.module.css";

/** 内核给的失败原因是英文句子；常见的几种换成中文，其余照原样放在详情里。 */
export function teammateFailureText(outcome: string): string {
  if (/within the wait/i.test(outcome)) return "对方还没回完，之后回了也不会再通知这边。";
  if (/cancelled/i.test(outcome)) return "这次请求被取消了。";
  if (/not reachable|runtime_unavailable|not ready|NOT sent/i.test(outcome)) return "没送到：对方当时不在线（内核网关没在运行）。";
  if (/without replying/i.test(outcome)) return "对方处理完了，但没有回复内容。";
  return "没有收到回复。";
}

/** 智能体之间互发的消息，画成带署名的卡片。一次发给几个智能体的，每个智能体一张。 */
export function TeammateCard({ message }: { message: TeammateIncoming | TeammateReply | TeammateReplies }) {
  if (message.kind === "replies") {
    return (
      <div className={s.teammateGroup}>
        {message.replies.map((reply, index) => <TeammateReplyCard key={`${reply.handle}-${index}`} message={reply} />)}
      </div>
    );
  }
  if (message.kind === "incoming") {
    return (
      <div className={s.teammateCard} data-kind="incoming">
        <div className={s.teammateHead}>
          <NavAgentIcon size={12} aria-hidden="true" />
          <span>
            <span className={s.teammateName}>{message.name}</span> 发来消息
          </span>
          <span className={s.teammateHandle}>@{message.handle}</span>
          {message.notifyOnly ? <span>· 不用回复</span> : null}
        </div>
        <div className={s.teammateBody}>
          <MarkdownText text={message.body} />
        </div>
      </div>
    );
  }
  return <TeammateReplyCard message={message} />;
}

function TeammateReplyCard({ message }: { message: TeammateReply }) {
  const { agents } = useAgents();
  const agent = agents.find((candidate) => candidate.handle === message.handle || candidate.name === message.handle);
  const name = agent?.label ?? (message.handle ? `@${message.handle}` : "对方");
  const failed = message.failed || !message.reply;
  return (
    <div className={s.teammateCard} data-kind="reply" data-failed={failed ? "true" : undefined}>
      <div className={s.teammateHead}>
        <NavAgentIcon size={12} aria-hidden="true" />
        <span>
          <span className={s.teammateName}>{name}</span> {failed ? "没有回复" : "回复了"}
        </span>
        {agent && message.handle ? <span className={s.teammateHandle}>@{message.handle}</span> : null}
      </div>
      {message.reply ? (
        <div className={s.teammateBody}>
          <MarkdownText text={message.reply} />
        </div>
      ) : null}
      {failed ? (
        <div className={s.teammateDetail} title={message.outcome}>
          {teammateFailureText(message.outcome)}
        </div>
      ) : null}
    </div>
  );
}
