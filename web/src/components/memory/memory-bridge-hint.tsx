import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { CtrlCloseIcon, ImConnectIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import {
  localMemoryBridge,
  useBridgeDiscovery,
  useBridgeFocus,
  useBridgeProfiles,
  useBridgeStatus,
} from "@/hooks/use-memory-bridge";
import type { ExternalMemoryBridge } from "@/lib/tauri-bridge-parts/external-memory";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import s from "./memory-bridge.module.css";

type Props = { api: ExternalMemoryBridge };

export function MemoryBridgeSync() {
  const api = localMemoryBridge();
  return api ? <SyncProfiles api={api} /> : null;
}

function SyncProfiles({ api }: Props) {
  const { active, preferred } = useBridgeProfiles();
  useBridgeFocus();
  return (
    <>
      <SyncProfile key={"active/" + active} api={api} profile={active} />
      {active !== preferred && <SyncProfile key={"preferred/" + preferred} api={api} profile={preferred} />}
    </>
  );
}

function SyncProfile({ api, profile }: Props & { profile: string }) {
  useBridgeStatus(api, profile, true);
  return null;
}

export function MemoryBridgeHint() {
  const api = localMemoryBridge();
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
      <span>发现本机其他助手，可选择要共享的记忆。</span>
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
