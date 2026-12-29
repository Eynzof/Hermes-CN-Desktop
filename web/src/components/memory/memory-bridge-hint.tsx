import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlCloseIcon, ImConnectIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import {
  profileLabel,
  useBridgeDiscovery,
  useBridgeFocus,
  useBridgeProfiles,
  useBridgeStatus,
  useLocalMemoryBridge,
} from "@/hooks/use-memory-bridge";
import type { ExternalMemoryBridge } from "@/lib/tauri-bridge-parts/external-memory";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import s from "./memory-bridge.module.css";

type Props = { api: ExternalMemoryBridge };

export function MemoryBridgeSync() {
  const api = useLocalMemoryBridge();
  return api ? <SyncProfiles api={api} /> : null;
}

function SyncProfiles({ api }: Props) {
  const { active, preferred } = useBridgeProfiles();
  useBridgeFocus();
  return <SyncStatus key={active + "/" + preferred} api={api} active={active} preferred={preferred} />;
}

function SyncStatus({ api, active, preferred }: Props & { active: string; preferred: string }) {
  const current = useBridgeStatus(api, active, true);
  const target = useBridgeStatus(api, preferred, true);
  const profile = current.data?.orphanedClone ? active : target.data?.orphanedClone ? preferred : null;
  return profile ? <OrphanNotice key={profile} profile={profile} /> : null;
}

function OrphanNotice({ profile }: { profile: string }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [hidden, setHidden] = useState(false);
  if (hidden || pathname === "/memory/bridge") return null;
  return (
    <div role="status" className={s.hint + " " + s.orphan}>
      <span>「{profileLabel(profile)}」有未授权的克隆镜像，已暂停同步。</span>
      <Button variant="plain" size="sm" onClick={() => navigate("/memory/bridge", { state: { profile } })}>
        处理克隆镜像
      </Button>
      <Button variant="plain" size="xs" aria-label="暂时关闭克隆镜像提示" onClick={() => setHidden(true)}>
        <CtrlCloseIcon size={12} />
      </Button>
    </div>
  );
}

export function MemoryBridgeHint() {
  const api = useLocalMemoryBridge();
  return api ? <HintProfile api={api} /> : null;
}

function HintProfile({ api }: Props) {
  const { preferred, active, loading } = useBridgeProfiles();
  return loading ? null : <Hint key={active + "/" + preferred} api={api} profile={preferred} active={active} />;
}

function Hint({ api, profile, active }: Props & { profile: string; active: string }) {
  const navigate = useNavigate();
  const key = "external-memory-hint-dismissed-" + profile;
  const [hidden, setHidden] = useState(() => readUiValue(key, false));
  const target = useBridgeStatus(api, profile);
  const current = useBridgeStatus(api, active);
  const ready =
    !hidden &&
    target.isSuccess &&
    current.isSuccess &&
    !target.data.files.length &&
    !current.data.files.length &&
    !current.data.orphanedClone &&
    !target.data.orphanedClone;
  const discovery = useBridgeDiscovery(api, profile, ready);
  if (!ready || !discovery.data?.enabled || !discovery.data.agents.length) return null;

  return (
    <div className={s.hint}>
      <ImConnectIcon size={16} aria-hidden="true" />
      <span>发现本机其他助手，可选择共享记忆。</span>
      <Button variant="plain" size="sm" onClick={() => navigate("/memory/bridge")}>
        查看跨工具记忆
      </Button>
      <Button
        variant="plain"
        size="xs"
        aria-label="关闭跨工具记忆提示"
        onClick={() => {
          setHidden(true);
          writeUiValue(key, true);
        }}
      >
        <CtrlCloseIcon size={12} />
      </Button>
    </div>
  );
}
