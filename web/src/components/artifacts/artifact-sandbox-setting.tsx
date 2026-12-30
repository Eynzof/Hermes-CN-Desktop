import { useEffect, useRef, useState } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import { SysShieldIcon } from "@hermes/icons";
import {
  hasArtifactSandboxBridge,
  useArtifactSandboxInfo,
  useSetArtifactSandboxOffline,
} from "@/hooks/use-artifacts";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { classifyOperationError } from "@/lib/error-normalizer";
import { useProfileSwitchGeneration } from "@/lib/session-profile";
import s from "./artifacts.module.css";

function useRouterHash(): string {
  const inRouter = useInRouterContext();
  return inRouter ? useLocation().hash : "";
}

/**
 * Settings control for the Rust loopback HTML preview sandbox pure-offline CSP
 * mode (`artifact_sandbox_info` / `set_artifact_sandbox_offline`).
 * Flips live without restarting the desktop app.
 */
export function ArtifactSandboxOfflineSetting() {
  const supported = hasArtifactSandboxBridge();
  const profile = useActiveProfileName();
  const switchGeneration = useProfileSwitchGeneration();
  const sandboxQuery = useArtifactSandboxInfo(supported);
  const setOffline = useSetArtifactSandboxOffline();
  const routerHash = useRouterHash();
  const [error, setError] = useState("");
  const sectionRef = useRef<HTMLElement | null>(null);
  const scopeRef = useRef({ profile, switchGeneration });
  scopeRef.current = { profile, switchGeneration };

  useEffect(() => {
    setError("");
  }, [profile, switchGeneration]);

  useEffect(() => {
    const focusFromHash = () => {
      const matched =
        routerHash === "#artifact-sandbox" ||
        (typeof window !== "undefined" &&
          (window.location.hash === "#artifact-sandbox" ||
            window.location.hash.endsWith("#artifact-sandbox")));
      if (!matched) return;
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
  }, [routerHash]);

  const loading = supported && (sandboxQuery.isLoading || (sandboxQuery.isFetching && !sandboxQuery.data));
  const loadFailed = supported && !loading && (sandboxQuery.isError || sandboxQuery.data == null);
  const pureOffline: boolean | undefined = loadFailed ? undefined : sandboxQuery.data?.pureOffline;
  const busy = setOffline.isPending || loading;
  const readErrorMessage = sandboxQuery.isError
    ? classifyOperationError(sandboxQuery.error, {
        domain: "operation",
        fallbackTitle: "未能获取当前沙箱状态",
      }).title
    : "未能获取当前沙箱状态";

  const handleChange = async (nextOffline: boolean) => {
    if (!supported || busy || loadFailed || nextOffline === pureOffline) return;
    const origin = { profile, switchGeneration };
    setError("");
    try {
      await setOffline.mutateAsync(nextOffline);
    } catch (err) {
      if (
        scopeRef.current.profile !== origin.profile ||
        scopeRef.current.switchGeneration !== origin.switchGeneration
      ) {
        return;
      }
      setError(
        classifyOperationError(err, {
          domain: "operation",
          fallbackTitle: "请稍后重试",
        }).title,
      );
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
          <SysShieldIcon size={16} aria-hidden="true" />
          <div>
            <h3 id="artifact-sandbox-title" className={s.sandboxSettingTitle}>
              <span>HTML 产物沙箱纯离线模式</span>
              {supported ? (
                <span
                  className={s.sandboxStatusBadge}
                  data-offline={!loading && pureOffline === true ? "true" : undefined}
                  data-error={loadFailed ? "true" : undefined}
                >
                  {loading
                    ? "读取状态中…"
                    : loadFailed
                      ? "状态读取失败"
                      : pureOffline
                        ? "已开启 · 零外链纯离线"
                        : "已关闭 · 白名单静态 CDN"}
                </span>
              ) : (
                <span className={s.sandboxStatusBadge}>仅桌面端可用</span>
              )}
            </h3>
            <p className={s.sandboxSettingSub}>
              关闭时可加载白名单静态开源库 CDN，页面数据始终发不出去；开启后完全不联网，纯离线运行，切换后即时生效。
            </p>
          </div>
        </div>

        <div className={s.segmented} role="radiogroup" aria-label="HTML 产物沙箱纯离线模式">
          <button
            type="button"
            role="radio"
            aria-checked={pureOffline === false}
            className={s.segBtn}
            data-active={pureOffline === false ? "true" : undefined}
            disabled={!supported || busy || loadFailed}
            onClick={() => void handleChange(false)}
          >
            关闭
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={pureOffline === true}
            className={s.segBtn}
            data-active={pureOffline === true ? "true" : undefined}
            disabled={!supported || busy || loadFailed}
            onClick={() => void handleChange(true)}
          >
            开启
          </button>
        </div>
      </div>

      {loadFailed ? (
        <div className={s.sandboxErrorRow} role="alert">
          <span className={s.sandboxError}>读取沙箱状态失败：{readErrorMessage}</span>
          <button
            type="button"
            className={s.sandboxRetryBtn}
            disabled={sandboxQuery.isFetching}
            onClick={() => {
              setError("");
              void sandboxQuery.refetch();
            }}
          >
            {sandboxQuery.isFetching ? "重试中…" : "重试"}
          </button>
        </div>
      ) : null}
      {error ? <div className={s.sandboxError}>切换失败：{error}</div> : null}
    </section>
  );
}
