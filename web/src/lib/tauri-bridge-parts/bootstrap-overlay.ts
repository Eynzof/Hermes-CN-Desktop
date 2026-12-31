import { createHermesPyramidSvgElement } from "@/components/brand/hermes-pyramid-vector";
import type { RescuePromptResult } from "@hermes/protocol";
import type { ExportDebugBundleResult } from "../runtime";
import { FORCE_PE_SESSION_KEY } from "./pe-handoff";
import { buildBootstrapVersionLine, ensureInvoke, normalizeTauriInvokeError } from "./ipc-helpers";
import { stageProgress, startupStage, type StartupPhase, type StartupStatus } from "./startup-progress";
import s from "./bootstrap-overlay.module.css";

export type BootstrapOverlayTone = "dark" | "light";
export type BootstrapOverlay = ReturnType<typeof showBootstrapOverlay>;

export function resolveBootstrapOverlayTone(explicitTone?: BootstrapOverlayTone): BootstrapOverlayTone {
  if (explicitTone) return explicitTone;
  const theme = typeof document !== "undefined" && document.documentElement.getAttribute("data-theme");
  return theme === "light" || theme === "light-modern" ? "light" : "dark";
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}

function button(text: string, className = s.button) {
  const el = element("button", className, text);
  el.type = "button";
  return el;
}

async function copyPlainText(value: string, fallbackNode?: HTMLElement): Promise<"copied" | "selected" | "failed"> {
  if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
    try {
      const mod = await import("@tauri-apps/plugin-clipboard-manager");
      if (typeof mod.writeText === "function") {
        await mod.writeText(value);
        return "copied";
      }
    } catch {
      // Fall through to Web Clipboard API / execCommand fallback below.
    }
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return "copied";
    } catch {
      // Fall through to execCommand fallback below.
    }
  }
  if (typeof document !== "undefined" && document.body && typeof document.execCommand === "function") {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    } finally {
      textarea.remove();
    }
    if (ok) return "copied";
  }
  if (fallbackNode) {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(fallbackNode);
    selection?.removeAllRanges();
    selection?.addRange(range);
    return "selected";
  }
  return "failed";
}

export function showBrowserBootstrapError(message: string) {
  const root = document.getElementById("root");
  if (!root) return;
  const wrapper = element("div", s.overlay);
  const card = element("section", s.browserError);
  card.setAttribute("role", "alert");

  const retry = button("重新打开", `${s.button} ${s.buttonSolid}`);
  retry.onclick = () => window.location.reload();

  const fold = element("div", s.fold);
  const foldToggle = button("查看错误详情 ▾", s.foldToggle);
  foldToggle.setAttribute("aria-expanded", "false");
  const foldBody = element("div", s.foldBody);
  foldBody.hidden = true;
  const pre = element("pre", s.error, message || "未知启动错误");
  foldBody.append(pre);
  foldToggle.onclick = () => {
    const open = foldBody.hidden;
    foldBody.hidden = !open;
    foldToggle.setAttribute("aria-expanded", String(open));
    foldToggle.textContent = open ? "收起错误详情 ▴" : "查看错误详情 ▾";
  };
  fold.append(foldToggle, foldBody);

  card.append(
    element("h2", s.fallbackTitle, "界面暂时没能加载出来"),
    element("p", s.fallbackMessage, "你的聊天记录、记忆和设置都没有丢失。可以点击下方按钮重新打开。"),
    retry,
    fold,
  );
  wrapper.append(card);
  root.replaceChildren(wrapper);
}

