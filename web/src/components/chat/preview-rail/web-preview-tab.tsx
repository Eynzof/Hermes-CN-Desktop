import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useEffect, useState } from "react";
import { DocHtmlIcon, ImRefreshIcon } from "@hermes/icons";
import { isPreviewableUrl } from "@/lib/preview-rail";
import s from "./preview-rail.module.css";

interface WebPreviewTabProps {
  /** Committed URL loaded in the iframe (persisted per session by the rail). */
  url: string;
  onUrlChange: (url: string) => void;
}

// Sandboxed web preview. `frame-src` in tauri.conf.json must allow the target
// origin (local dev servers: http://localhost:* / http://127.0.0.1:*).
export function WebPreviewTab({ url, onUrlChange }: WebPreviewTabProps) {
  const [draft, setDraft] = useState(url);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setDraft(url);
  }, [url]);

  const valid = isPreviewableUrl(draft);

  const load = () => {
    if (!valid) return;
    onUrlChange(draft.trim());
    setReloadKey((k) => k + 1);
  };

  return (
    <>
      <div className={s.bar}>
        <input
          className={s.input}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposingKeyboardEvent(e)) return;
            if (e.key === "Enter") load();
          }}
          placeholder="http://127.0.0.1:5173"
          aria-label="预览网址"
          spellCheck={false}
        />
        <button type="button" className={s.iconBtn} onClick={load} disabled={!valid}>
          <DocHtmlIcon size={12} aria-hidden />
          打开
        </button>
        <button
          type="button"
          className={s.iconBtn}
          onClick={() => setReloadKey((k) => k + 1)}
          disabled={!url}
          title="刷新"
          aria-label="刷新预览"
        >
          <ImRefreshIcon size={12} aria-hidden />
        </button>
      </div>
      {url ? (
        <iframe
          key={`${url}#${reloadKey}`}
          className={s.iframe}
          src={url}
          title="网页预览"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          referrerPolicy="no-referrer"
        />
      ) : (
        <div className={s.empty}>
          <DocHtmlIcon size={24} aria-hidden />
          <p>输入一个本地网址（比如开发服务器 http://127.0.0.1:5173），就能在这里预览。</p>
        </div>
      )}
    </>
  );
}
