import { createHermesPyramidSvgElement } from "@/components/brand/hermes-pyramid-vector";
import type { ExportDebugBundleResult } from "../runtime";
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

function button(text: string) {
  const el = element("button", s.button, text);
  el.type = "button";
  return el;
}

export function showBrowserBootstrapError(message: string) {
  const root = document.getElementById("root");
  if (!root) return;
  const wrapper = element("div", s.overlay);
  const card = element("section", s.browserError);
  card.setAttribute("role", "alert");
  const retry = button("重新加载");
  retry.onclick = () => window.location.reload();
  card.append(element("h2", s.label, "界面启动失败"), element("p", s.message, message), retry);
  wrapper.append(card);
  root.replaceChildren(wrapper);
}

function errorDetail() {
  const detail = element("div", s.detail);
  detail.id = "hermes-bootstrap-error-detail";
  detail.hidden = true;
  const header = element("div", s.header);
  const actions = element("div", s.actions);
  const copyButton = button("复制错误信息");
  const exportButton = button("导出诊断信息");
  const reloadButton = button("重新加载");
  reloadButton.onclick = () => window.location.reload();
  actions.append(copyButton, exportButton, reloadButton);
  header.append("完整错误信息", actions);
  const status = element("div", s.exportStatus);
  status.setAttribute("role", "status");
  status.hidden = true;
  const text = element("pre", s.error);
  text.id = "hermes-bootstrap-error-text";
  text.tabIndex = 0;
  detail.append(header, status, text);

  exportButton.onclick = async () => {
    exportButton.disabled = true;
    status.hidden = false;
    status.textContent = "正在导出诊断信息…";
    try {
      const invoke = await ensureInvoke();
      const result = await invoke<ExportDebugBundleResult>("export_debug_bundle", { input: null });
      status.textContent = "诊断包已保存到 " + result.zipPath;
    } catch (error) {
      status.textContent = "导出失败，可以重试。" + normalizeTauriInvokeError(error).message;
    } finally {
      exportButton.disabled = false;
    }
  };

  copyButton.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text.textContent ?? "");
      copyButton.textContent = "已复制";
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(text);
      selection?.removeAllRanges();
      selection?.addRange(range);
      copyButton.textContent = "已选中，可手动复制";
    }
    window.setTimeout(() => { copyButton.textContent = "复制错误信息"; }, 1600);
  };

  return {
    detail,
    show(error: string) {
      detail.hidden = false;
      text.textContent = error || "未知启动错误";
      void import("./bootstrap-feedback")
        .then(({ installBootstrapFeedback }) => installBootstrapFeedback(actions, detail, s.button))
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
      label.textContent = "启动失败";
      message.textContent = "可以重新加载界面，或导出诊断信息排查原因。";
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
