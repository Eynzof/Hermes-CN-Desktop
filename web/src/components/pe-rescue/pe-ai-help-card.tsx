import { useEffect, useState } from "react";
import { ChatCopyIcon, CtrlCheckIcon, SysShieldOkIcon, UiEyeIcon } from "@hermes/icons";
import type { RescuePromptResult } from "@hermes/protocol";
import { Button, CloseButton, Dialog } from "@hermes/shared-ui";
import {
  buildExternalAiRescuePrompt,
  copyTextToClipboard,
  getPeColdStartContext,
} from "@/lib/pe-rescue-bridge";
import { formatOperationError } from "@/lib/error-normalizer";
import s from "./pe-rescue.module.css";

export function PeAiHelpCard() {
  const [hidePaths, setHidePaths] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState("");
  const [copyError, setCopyError] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewData, setPreviewData] = useState<RescuePromptResult | null>(null);
  const [previewError, setPreviewError] = useState("");

  async function fetchPrompt(nextHidePaths: boolean): Promise<RescuePromptResult> {
    const mode = nextHidePaths ? "redacted_share" : "local_agent";
    const coldStart = getPeColdStartContext();
    const frontendError = coldStart?.frontendError?.trim() || undefined;
    return buildExternalAiRescuePrompt(
      frontendError ? { mode, frontendError } : { mode },
    );
  }

  useEffect(() => {
    if (!previewOpen) return;
    let active = true;
    setPreviewLoading(true);
    setPreviewError("");
    void fetchPrompt(hidePaths)
      .then((data) => {
        if (!active) return;
        setPreviewData(data);
      })
      .catch((error) => {
        if (!active) return;
        setPreviewError(formatOperationError(error, "生成排查说明"));
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [previewOpen, hidePaths]);

  async function handleCopy(nextHidePaths = hidePaths) {
    setCopying(true);
    setCopyError("");
    setCopiedFeedback("");
    try {
      const targetMode = nextHidePaths ? "redacted_share" : "local_agent";
      const result =
        previewOpen && previewData?.mode === targetMode
          ? previewData
          : await fetchPrompt(nextHidePaths);
      setPreviewData(result);
      const copied = await copyTextToClipboard(result.prompt);
      if (!copied) {
        setCopyError("未能写入剪贴板，请点击「预览内容」后手动复制。");
        return;
      }
      setCopiedFeedback(
        nextHidePaths
          ? "已复制排查说明（已隐藏文件夹路径、密码与聊天内容）"
          : "已复制排查说明，可直接粘贴给 AI 工具",
      );
    } catch (error) {
      setCopyError(formatOperationError(error, "生成排查说明"));
    } finally {
      setCopying(false);
    }
  }

  return (
    <section className={s.card} aria-label="让电脑里的其他 AI 帮你排查">
      <span className={s.cardKicker}>第二步 · 若仍打不开</span>
      <h2 className={s.cardTitle}>让电脑里的其他 AI 帮你排查</h2>
      <p className={s.cardDesc}>
        如果你装了豆包、Claude、Cursor、Codex 等 AI 工具，点一下复制排查说明，直接粘贴发给它就行（密码和聊天内容已自动隐藏）。
      </p>

      <div className={s.cardActions}>
        <Button
          variant="soft"
          tone="neutral"
          size="lg"
          loading={copying}
          leadingIcon={<ChatCopyIcon size={16} aria-hidden="true" />}
          onClick={() => void handleCopy(hidePaths)}
        >
          复制排查说明给 AI
        </Button>
        <Button
          variant="ghost"
          size="md"
          leadingIcon={<UiEyeIcon size={16} aria-hidden="true" />}
          onClick={() => setPreviewOpen(true)}
        >
          预览内容
        </Button>
      </div>

      {copiedFeedback && (
        <div role="status" className={`${s.notice} ${s.noticeOk}`}>
          {copiedFeedback}
        </div>
      )}
      {copyError && (
        <div role="alert" className={`${s.notice} ${s.noticeWarn}`}>
          {copyError}
        </div>
      )}

      <div className={s.cardDivider} />
      <label className={s.checkRow}>
        <input
          className={s.checkInput}
          type="checkbox"
          checked={hidePaths}
          onChange={(event) => {
            setHidePaths(event.target.checked);
            setCopiedFeedback("");
          }}
        />
        <span className={s.checkBox} aria-hidden="true">
          <CtrlCheckIcon size={12} />
        </span>
        <span>发群聊或网页 AI 时同时隐藏文件夹路径</span>
      </label>

      <Dialog.Root open={previewOpen} onOpenChange={setPreviewOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className={s.dialogOverlay} />
          <Dialog.Content size="lg" className={s.dialogContent}>
            <Dialog.Header>
              <div>
                <Dialog.Title className={s.dialogTitle}>发给外部 AI 的排查说明</Dialog.Title>
                <Dialog.Description className={s.dialogSubtitle}>
                  复制后直接粘贴给豆包、Claude、Cursor 等 AI 工具即可，密码与聊天正文已自动隐藏。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <CloseButton aria-label="关闭窗口" />
              </Dialog.Close>
            </Dialog.Header>

            <div className={s.modalPrivacyBar}>
              <span className={`${s.pill} ${s.pillOk}`}>
                <SysShieldOkIcon size={12} aria-hidden="true" />
                <span>
                  {hidePaths
                    ? "已隐藏密码、聊天内容与本机文件夹路径"
                    : "已自动隐藏密码与聊天内容"}
                </span>
              </span>
              <label className={s.checkRow}>
                <input
                  className={s.checkInput}
                  type="checkbox"
                  checked={hidePaths}
                  onChange={(event) => {
                    setHidePaths(event.target.checked);
                    setCopiedFeedback("");
                  }}
                />
                <span className={s.checkBox} aria-hidden="true">
                  <CtrlCheckIcon size={12} />
                </span>
                <span>同时隐藏我的电脑文件夹路径</span>
              </label>
            </div>

            <Dialog.Body>
              {previewLoading ? (
                <div className={s.notice}>正在生成排查说明…</div>
              ) : previewError ? (
                <div role="alert" className={`${s.notice} ${s.noticeWarn}`}>
                  {previewError}
                </div>
              ) : (
                <pre className={s.promptPre}>{previewData?.prompt ?? ""}</pre>
              )}
            </Dialog.Body>

            <Dialog.Footer className={s.modalFoot}>
              <span className={s.modalFootNote}>
                排查说明只用于定位原因，不会删除或上传你的个人数据
              </span>
              <div className={s.modalFootActions}>
                <Dialog.Close asChild>
                  <Button variant="outline" size="sm">
                    关闭
                  </Button>
                </Dialog.Close>
                <Button
                  variant="solid"
                  tone="accent"
                  size="sm"
                  loading={copying}
                  disabled={previewLoading || Boolean(previewError)}
                  leadingIcon={<ChatCopyIcon size={12} aria-hidden="true" />}
                  onClick={() => void handleCopy(hidePaths)}
                >
                  复制排查说明
                </Button>
              </div>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
