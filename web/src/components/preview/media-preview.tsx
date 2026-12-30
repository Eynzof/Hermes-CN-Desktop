import { useEffect, useState, type SyntheticEvent } from "react";
import { AiAudioIcon, AiVideoIcon, NavExternalIcon, SysWarnIcon } from "@hermes/icons";
import s from "./media-preview.module.css";

export interface MediaPreviewProps {
  filePath: string;
  kind: "video" | "audio";
  streamUrl: string | null;
  onOpenExternal?: (path: string) => void;
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

function describeMediaError(
  kind: "video" | "audio",
  mediaError: MediaError | null | undefined,
): string {
  const code = mediaError?.code ?? 0;
  if (code === 3 || code === 4) {
    return kind === "video"
      ? "当前内置播放器不支持该视频编码格式（常见如 H.265 / HEVC、ProRes 或未封装音轨），请使用系统默认播放器打开。"
      : "当前内置播放器不支持该音频编码格式，请使用系统默认应用打开。";
  }
  return "媒体流加载失败，请确认文件存在且未被占用，或改用系统默认应用打开。";
}

export function MediaPreview({
  filePath,
  kind,
  streamUrl,
  onOpenExternal,
}: MediaPreviewProps) {
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => {
    setPlaybackError(null);
  }, [filePath, streamUrl]);

  const handleMediaError = (
    event: SyntheticEvent<HTMLVideoElement | HTMLAudioElement>,
  ) => {
    setPlaybackError(describeMediaError(kind, event.currentTarget.error));
  };

  return (
    <div className={s.root} data-testid="media-preview" data-media-kind={kind}>
      <div className={s.toolbar}>
        <span className={s.badge}>
          {kind === "video" ? (
            <AiVideoIcon size={12} aria-hidden="true" />
          ) : (
            <AiAudioIcon size={12} aria-hidden="true" />
          )}
          {kind === "video" ? "视频流预览" : "音频流预览"}
        </span>
        {onOpenExternal && streamUrl && !playbackError ? (
          <button
            type="button"
            className={s.actionBtn}
            onClick={() => onOpenExternal(filePath)}
          >
            <NavExternalIcon size={12} aria-hidden="true" />
            用系统默认应用打开
          </button>
        ) : null}
      </div>

      <div className={s.stage}>
        {!streamUrl ? (
          <div className={s.errorBox} role="status">
            <SysWarnIcon size={24} aria-hidden="true" />
            <div className={s.errorTitle}>暂无法建立本地流式预览地址</div>
            <div>当前环境尚未启用工作区本地回环预览服务，可点击下方按钮使用系统默认应用播放。</div>
            {onOpenExternal ? (
              <button
                type="button"
                className={s.actionBtn}
                onClick={() => onOpenExternal(filePath)}
              >
                <NavExternalIcon size={12} aria-hidden="true" />
                用系统默认应用打开
              </button>
            ) : null}
          </div>
        ) : playbackError ? (
          <div className={s.errorBox} role="alert" data-testid="media-preview-error">
            <SysWarnIcon size={24} aria-hidden="true" />
            <div className={s.errorTitle}>无法直接播放此媒体文件</div>
            <div>{playbackError}</div>
            {onOpenExternal ? (
              <button
                type="button"
                className={s.actionBtn}
                onClick={() => onOpenExternal(filePath)}
              >
                <NavExternalIcon size={12} aria-hidden="true" />
                用系统默认应用打开
              </button>
            ) : null}
          </div>
        ) : kind === "video" ? (
          <video
            key={streamUrl}
            className={s.video}
            data-testid="media-preview-video"
            src={streamUrl}
            controls
            preload="metadata"
            onError={handleMediaError}
          />
        ) : (
          <div className={s.audioCard}>
            <AiAudioIcon size={24} aria-hidden="true" />
            <div className={s.audioTitle}>{basename(filePath)}</div>
            <audio
              key={streamUrl}
              className={s.audio}
              data-testid="media-preview-audio"
              src={streamUrl}
              controls
              preload="metadata"
              onError={handleMediaError}
            />
          </div>
        )}
      </div>
    </div>
  );
}
