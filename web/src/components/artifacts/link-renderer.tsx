import { useState } from "react";
import {
  ChatCopyIcon,
  CtrlCheckIcon,
  DocLinkIcon,
  NavExternalIcon,
} from "@hermes/icons";
import { openArtifactUrlInBrowser } from "@/hooks/use-artifacts";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./artifacts.module.css";

export interface LinkRendererProps {
  title: string;
  url: string | null;
  summary?: string | null;
  onNotice?: (tone: "ok" | "error" | "info", message: string) => void;
}

export function LinkRenderer({ title, url, summary, onNotice }: LinkRendererProps) {
  const [copied, setCopied] = useState(false);
  const safeUrl = url?.trim() || "";
  const isHttps = /^https:\/\/[^\s]+$/i.test(safeUrl);

  const handleCopy = async () => {
    if (!safeUrl) return;
    try {
      await navigator.clipboard.writeText(safeUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  const handleOpen = async () => {
    if (!safeUrl) return;
    try {
      await openArtifactUrlInBrowser(safeUrl);
    } catch (error) {
      onNotice?.("error", formatOperationError(error, "打开外链"));
    }
  };

  return (
    <div className={s.linkWrap} data-testid="artifact-link-renderer">
      <div className={s.linkCard}>
        <div className={s.linkTitle}>
          <DocLinkIcon size={16} aria-hidden="true" />
          <span>{title}</span>
        </div>
        {summary ? <div className={s.linkSummary}>{summary}</div> : null}
        <div className={s.linkUrl}>{safeUrl || "未提供链接地址"}</div>
        {!isHttps && safeUrl ? (
          <div className={s.sandboxError}>安全策略仅允许通过系统浏览器打开合法的 https:// 外链。</div>
        ) : null}
        <div className={s.linkActions}>
          <button
            type="button"
            className={s.actionBtn}
            disabled={!isHttps}
            onClick={() => void handleOpen()}
          >
            <NavExternalIcon size={12} aria-hidden="true" />
            在浏览器中打开
          </button>
          <button
            type="button"
            className={s.actionBtn}
            disabled={!safeUrl}
            onClick={() => void handleCopy()}
          >
            {copied ? <CtrlCheckIcon size={12} aria-hidden="true" /> : <ChatCopyIcon size={12} aria-hidden="true" />}
            {copied ? "已复制链接" : "复制链接"}
          </button>
        </div>
      </div>
    </div>
  );
}
