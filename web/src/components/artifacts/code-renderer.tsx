import { lazy, Suspense, useState } from "react";
import { ChatCopyIcon, ChatWrapIcon, CtrlCheckIcon } from "@hermes/icons";
import { LoadingState } from "@hermes/shared-ui";
import { editorLanguageLabel } from "@/components/chat/code-editor/language-meta";
import s from "./artifacts.module.css";

const LazyCodeEditor = lazy(() =>
  import("@/components/chat/code-editor/code-editor").then((mod) => ({
    default: mod.CodeEditor,
  })),
);

export interface CodeRendererProps {
  value: string;
  filePath: string;
  language?: string | null;
  ariaLabel?: string;
}

function resolveEditorPath(filePath: string, language?: string | null): string {
  if (filePath.includes(".")) return filePath;
  const lang = (language ?? "").trim().toLowerCase();
  if (!lang) return filePath || "snippet.txt";
  return `${filePath || "snippet"}.${lang}`;
}

export function CodeRenderer({ value, filePath, language, ariaLabel }: CodeRendererProps) {
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const resolvedPath = resolveEditorPath(filePath, language);
  const langLabel = editorLanguageLabel(resolvedPath) || (language ? language.toUpperCase() : "纯文本");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <div className={s.codeWrap} data-testid="artifact-code-renderer">
      <div className={s.subToolbar}>
        <div className={s.actionGroup}>
          <span className={s.assetBadge}>{langLabel}</span>
          <span className={s.zoomLabel}>{value.split("\n").length} 行</span>
        </div>
        <div className={s.actionGroup}>
          <button
            type="button"
            className={s.actionBtn}
            data-active={wrap ? "true" : undefined}
            aria-pressed={wrap}
            onClick={() => setWrap((v) => !v)}
          >
            <ChatWrapIcon size={12} aria-hidden="true" />
            {wrap ? "已自动换行" : "自动换行"}
          </button>
          <button type="button" className={s.actionBtn} onClick={() => void handleCopy()}>
            {copied ? <CtrlCheckIcon size={12} aria-hidden="true" /> : <ChatCopyIcon size={12} aria-hidden="true" />}
            {copied ? "已复制" : "复制代码"}
          </button>
        </div>
      </div>

      <Suspense fallback={<LoadingState variant="block" label="正在加载代码高亮引擎…" />}>
        <LazyCodeEditor
          key={`${resolvedPath}:${value.length}`}
          className={s.codeEditorFill}
          value={value}
          filePath={resolvedPath}
          readOnly
          wrap={wrap}
          ariaLabel={ariaLabel ?? "产物代码预览"}
        />
      </Suspense>
    </div>
  );
}
