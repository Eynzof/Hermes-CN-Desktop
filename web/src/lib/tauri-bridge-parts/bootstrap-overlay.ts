import { createHermesPyramidSvgElement } from "@/components/brand/hermes-pyramid-vector";
import { hasDemoUrlParam } from "@/demo/flag";
import { installBootstrapFeedback } from "./bootstrap-feedback";
import type { ExportDebugBundleResult } from "../runtime";
import {
  buildBootstrapVersionLine,
  ensureInvoke,
  normalizeTauriInvokeError,
  type BootstrapVersionLine,
} from "./ipc-helpers";

export type BootstrapOverlayTone = "dark" | "light";

const BOOTSTRAP_OVERLAY_PALETTE: Record<
  BootstrapOverlayTone,
  {
    background: string;
    foreground: string;
    markColor: string;
    brandColor: string;
    messageColor: string;
    detailBg: string;
    detailBorder: string;
    detailHeaderBorder: string;
    detailTitleColor: string;
    buttonBg: string;
    buttonBorder: string;
    buttonColor: string;
    errorTextColor: string;
    versionColor: string;
    subColor: string;
  }
> = {
  dark: {
    background: "#111111",
    foreground: "#fbfaf6",
    markColor: "#FFFFFF",
    brandColor: "rgba(251,250,246,0.54)",
    messageColor: "rgba(251,250,246,0.9)",
    detailBg: "#181818",
    detailBorder: "rgba(251,250,246,0.14)",
    detailHeaderBorder: "rgba(251,250,246,0.1)",
    detailTitleColor: "rgba(251,250,246,0.72)",
    buttonBg: "rgba(251,250,246,0.08)",
    buttonBorder: "rgba(251,250,246,0.18)",
    buttonColor: "#fbfaf6",
    errorTextColor: "rgba(251,250,246,0.88)",
    versionColor: "rgba(133,126,111,0.76)",
    subColor: "rgba(255,255,255,0.45)",
  },
  light: {
    background: "#fbfaf7",
    foreground: "#171716",
    markColor: "#111111",
    brandColor: "rgba(23,23,22,0.56)",
    messageColor: "rgba(23,23,22,0.88)",
    detailBg: "#ffffff",
    detailBorder: "rgba(23,23,22,0.14)",
    detailHeaderBorder: "rgba(23,23,22,0.1)",
    detailTitleColor: "rgba(23,23,22,0.72)",
    buttonBg: "rgba(23,23,22,0.06)",
    buttonBorder: "rgba(23,23,22,0.18)",
    buttonColor: "#171716",
    errorTextColor: "rgba(23,23,22,0.88)",
    versionColor: "rgba(101,101,98,0.82)",
    subColor: "rgba(23,23,22,0.48)",
  },
};

export function resolveBootstrapOverlayTone(
  explicitTone?: BootstrapOverlayTone,
): BootstrapOverlayTone {
  if (explicitTone === "light" || explicitTone === "dark") {
    return explicitTone;
  }
  const docTheme =
    typeof document !== "undefined"
      ? document.documentElement?.getAttribute("data-theme")
      : null;
  if (docTheme === "light" || docTheme === "light-modern") {
    return "light";
  }
  return "dark";
}

