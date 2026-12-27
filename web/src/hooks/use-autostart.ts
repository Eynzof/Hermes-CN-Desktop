import { useEffect, useState } from "react";
import type { AutostartStatus } from "@/lib/runtime";

/** 开机自启的状态和开关。记录在系统里，每次打开设置都重新读。 */
export function useAutostart() {
  const bridge = window.hermesDesktop;
  const supported = typeof bridge?.autostartStatus === "function" && typeof bridge.setAutostart === "function";
  const [status, setStatus] = useState<AutostartStatus | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!supported) return;
    let active = true;
    window.hermesDesktop!.autostartStatus!().then(
      (next) => { if (active) setStatus(next); },
      (cause) => { if (active) setError(String(cause)); },
    );
    const unsubscribe = window.hermesDesktop?.onAutostartChanged?.((next) => {
      if (active) {
        setError("");
        setStatus(next);
      }
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [supported]);

  const setEnabled = async (enabled: boolean) => {
    if (!supported || saving || status?.unavailable) return;
    setSaving(true);
    setError("");
    try {
      setStatus(await window.hermesDesktop!.setAutostart!(enabled));
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSaving(false);
    }
  };

  return { supported, enabled: status?.enabled === true, note: error || status?.unavailable || "", setEnabled };
}
