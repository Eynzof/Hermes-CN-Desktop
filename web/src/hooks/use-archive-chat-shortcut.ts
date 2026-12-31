import { useRef } from "react";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { isConnectionFenceValid } from "@/lib/connection-fence";
import { activeSessionIdAtom } from "@/stores/ui";
import { useKeyAction } from "./use-key-action";
import { useArchiveSession } from "./use-sessions";

export function useArchiveChatShortcut(id: string | undefined, profile: string, archived?: boolean) {
  const archive = useArchiveSession();
  const navigate = useNavigate();
  const setActive = useSetAtom(activeSessionIdAtom);
  const current = useRef({ id, profile });
  current.current = { id, profile };

  useKeyAction("chat.archive", (event) => {
    if (!id || archived) return false;
    if (event.repeat || archive.isPending) return true;
    archive.mutate({ id, profile }, {
      onSuccess: ({ fence }) => {
        if (!isConnectionFenceValid(fence) || current.current.id !== id || current.current.profile !== profile) return;
        setActive(null);
        navigate("/");
      },
    });
    return true;
  }, !!id && !archived);
}
