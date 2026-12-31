import { useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Link } from "react-router-dom";
import { Alert, Button } from "@hermes/shared-ui";
import {
  UNPERSISTED_OPT_OUT_WARNING,
  WIKI_MEMORY_PROVIDER_ID,
  memoryRollbackWarningByProfileAtom,
  setMemoryRollbackWarningAtom,
  useRestoreBuiltinMemory,
} from "@/hooks/use-wiki-memory";
import { getMemoryBackendMeta } from "./memory-backend-utils";
import s from "./memory-backends.module.css";

export {
  UNPERSISTED_OPT_OUT_WARNING,
  memoryRollbackWarningByProfileAtom,
  setMemoryRollbackWarningAtom,
};

function normalizeProfileKey(profile: string | null | undefined): string {
  const clean = typeof profile === "string" ? profile.trim() : "";
  return clean || "default";
}

/**
 * Persists across React Query config refetches that unmount `ExternalMemoryTakeoverBanner`
 * once `memory.provider` is cleared via fallback `PUT /api/config`.
 */
export function MemoryRollbackWarningBanner({ profile }: { readonly profile: string }) {
  const warnings = useAtomValue(memoryRollbackWarningByProfileAtom);
  const setRollbackWarning = useSetAtom(setMemoryRollbackWarningAtom);
  const warning = warnings[normalizeProfileKey(profile)];
  if (!warning) return null;
  return (
    <Alert
      tone="warning"
      size="sm"
      role="alert"
      data-testid="memory-rollback-warning-banner"
      actions={(
        <Button
          type="button"
          variant="plain"
          size="xs"
          data-testid="memory-rollback-warning-dismiss"
          onClick={() => setRollbackWarning({ profile, warning: null })}
        >
          知道了
        </Button>
      )}
    >
      {warning}
    </Alert>
  );
}

export interface ExternalMemoryTakeoverBannerProps {
  readonly profile: string;
  readonly activeProvider: string;
  readonly disabled?: boolean;
  readonly onRestored?: () => void;
}

export function ExternalMemoryTakeoverBanner({
  profile,
  activeProvider,
  disabled = false,
  onRestored,
}: ExternalMemoryTakeoverBannerProps) {
  const restoreBuiltin = useRestoreBuiltinMemory(profile);
  const setRollbackWarning = useSetAtom(setMemoryRollbackWarningAtom);
  const [error, setError] = useState<string | null>(null);
  const isGraphMemory = activeProvider === WIKI_MEMORY_PROVIDER_ID;
  const meta = getMemoryBackendMeta(activeProvider);
  const heading = isGraphMemory
    ? "当前已由 Wander Memory（个人记忆星图）接管"
    : `当前已由「${meta.label}」接管`;

  const handleRestore = async () => {
    setError(null);
    setRollbackWarning({ profile, warning: null });
    try {
      const res = await restoreBuiltin.mutateAsync({ profile, activeProvider });
      if (isGraphMemory && res && res.optOutPersisted === false) {
        setRollbackWarning({ profile, warning: UNPERSISTED_OPT_OUT_WARNING });
        return;
      }
      setRollbackWarning({ profile, warning: null });
      onRestored?.();
    } catch {
      setError("恢复内置记忆失败，请稍后重试。");
    }
  };

  return (
    <Alert tone="info" size="sm">
      <div
        data-testid="external-memory-takeover-banner"
        style={{ display: "flex", flexDirection: "column", gap: 8 }}
      >
        <strong>{heading}</strong>
        <p style={{ margin: 0 }}>
          内置 <code>MEMORY.md</code> / <code>USER.md</code> 自动写入已暂停，原有文件完整保留在本地未被修改。你可以随时打开记忆星图或一键切回内置记忆。
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <Link
            to={isGraphMemory ? "/wiki" : "/memconfig"}
            className={s.bannerLink}
            data-testid="takeover-banner-wiki-link"
          >
            {isGraphMemory ? "打开记忆星图" : "前往外置记忆设置"}
          </Link>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="takeover-banner-restore-btn"
            loading={restoreBuiltin.isPending}
            disabled={disabled || restoreBuiltin.isPending}
            onClick={() => void handleRestore()}
          >
            一键切回内置记忆
          </Button>
        </div>
        {error ? <div role="alert">{error}</div> : null}
      </div>
    </Alert>
  );
}
