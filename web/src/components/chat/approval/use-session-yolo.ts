import { useCallback, useEffect, useRef, useState } from "react";
import { useYoloMode } from "@/hooks/use-yolo-mode";
import { normalizeApprovalMode } from "@/lib/approval-mode";
import { formatOperationError } from "@/lib/error-normalizer";
import type { useGateway } from "@/hooks/use-gateway";
import { isSessionYoloUnsupportedError } from "./session-yolo-toggle";

export interface UseSessionYoloOptions {
  runtimeSessionId?: string;
  runtimeSessionYolo?: boolean;
  ownerProfile?: string;
  config?: Record<string, any> | null;
  ensureGatewaySession: () => Promise<string>;
  gateway: Partial<ReturnType<typeof useGateway>> | null | undefined;
}

export interface SessionYoloController {
  sessionYolo: boolean;
  globalYolo: boolean;
  busy: boolean;
  unsupported: boolean;
  notice: string | null;
  toggle: (nextEnabled: boolean) => Promise<void>;
  dismissNotice: () => void;
}

const UNSUPPORTED_NOTICE =
  "当前内核版本暂不支持单会话免重启 YOLO，请升级内核或在「高级 → 偏好设置 → 安全与隐私」中调整全局审批模式。";

export function useSessionYolo({
  runtimeSessionId,
  runtimeSessionYolo,
  ownerProfile,
  config,
  ensureGatewaySession,
  gateway,
}: UseSessionYoloOptions): SessionYoloController {
  const managedYolo = useYoloMode();
  const [busy, setBusy] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const hydratedSessionsRef = useRef<Set<string>>(new Set());

  const configApprovalMode = (config as { approvals?: { mode?: unknown } } | null | undefined)?.approvals?.mode;
  const globalYolo =
    Boolean(managedYolo.data?.enabled) ||
    (configApprovalMode !== undefined &&
      configApprovalMode !== null &&
      normalizeApprovalMode(configApprovalMode) === "yolo");

  useEffect(() => {
    setNotice(null);
  }, [runtimeSessionId]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const getSessionYolo = gateway?.getSessionYolo;
    if (
      !runtimeSessionId ||
      runtimeSessionYolo !== undefined ||
      globalYolo ||
      unsupported ||
      gateway?.connectionState !== "open" ||
      typeof getSessionYolo !== "function"
    ) {
      return;
    }
    const cacheKey = `${ownerProfile ?? ""}:${runtimeSessionId}`;
    if (hydratedSessionsRef.current.has(cacheKey)) return;
    hydratedSessionsRef.current.add(cacheKey);

    let cancelled = false;
    void getSessionYolo(runtimeSessionId, { profile: ownerProfile }).catch((error) => {
      if (cancelled) return;
      if (isSessionYoloUnsupportedError(error)) {
        setUnsupported(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    gateway?.connectionState,
    gateway?.getSessionYolo,
    globalYolo,
    ownerProfile,
    runtimeSessionId,
    runtimeSessionYolo,
    unsupported,
  ]);

  const toggle = useCallback(
    async (nextEnabled: boolean) => {
      if (busy || globalYolo) return;
      const setSessionYolo = gateway?.setSessionYolo;
      if (typeof setSessionYolo !== "function") {
        setUnsupported(true);
        setNotice(UNSUPPORTED_NOTICE);
        return;
      }
      setBusy(true);
      setNotice(null);
      try {
        const sid = runtimeSessionId ?? (await ensureGatewaySession());
        await setSessionYolo(sid, nextEnabled, { profile: ownerProfile });
      } catch (error) {
        if (isSessionYoloUnsupportedError(error)) {
          setUnsupported(true);
          setNotice(UNSUPPORTED_NOTICE);
        } else {
          setNotice(formatOperationError(error, "切换本会话 YOLO", "connection"));
        }
      } finally {
        setBusy(false);
      }
    },
    [busy, ensureGatewaySession, gateway?.setSessionYolo, globalYolo, ownerProfile, runtimeSessionId],
  );

  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    sessionYolo: Boolean(runtimeSessionYolo),
    globalYolo,
    busy,
    unsupported,
    notice,
    toggle,
    dismissNotice,
  };
}
