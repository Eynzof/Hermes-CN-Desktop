import { useEffect, useState } from "react";
import {
  ChatBookmarkIcon,
  ChatCopyIcon,
  CtrlCheckIcon,
  CtrlCloseIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Alert, Button, Dialog, Drawer } from "@hermes/shared-ui";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import type { PersonaMarketItem } from "@/lib/persona-market";
import { formatChars } from "@/lib/soul-format";
import { getPersonaCategoryIcon } from "@/lib/soul-persona-icons";
import {
  PERSONA_OVERWRITE_DIALOG_DESCRIPTION,
  PERSONA_OVERWRITE_DIALOG_TITLE,
  sanitizeSoulCopy,
  shouldConfirmPersonaOverwrite,
} from "@/lib/soul-persona-identity";
import s from "./persona-preview-drawer.module.css";

interface PersonaPreviewDrawerProps {
  persona: PersonaMarketItem | null;
  prompt: string;
  loadingPrompt: boolean;
  error: string | null;
  profileLabel: string;
  currentSoul: string;
  dirty: boolean;
  applying: boolean;
  isPresetSaved: boolean;
  isApplied: boolean;
  onClose(): void;
  onApply(prompt: string, persona: PersonaMarketItem): Promise<void>;
  onApplyAndEdit(prompt: string, persona: PersonaMarketItem): Promise<void>;
  onSaveAsPreset(prompt: string, persona: PersonaMarketItem): Promise<void>;
}

