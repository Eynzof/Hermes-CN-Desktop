// 点击 Hermes 头像弹出的资料卡（微信联系人卡形态）：大头像 + 名称 +
// 身份副行、当前模型信息，底部「发消息 / 编辑人格 / 更换头像」快捷入口。
// 卡内大头像可再次点击，弹出全屏遮罩放大查看（点击遮罩或 Esc 关闭）。
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useAtomValue } from "jotai";
import { AiSoulIcon, ChatImageAddIcon, ImChatBubbleIcon } from "@hermes/icons";
import { Popover } from "@hermes/shared-ui";
import {
  DEFAULT_ASSISTANT_BLOB_ID,
  assistantAvatarDataUrlAtom,
  assistantAvatarEffectiveAtom,
  assistantDisplayNameAtom,
} from "@/stores/ui";
import { BlobAvatar } from "@/components/bots/blob-avatar";
import s from "./assistant-profile-card.module.css";

interface AssistantProfileCardProps {
  /** 触发弹层的头像（作为 Popover.Trigger 渲染）。 */
  trigger: React.ReactNode;
  /** 当前会话使用的模型（可选，展示在信息区）。 */
  model?: string;
}

export function AssistantProfileCard({ trigger, model }: AssistantProfileCardProps) {
  const navigate = useNavigate();
  const displayName = useAtomValue(assistantDisplayNameAtom);
  const customAvatarDataUrl = useAtomValue(assistantAvatarDataUrlAtom);
  const avatarUrl = useAtomValue(assistantAvatarEffectiveAtom);
  const [avatarZoomOpen, setAvatarZoomOpen] = useState(false);

  return (
    <Popover.Root onOpenChange={(open) => { if (!open) setAvatarZoomOpen(false); }}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className={s.card}
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          role="dialog"
          aria-label={`${displayName} 资料卡`}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (avatarZoomOpen) {
              event.preventDefault();
              setAvatarZoomOpen(false);
            }
          }}
          onInteractOutside={(event) => {
            if (avatarZoomOpen) event.preventDefault();
          }}
        >
          <div className={s.head}>
            <button
              type="button"
              className={s.bigAvatarButton}
              onClick={() => setAvatarZoomOpen(true)}
              aria-label="放大查看头像"
              title="点击放大查看"
            >
              {customAvatarDataUrl ? (
                <img className={s.bigAvatar} src={customAvatarDataUrl} alt={`${displayName} 头像`} />
              ) : (
                <BlobAvatar id={DEFAULT_ASSISTANT_BLOB_ID} size={64} tier="hero" />
              )}
            </button>
            <div className={s.headText}>
              <div className={s.name}>{displayName}</div>
              <div className={s.sub}>爱为何物?</div>
            </div>
          </div>

          {avatarZoomOpen
            ? createPortal(
                <div
                  className={s.avatarZoomOverlay}
                  role="presentation"
                  onClick={() => setAvatarZoomOpen(false)}
                >
                  <img className={s.avatarZoomImage} src={avatarUrl} alt={`${displayName} 头像大图`} />
                </div>,
                document.body,
              )
            : null}

          {model ? (
            <>
              <div className={s.divider} />
              <div className={s.infoRow}>
                <span className={s.infoLabel}>模型</span>
                <span className={s.infoValue}>{model}</span>
              </div>
            </>
          ) : null}

          <div className={s.divider} />
          <div className={s.actions}>
            <button type="button" className={s.action} onClick={() => navigate("/")}>
              <ImChatBubbleIcon size={20} aria-hidden />
              <span>发消息</span>
            </button>
            <button type="button" className={s.action} onClick={() => navigate("/soul")}>
              <AiSoulIcon size={20} aria-hidden />
              <span>编辑人格</span>
            </button>
            <button type="button" className={s.action} onClick={() => navigate("/common")}>
              <ChatImageAddIcon size={20} aria-hidden />
              <span>更换头像</span>
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