// Overlay shown while the Rust side prepares the managed runtime and
// dashboard before React can mount. Pre-React, plain DOM — we can't mount
// React yet because the bridge isn't ready (no apiBaseUrl => API calls
// would throw). Phase strings match the `runtime-status` event emitted by
// src/main.rs::emit_runtime_status.
export function showBootstrapOverlay(
  initialMessage: string,
  options?: { tone?: BootstrapOverlayTone },
): {
  update(phase: string, message: string): void;
  dismiss(): void;
} {
  let lastErrorMessage = "";
  let feedbackInstalled = false;
  const tone = resolveBootstrapOverlayTone(options?.tone);
  const palette = BOOTSTRAP_OVERLAY_PALETTE[tone];

  const root = document.createElement("div");
  root.id = "hermes-bootstrap-overlay";
  root.setAttribute("data-bootstrap-theme", tone);
  root.setAttribute(
    "style",
    `position:fixed;inset:0;background:${palette.background};` +
      `color:${palette.foreground};display:flex;align-items:center;justify-content:center;` +
      "font-family:var(--h-font-ui);" +
      "z-index:2147483647;padding:48px;box-sizing:border-box;overflow:auto;",
  );

  const panel = document.createElement("section");
  panel.setAttribute("aria-live", "polite");
  panel.setAttribute(
    "style",
    "width:min(760px,calc(100vw - 64px));display:flex;flex-direction:column;" +
      "align-items:center;gap:20px;text-align:center;",
  );

  const mark = createHermesPyramidSvgElement({
    size: 104,
    title: "Hermes Agent Logo",
  });
  mark.id = "hermes-bootstrap-logo";
  mark.setAttribute(
    "style",
    `width:104px;height:104px;display:block;background:transparent;color:${palette.markColor};`,
  );
  panel.appendChild(mark);

  const title = document.createElement("div");
  title.setAttribute(
    "style",
    `font-size:16px;font-weight:700;letter-spacing:0.02em;color:${palette.foreground};`,
  );
  title.textContent = "Hermes Agent 中文社区桌面版";
  panel.appendChild(title);

  const brand = document.createElement("div");
  brand.setAttribute(
    "style",
    `margin-top:-12px;font-size:12px;font-weight:600;color:${palette.brandColor};` +
      "letter-spacing:0.08em;text-transform:uppercase;",
  );
  brand.textContent = "Hermes Agent 中文社区 · hermesagent.org.cn";
  panel.appendChild(brand);

  const message = document.createElement("div");
  message.id = "hermes-bootstrap-message";
  message.setAttribute(
    "style",
    `font-size:15px;color:${palette.messageColor};max-width:620px;line-height:1.6;`,
  );
  message.textContent = initialMessage;
  panel.appendChild(message);

  const detail = document.createElement("div");
  detail.id = "hermes-bootstrap-error-detail";
  detail.setAttribute(
    "style",
    `display:none;width:100%;box-sizing:border-box;margin-top:4px;border:1px solid ${palette.detailBorder};` +
      `border-radius: 8px;background:${palette.detailBg};overflow:hidden;`,
  );

  const detailHeader = document.createElement("div");
  detailHeader.setAttribute(
    "style",
    "display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;" +
      `border-bottom:1px solid ${palette.detailHeaderBorder};`,
  );

  const detailTitle = document.createElement("div");
  detailTitle.setAttribute(
    "style",
    `font-size:12px;font-weight:700;color:${palette.detailTitleColor};letter-spacing:0.08em;text-transform:uppercase;`,
  );
  detailTitle.textContent = "完整错误信息";
  detailHeader.appendChild(detailTitle);

  const copyButton = document.createElement("button");
  copyButton.type = "button";
  copyButton.disabled = true;
  copyButton.setAttribute(
    "style",
    `appearance:none;border:1px solid ${palette.buttonBorder};background:${palette.buttonBg};` +
      `color:${palette.buttonColor};border-radius: 6px;padding:8px 12px;font-size:12px;font-weight:700;` +
      "font-family:inherit;cursor:pointer;",
  );
  copyButton.textContent = "复制错误信息";
  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;";
  const exportButton = document.createElement("button");
  exportButton.type = "button";
  exportButton.style.cssText = copyButton.style.cssText;
  exportButton.textContent = "导出诊断信息";
  const reloadButton = document.createElement("button");
  reloadButton.type = "button";
  reloadButton.style.cssText = copyButton.style.cssText;
  reloadButton.textContent = "重新加载";
  reloadButton.onclick = () => window.location.reload();
  actions.append(copyButton, exportButton, reloadButton);
  detailHeader.appendChild(actions);
  detail.appendChild(detailHeader);

  const exportStatus = document.createElement("div");
  exportStatus.setAttribute("role", "status");
  exportStatus.style.cssText = "padding:8px 16px;text-align:left;font-size:12px;overflow-wrap:anywhere;user-select:text;";
  exportStatus.hidden = true;
  detail.appendChild(exportStatus);

  exportButton.addEventListener("click", async () => {
    exportButton.disabled = true;
    exportStatus.hidden = false;
    exportStatus.textContent = "正在导出诊断信息…";
    try {
      const inv = await ensureInvoke();
      const result = await inv<ExportDebugBundleResult>("export_debug_bundle", { input: null });
      exportStatus.textContent = `诊断包已保存到 ${result.zipPath}`;
    } catch (error) {
      exportStatus.textContent = `导出失败，可以重试。${normalizeTauriInvokeError(error).message}`;
    } finally {
      exportButton.disabled = false;
    }
  });

  const errorText = document.createElement("pre");
  errorText.id = "hermes-bootstrap-error-text";
  errorText.tabIndex = 0;
  errorText.setAttribute(
    "style",
    "margin:0;max-height:min(300px,38vh);overflow:auto;padding:16px;text-align:left;" +
      "white-space:pre-wrap;word-break:break-word;user-select:text;" +
      "font-family:var(--h-font-mono);" +
      `font-size:12px;line-height:1.6;color:${palette.errorTextColor};`,
  );
  detail.appendChild(errorText);
  panel.appendChild(detail);

  const versionPanel = document.createElement("div");
  versionPanel.setAttribute(
    "style",
    "display:flex;flex-direction:column;align-items:center;gap:4px;margin-top:4px;" +
      `font-size:10px;line-height:1.45;letter-spacing:0.06em;color:${palette.versionColor};`,
  );

  const uiVersionRow = document.createElement("div");

  const applyVersionRow = (rowEl: HTMLDivElement, line: BootstrapVersionLine) => {
    rowEl.setAttribute(
      "style",
      `font-variant-numeric:tabular-nums;white-space:nowrap;color:${palette.versionColor};`,
    );
    rowEl.textContent = `${line.label} ${line.version} · ${line.commit}`;
  };

  applyVersionRow(uiVersionRow, buildBootstrapVersionLine());
  versionPanel.append(uiVersionRow);
  panel.appendChild(versionPanel);

  const sub = document.createElement("div");
  sub.id = "hermes-bootstrap-sub";
  sub.setAttribute(
    "style",
    "font-size:11px;" +
      `color:${palette.subColor};letter-spacing:0.06em;text-transform:uppercase;`,
  );
  sub.textContent = "Hermes Agent 中文社区桌面版 · 启动中";
  panel.appendChild(sub);

  root.appendChild(panel);

  document.body.appendChild(root);

  const copyErrorMessage = async () => {
    if (!lastErrorMessage) return;
    try {
      await navigator.clipboard.writeText(lastErrorMessage);
      copyButton.textContent = "已复制";
      window.setTimeout(() => {
        copyButton.textContent = "复制错误信息";
      }, 1600);
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(errorText);
      selection?.removeAllRanges();
      selection?.addRange(range);
      copyButton.textContent = "已选中，可手动复制";
      window.setTimeout(() => {
        copyButton.textContent = "复制错误信息";
      }, 2200);
    }
  };

  copyButton.addEventListener("click", () => {
    void copyErrorMessage();
  });

  return {
    update(phase, msg) {
      if (phase === "error") {
        lastErrorMessage = msg || "未知启动错误";
        root.setAttribute("role", "alert");
        panel.setAttribute("aria-live", "assertive");
        message.textContent = "启动 Hermes Agent 内核时遇到问题。你可以复制错误信息或导出诊断包。";
        errorText.textContent = lastErrorMessage;
        detail.style.display = "block";
        copyButton.disabled = false;
        sub.textContent = "启动失败";
        panel.style.marginBlock = "auto";
        if (!feedbackInstalled && !hasDemoUrlParam()) {
          feedbackInstalled = true;
          void installBootstrapFeedback(actions, detail, copyButton.style.cssText).catch(() => {
            // A missing or disabled feedback command must never block local export.
          });
        }
      } else if (msg) {
        message.textContent = msg;
      }
    },
    dismiss() {
      root.remove();
    },
  };
}