export function PersonaPreviewDrawer({
  persona,
  prompt,
  loadingPrompt,
  error,
  profileLabel,
  currentSoul,
  dirty,
  applying,
  isPresetSaved,
  isApplied,
  onClose,
  onApply,
  onApplyAndEdit,
  onSaveAsPreset,
}: PersonaPreviewDrawerProps) {
  const [viewMode, setViewMode] = useState<"rendered" | "raw">("rendered");
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);
  const [lastFeedback, setLastFeedback] = useState<"applied" | "preset" | null>(null);
  const [pendingAction, setPendingAction] = useState<"apply" | "apply-and-edit" | null>(null);

  useEffect(() => {
    setViewMode("rendered");
    setCopied(false);
    setLocalError(null);
    setLastFeedback(null);
    setPendingAction(null);
  }, [persona?.id]);

  const Icon = getPersonaCategoryIcon(persona?.category);
  const displayError = localError || (error ? sanitizeSoulCopy(error) : null);

  const handleCopy = async () => {
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setLocalError("复制失败，请切换到原文后手动复制。");
    }
  };

  const runApply = async (mode: "apply" | "apply-and-edit") => {
    if (!persona || !prompt || applying) return;
    setLocalError(null);
    try {
      if (mode === "apply-and-edit") {
        await onApplyAndEdit(prompt, persona);
      } else {
        await onApply(prompt, persona);
        setLastFeedback("applied");
      }
      setPendingAction(null);
    } catch (err) {
      setLocalError(sanitizeSoulCopy(err instanceof Error ? err.message : String(err)));
    }
  };

  const requestApply = (mode: "apply" | "apply-and-edit") => {
    if (!persona || !prompt || applying) return;
    if (shouldConfirmPersonaOverwrite(currentSoul, dirty)) {
      setPendingAction(mode);
      return;
    }
    void runApply(mode);
  };

  const handleSavePreset = async () => {
    if (!persona || !prompt || savingPreset || isPresetSaved) return;
    setSavingPreset(true);
    setLocalError(null);
    try {
      await onSaveAsPreset(prompt, persona);
      setLastFeedback("preset");
    } catch (err) {
      setLocalError(sanitizeSoulCopy(err instanceof Error ? err.message : String(err)));
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <>
      <Drawer.Root
        open={persona !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingAction(null);
            onClose();
          }
        }}
      >
        <Drawer.Portal>
          <Drawer.Overlay />
          <Drawer.Content
            side="right"
            size="lg"
            className={s.drawer}
            aria-describedby="soul-persona-drawer-desc"
          >
            {persona && (
              <>
                <Drawer.Header className={s.header}>
                  <span className={s.iconBox} aria-hidden="true">
                    <Icon size={20} />
                  </span>
                  <div className={s.headText}>
                    <div className={s.metaRow}>
                      <span>{persona.categoryLabel}</span>
                      <span>·</span>
                      <span className={s.metaChars}>{formatChars(persona.characterCount)}</span>
                    </div>
                    <Drawer.Title className={s.title}>{persona.name}</Drawer.Title>
                    <Drawer.Description id="soul-persona-drawer-desc" className={s.description}>
                      {persona.description}
                    </Drawer.Description>
                  </div>
                  <Drawer.Close asChild>
                    <button
                      type="button"
                      className={s.closeButton}
                      aria-label="关闭人格详情"
                    >
                      <CtrlCloseIcon size={16} />
                    </button>
                  </Drawer.Close>
                </Drawer.Header>

                <div className={s.toolbar}>
                  <div className={s.switchGroup} role="tablist" aria-label="预览模式">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "rendered"}
                      data-active={viewMode === "rendered" ? "true" : undefined}
                      onClick={() => setViewMode("rendered")}
                    >
                      渲染预览
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewMode === "raw"}
                      data-active={viewMode === "raw" ? "true" : undefined}
                      onClick={() => setViewMode("raw")}
                    >
                      原文
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={!prompt || loadingPrompt}
                    leadingIcon={copied ? <CtrlCheckIcon size={12} /> : <ChatCopyIcon size={12} />}
                    onClick={() => void handleCopy()}
                  >
                    {copied ? "已复制" : "复制提示词"}
                  </Button>
                </div>

                <Drawer.Body className={s.body}>
                  {loadingPrompt ? (
                    <div className={s.state}>正在载入提示词…</div>
                  ) : prompt ? (
                    viewMode === "rendered" ? (
                      <MarkdownText text={prompt} />
                    ) : (
                      <pre className={s.raw}>{prompt}</pre>
                    )
                  ) : (
                    <div className={s.state}>提示词加载失败</div>
                  )}
                </Drawer.Body>

                {(displayError || isApplied || isPresetSaved) && (
                  <div className={s.feedbackWrap}>
                    {displayError ? (
                      <Alert tone="danger" size="sm">
                        {displayError}
                      </Alert>
                    ) : lastFeedback === "preset" && isPresetSaved ? (
                      <Alert tone="info" size="sm" icon={<CtrlCheckIcon size={16} />}>
                        已存为预设，可在顶部「预设」随时切换
                      </Alert>
                    ) : isApplied ? (
                      <Alert tone="info" size="sm" icon={<CtrlCheckIcon size={16} />}>
                        已设为「{profileLabel}」的当前人格
                      </Alert>
                    ) : isPresetSaved ? (
                      <Alert tone="info" size="sm" icon={<CtrlCheckIcon size={16} />}>
                        已存为预设，可在顶部「预设」随时切换
                      </Alert>
                    ) : null}
                  </div>
                )}

                <Drawer.Footer className={s.footer}>
                  <span className={s.footerHint}>应用后对新对话生效，原人格会保留在历史版本中</span>
                  <div className={s.footerActions}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!prompt || loadingPrompt || savingPreset || isPresetSaved}
                      loading={savingPreset}
                      leadingIcon={<ChatBookmarkIcon size={16} />}
                      onClick={() => void handleSavePreset()}
                    >
                      {isPresetSaved ? "已存为预设" : "存为预设"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!prompt || loadingPrompt || applying}
                      onClick={() => requestApply("apply-and-edit")}
                    >
                      应用并编辑
                    </Button>
                    <Button
                      type="button"
                      variant="solid"
                      tone="accent"
                      size="sm"
                      disabled={!prompt || loadingPrompt || applying}
                      loading={applying}
                      onClick={() => requestApply("apply")}
                    >
                      {applying ? "应用中…" : isApplied ? "再次应用" : "设为当前人格"}
                    </Button>
                  </div>
                </Drawer.Footer>
              </>
            )}
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>

      <Dialog.Root
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content
            className={s.confirmDialog}
            aria-describedby="soul-overwrite-description"
            data-testid="persona-overwrite-dialog"
          >
            <div className={s.confirmIcon} aria-hidden="true">
              <SysWarnIcon size={20} />
            </div>
            <Dialog.Title className={s.confirmTitle}>{PERSONA_OVERWRITE_DIALOG_TITLE}</Dialog.Title>
            <Dialog.Description id="soul-overwrite-description" className={s.confirmDesc}>
              {PERSONA_OVERWRITE_DIALOG_DESCRIPTION}
            </Dialog.Description>
            <div className={s.confirmContext}>
              <span>即将应用</span>
              <strong>{persona?.name ?? "所选人格"}</strong>
              <small>
                目标档案：{profileLabel}
                {dirty ? " · 有未保存改动" : ""}
              </small>
            </div>
            <div className={s.confirmActions}>
              <Button type="button" variant="outline" size="sm" onClick={() => setPendingAction(null)}>
                取消
              </Button>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="sm"
                loading={applying}
                disabled={applying}
                onClick={() => pendingAction && void runApply(pendingAction)}
              >
                {applying
                  ? "应用中…"
                  : pendingAction === "apply-and-edit"
                    ? "替换并编辑"
                    : "确认替换"}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