function errorDetail() {
  const detail = element("div", s.detail);
  detail.id = "hermes-bootstrap-error-detail";
  detail.hidden = true;

  let rawErrorText = "";

  const primaryActions = element("div", s.primaryActions);
  const enterPeButton = button("进入修复工具", `${s.button} ${s.buttonSolid}`);
  const copyAiButton = button("复制排查说明给 AI", s.button);
  const reloadButton = button("重新打开", s.button);
  primaryActions.append(enterPeButton, copyAiButton, reloadButton);

  const secondaryRow = element("div", s.secondaryRow);
  const secondaryActions = element("div", s.secondaryActions);
  const exportButton = button("导出诊断文件", s.quietButton);
  secondaryActions.append(exportButton);
  secondaryRow.append(secondaryActions);

  const status = element("div", s.exportStatus);
  status.setAttribute("role", "status");
  status.hidden = true;

  const fold = element("div", s.fold);
  const foldToggle = button("查看错误详情 ▾", s.foldToggle);
  foldToggle.setAttribute("aria-expanded", "false");
  const foldBody = element("div", s.foldBody);
  foldBody.id = "hermes-bootstrap-error-fold-body";
  foldBody.hidden = true;

  const text = element("pre", s.error);
  text.id = "hermes-bootstrap-error-text";
  text.tabIndex = 0;

  const copyRawButton = button("复制错误详情", s.buttonSmall);
  foldBody.append(text, copyRawButton);
  fold.append(foldToggle, foldBody);

  detail.append(primaryActions, secondaryRow, status, fold);

  enterPeButton.onclick = () => {
    try {
      window.sessionStorage?.setItem(FORCE_PE_SESSION_KEY, "1");
    } catch {
      // Reload even if storage is unavailable.
    }
    window.location.reload();
  };

  reloadButton.onclick = () => window.location.reload();

  copyAiButton.onclick = async () => {
    copyAiButton.disabled = true;
    status.hidden = false;
    status.textContent = "正在生成排查说明…";
    try {
      const invoke = await ensureInvoke();
      const result = await invoke<RescuePromptResult>("build_external_ai_rescue_prompt", {
        input: {
          mode: "redacted_share",
          frontendError: rawErrorText || "主界面未能加载",
        },
      });
      const copied = await copyPlainText(result.prompt);
      if (copied === "copied") {
        status.textContent = "已复制排查说明，可直接粘贴给 AI 工具（已自动隐藏路径、密钥与聊天内容）。";
        copyAiButton.textContent = "已复制排查说明";
        window.setTimeout(() => { copyAiButton.textContent = "复制排查说明给 AI"; }, 2200);
      } else {
        status.textContent = "未能写入剪贴板，请导出脱敏诊断文件或展开下方技术详情查看。";
      }
    } catch {
      // Never write unredacted rawErrorText to clipboard when Rust redaction is unavailable.
      status.textContent = "未能生成排查说明，请导出脱敏诊断文件或展开下方技术详情查看。";
    } finally {
      copyAiButton.disabled = false;
    }
  };

  exportButton.onclick = async () => {
    exportButton.disabled = true;
    status.hidden = false;
    status.textContent = "正在导出脱敏诊断文件…";
    try {
      const invoke = await ensureInvoke();
      const result = await invoke<ExportDebugBundleResult>("export_debug_bundle", { input: null });
      status.textContent = "诊断文件已保存到 " + result.zipPath;
    } catch (error) {
      status.textContent = "导出未完成，可以重试。" + normalizeTauriInvokeError(error).message;
    } finally {
      exportButton.disabled = false;
    }
  };

  foldToggle.onclick = () => {
    const open = foldBody.hidden;
    foldBody.hidden = !open;
    foldToggle.setAttribute("aria-expanded", String(open));
    foldToggle.textContent = open ? "收起错误详情 ▴" : "查看错误详情 ▾";
  };

  copyRawButton.onclick = async () => {
    const outcome = await copyPlainText(text.textContent ?? "", text);
    copyRawButton.textContent =
      outcome === "copied" ? "已复制" : outcome === "selected" ? "已选中，可手动复制" : "复制失败";
    window.setTimeout(() => { copyRawButton.textContent = "复制错误详情"; }, 1600);
  };

  return {
    detail,
    show(error: string) {
      rawErrorText = error || "未知启动错误";
      detail.hidden = false;
      foldBody.hidden = true;
      foldToggle.setAttribute("aria-expanded", "false");
      foldToggle.textContent = "查看错误详情 ▾";
      text.textContent = rawErrorText;
      void import("./bootstrap-feedback")
        .then(({ installBootstrapFeedback }) => installBootstrapFeedback(secondaryActions, detail, s.quietButton))
        .catch(() => {}); // Optional online feedback must never block local export.
    },
  };
}

