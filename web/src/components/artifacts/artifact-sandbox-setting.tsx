import { useEffect, useRef, useState } from "react";
import { Shield } from "lucide-react";
import {
  hasArtifactSandboxBridge,
  useArtifactSandboxInfo,
  useSetArtifactSandboxOffline,
} from "@/hooks/use-artifacts";
import s from "./artifacts.module.css";

/**
 * Settings control for the Rust loopback HTML preview sandbox pure-offline CSP
 * mode (`artifact_sandbox_info` / `set_artifact_sandbox_offline`).
 * Flips live without restarting the desktop app.
 */
export function ArtifactSandboxOfflineSetting() {
  const supported = hasArtifactSandboxBridge();
  const sandboxQuery = useArtifactSandboxInfo(supported);
  const setOffline = useSetArtifactSandboxOffline();
  const [error, setError] = useState("");
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const focusFromHash = () => {
      if (typeof window === "undefined" || window.location.hash !== "#artifact-sandbox") return;
      window.requestAnimationFrame(() => {
        const el = sectionRef.current;
        if (!el) return;
        el.scrollIntoView?.({ behavior: "smooth", block: "center" });
        el.focus({ preventScroll: true });
      });
    };
    focusFromHash();
    window.addEventListener("hashchange", focusFromHash);
    return () => window.removeEventListener("hashchange", focusFromHash);
  }, []);

  const pureOffline = sandboxQuery.data?.pureOffline ?? false;
  const busy = setOffline.isPending || sandboxQuery.isLoading;

  const handleChange = async (nextOffline: boolean) => {
    if (!supported || busy || nextOffline === pureOffline) return;
    setError("");
    try {
      await setOffline.mutateAsync(nextOffline);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "切换失败"));
    }
  };

  return (
    <section
      id="artifact-sandbox"
      ref={sectionRef}
      tabIndex={-1}
      className={s.sandboxSetting}
      aria-labelledby="artifact-sandbox-title"
      data-testid="artifact-sandbox-offline-setting"
    >
      <div className={s.sandboxSettingRow}>
        <div className={s.sandboxSettingHead}>
          <Shield size={16} aria-hidden="true" />
          <div>
            <h3 id="artifact-sandbox-title" className={s.sandboxSettingTitle}>
              <span>HTML 产物沙箱纯离线模式</span>
              {supported ? (
                <span
                  className={s.sandboxStatusBadge}
                  data-offline={!sandboxQuery.isLoading && pureOffline ? "true" : undefined}
                >
                  {sandboxQuery.isLoading
                    ? "读取状态中…"
                    : pureOffline
                      ? "已开启 · 零外链纯离线"
                      : "已关闭 · 白名单静态 CDN"}
                </span>
              ) : (
                <span className={s.sandboxStatusBadge}>仅桌面端可用</span>
              )}
            </h3>
            <p className={s.sandboxSettingSub}>
              默认关闭：放行国内外白名单静态开源库 CDN（jsDelivr、cdnjs、unpkg、BootCDN、npmmirror 等），
              同时始终严格封死数据外发（<code>connect-src &apos;self&apos;</code>）。
              开启后禁止一切外链脚本与样式，纯离线运行；切换后即时生效，无需重启。
            </p>
          </div>
        </div>

        <div className={s.segmented} role="radiogroup" aria-label="HTML 产物沙箱纯离线模式">
          <button
            type="button"
            role="radio"
            aria-checked={!pureOffline}
            className={s.segBtn}
            data-active={!pureOffline ? "true" : undefined}
            disabled={!supported || busy}
            onClick={() => void handleChange(false)}
          >
            关闭
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={pureOffline}
            className={s.segBtn}
            data-active={pureOffline ? "true" : undefined}
            disabled={!supported || busy}
            onClick={() => void handleChange(true)}
          >
            开启
          </button>
        </div>
      </div>

      {error ? <div className={s.sandboxError}>切换失败：{error}</div> : null}
    </section>
  );
}
