import { useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Button } from "@hermes/shared-ui";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { kernelRuntimeTagLabel } from "./settings-sections/shared";
import s from "./managed-kernel-strip.module.css";

function KernelLinkButton() {
  const inRouter = useInRouterContext();
  if (!inRouter) {
    return (
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          window.location.hash = "#/kernel";
        }}
      >
        前往内核管理 →
      </Button>
    );
  }
  return <KernelRouterLinkButton />;
}

function KernelRouterLinkButton() {
  const navigate = useNavigate();
  return (
    <Button type="button" variant="outline" onClick={() => navigate("/kernel")}>
      前往内核管理 →
    </Button>
  );
}

function ManagedKernelStripWithQuery() {
  const { data: info } = useRuntimeInfo();
  const process = info?.process;
  const runtimeTag = kernelRuntimeTagLabel(info?.current);
  const running = Boolean(process?.pid || info?.mode === "managed");
  const tone = process?.pid ? "ok" : info?.lastError ? "warn" : "ok";
  const statusText = process?.pid
    ? "内置内核运行中"
    : info?.current
      ? "内置内核已安装"
      : "内置内核由桌面端托管";
  const metaParts = [
    runtimeTag || null,
    process?.pid ? `PID ${process.pid}` : null,
  ].filter(Boolean);

  return (
    <div className={s.strip} data-testid="managed-kernel-summary-strip">
      <div className={s.copy}>
        <span className={s.dot} data-tone={running ? tone : undefined} aria-hidden="true" />
        <div className={s.summary}>
          <div className={s.titleRow}>
            <span>{statusText}</span>
            {metaParts.length > 0 ? <span className={s.meta}>{metaParts.join(" · ")}</span> : null}
          </div>
          <div className={s.sub}>启停、重装与路径诊断集中在「内核管理」页签。</div>
        </div>
      </div>
      <KernelLinkButton />
    </div>
  );
}

export function ManagedKernelStrip() {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) {
    return (
      <div className={s.strip} data-testid="managed-kernel-summary-strip">
        <div className={s.copy}>
          <span className={s.dot} data-tone="ok" aria-hidden="true" />
          <div className={s.summary}>
            <div className={s.titleRow}>
              <span>内置内核由桌面端托管</span>
            </div>
            <div className={s.sub}>启停、重装与路径诊断集中在「内核管理」页签。</div>
          </div>
        </div>
        <KernelLinkButton />
      </div>
    );
  }
  return <ManagedKernelStripWithQuery />;
}