function reducedMotion() {
  return document.documentElement.dataset.classicNoMotion === "true"
    || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

// Plain DOM, outside #root. The first frame does not depend on React, IPC,
// the version check, or even the WebView having subscribed to native events.
export function showBootstrapOverlay(
  initialMessage = "检查数据目录和本机环境",
  options?: { tone?: BootstrapOverlayTone },
) {
  const root = element("div", s.overlay);
  root.id = "hermes-bootstrap-overlay";
  root.dataset.bootstrapTheme = resolveBootstrapOverlayTone(options?.tone);
  if (options?.tone) root.dataset.theme = options.tone + "-modern";
  const panel = element("section", s.panel);
  const mark = createHermesPyramidSvgElement({ size: 104, title: "Hermes Agent Logo" });
  mark.id = "hermes-bootstrap-logo";
  mark.classList.add(s.logo);
  const progress = element("div", s.progress);
  const row = element("div", s.row);
  row.setAttribute("role", "status");
  const label = element("span", s.label);
  const step = element("span", s.step);
  row.append(label, step);
  const track = element("div", s.track);
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-label", "启动进度");
  track.setAttribute("aria-valuemin", "0");
  track.setAttribute("aria-valuemax", "100");
  const fill = element("div", s.fill);
  track.append(fill);
  const caption = element("div", s.row);
  const message = element("div", s.message, initialMessage);
  message.id = "hermes-bootstrap-message";
  const percentage = element("span", s.percentage);
  percentage.setAttribute("aria-hidden", "true");
  caption.append(message, percentage);
  const hint = element("div", s.hint);
  progress.append(row, track, caption, hint);
  const error = errorDetail();
  const version = buildBootstrapVersionLine();
  panel.append(
    mark,
    element("h1", s.title, "Hermes Agent 中文社区桌面版"),
    element("div", s.brand, "hermesagent.org.cn"),
    progress,
    error.detail,
    element("div", s.version, version.label + " " + version.version + " · " + version.commit),
  );
  root.append(panel);
  document.body.append(root);

  let phase: StartupPhase = "checking-env";
  let start = performance.now();
  let stageStart = start;
  let percent = 0;
  let failed = false;
  let lastNativeMs = 0;
  function paint() {
    const now = performance.now();
    const next = Math.max(percent, stageProgress(phase, now - stageStart, !reducedMotion()));
    if (next !== percent) {
      percent = next;
      percentage.textContent = percent + "%";
      track.setAttribute("aria-valuenow", String(percent));
      fill.style.transform = "scaleX(" + percent / 100 + ")";
    }
    const seconds = Math.floor((now - start) / 1000);
    const note = phase === "installing" ? " · 首次安装可能需要更长时间" : "";
    const slow = seconds >= 8 && phase !== "complete" ? "已用 " + seconds + " 秒" + note : "";
    if (hint.textContent !== slow) hint.textContent = slow;
  }
  const timer = window.setInterval(paint, 200);
  function update(next: string, detail = "", status?: StartupStatus) {
    if (failed || phase === "complete" || !root.isConnected) return;
    if (next === "error") {
      failed = true;
      window.clearInterval(timer);
      root.setAttribute("role", "alert");
      label.textContent = "界面暂时没能加载出来";
      message.textContent = "你的聊天记录、记忆和设置都没有丢失。可以先进入修复工具，或复制排查说明交给其他 AI 帮忙看看。";
      step.hidden = track.hidden = percentage.hidden = hint.hidden = true;
      error.show(detail);
      return;
    }
    const stage = startupStage(next);
    if (!stage || stage.from < startupStage(phase)!.from) return;
    if (status?.elapsedMs !== undefined) {
      if (status.elapsedMs < lastNativeMs) return;
      lastNativeMs = status.elapsedMs;
    }
    const now = performance.now();
    start = Math.min(start, now - (status?.elapsedMs ?? 0));
    if (phase !== next) stageStart = now;
    stageStart = Math.min(stageStart, now - (status?.stageElapsedMs ?? 0));
    phase = next as StartupPhase;
    const attaching = phase === "starting-dashboard" && detail.startsWith("正在连接");
    label.textContent = attaching ? "连接已有服务" : stage.label;
    step.textContent = "步骤 " + stage.step + " / 5";
    message.textContent = detail || stage.detail;
    paint();
  }
  update(phase, initialMessage);
  const dismiss = () => {
    window.clearInterval(timer);
    root.remove();
  };
  return {
    update, dismiss,
    complete() {
      if (failed || !root.isConnected) return;
      update("complete");
      window.clearInterval(timer);
      if (reducedMotion()) return dismiss();
      root.dataset.complete = "";
      root.addEventListener("transitionend", (event) => {
        if (event.target === root) dismiss();
      });
      window.setTimeout(dismiss, 180);
    },
  };
}
