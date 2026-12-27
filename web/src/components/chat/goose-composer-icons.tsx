import { ChatSendIcon, ChatStopIcon } from "@hermes/icons";
import s from "./goose-composer.module.css";

export function SendIcon() {
  return <ChatSendIcon className={s.sendIcon} />;
}

export function StopIcon() {
  return <ChatStopIcon className={s.sendIcon} />;
}
