import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { groupGatewayPhaseKey } from "@/hooks/use-group-chat";

export interface StartGroupGateway {
  start: () => Promise<void>;
  busy: boolean;
  locked: boolean;
  /** 没能启动的原因，给用户看；没有出错时是 null。 */
  error: string | null;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.trim() || "没能启动群聊服务。";
}

/**
 * 群聊页的「启动群聊服务」。
 *
 * 托管模式在现有网关上恢复当前档案。内核缺失或自动重启暂停时，桌面端先恢复内核。
 * 浏览器和外接服务保留原有的启动入口。
 */
export function useStartGroupGateway(): StartGroupGateway {
  const restart = useGatewayRestartAction();
  const restartViaDashboard = restart.restart;
  const queryClient = useQueryClient();
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopError, setDesktopError] = useState<string | null>(null);

  const start = useCallback(async () => {
    const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
    setDesktopError(null);
    if (desktop?.startManagedGateway) {
      setDesktopBusy(true);
      try {
        const result = await desktop.startManagedGateway();
        if (result?.handled) return;
      } catch (error) {
        setDesktopError(errorText(error));
        return;
      } finally {
        setDesktopBusy(false);
        void queryClient.invalidateQueries({ queryKey: groupGatewayPhaseKey });
      }
    }
    await restartViaDashboard();
  }, [queryClient, restartViaDashboard]);

  return {
    start,
    busy: desktopBusy || restart.busy,
    locked: restart.locked,
    error: desktopError ?? (restart.phase === "error" ? restart.message || "没能启动群聊服务。" : null),
  };
}
