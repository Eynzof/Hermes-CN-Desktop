import { useEffect, useRef } from "react";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";

const views = ["chats", "agents", "groups", "kanban", "artifacts"] as const;

export function useRailShortcuts(select: (id: typeof views[number]) => void) {
  const primaryClickRef = useRef(select);
  primaryClickRef.current = select;
  useEffect(() => {
    const unbind = views.map((id) => registerGlobalShortcut({
      actionId: `nav.${id}`,
      handler: () => { primaryClickRef.current(id); return true; },
    }));
    return () => unbind.forEach((dispose) => dispose());
  }, []);
}
