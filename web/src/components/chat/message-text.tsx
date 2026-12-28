import { lazy, Suspense } from "react";
import { useSmoothStreamingText } from "@/hooks/use-smooth-stream-text";
import s from "./message-timeline.module.css";

interface MessageTextProps {
  text: string;
  streaming?: boolean;
  messageId?: string;
}

const MarkdownText = lazy(() =>
  import("./markdown-renderer").then((module) => ({
    default: module.MarkdownText,
  })),
);

function InlineText({ text }: Pick<MessageTextProps, "text">) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return <code key={index}>{part.slice(1, -1)}</code>;
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

function PlainMessageText({ text }: Pick<MessageTextProps, "text">) {
  const blocks = text.split(/```/g);

  return (
    <>
      {blocks.map((block, index) => {
        const isCode = index % 2 === 1;
        if (isCode) {
          const lines = block.replace(/^\w+\n/, "").trimEnd();
          return (
            <pre key={index} className={s.codeBlock}>
              <code>{lines}</code>
            </pre>
          );
        }

        return block
          .split(/\n{2,}/)
          .filter((paragraph) => paragraph.length > 0)
          .map((paragraph, paragraphIndex) => (
            <p key={`${index}-${paragraphIndex}`}>
              <InlineText text={paragraph} />
            </p>
          ));
      })}
    </>
  );
}

export function MessageText({ text, streaming = false, messageId }: MessageTextProps) {
  const displayedText = useSmoothStreamingText(text, streaming, messageId);
  return (
    <div className={s.messageText} data-markdown-surface="message">
      <Suspense fallback={<PlainMessageText text={displayedText} />}>
        <MarkdownText text={displayedText} streaming={streaming} />
      </Suspense>
    </div>
  );
}
