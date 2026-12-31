import { hasDemoUrlParam } from "@/demo/flag";
import { feedbackError, rememberSubmission, type FeedbackConfig, type FeedbackPreview, type Submission, type SubmitResult } from "../feedback";
import { ensureInvoke } from "./ipc-helpers";

// This path runs before React or hermesDesktop exists. Never copy the raw
// bootstrap error into a report, and never require the runtime's API URL.
export async function installBootstrapFeedback(actions: HTMLElement, detail: HTMLElement, buttonClass: string) {
  if (hasDemoUrlParam() || !detail.isConnected) return;
  const invoke = await ensureInvoke();
  const config = await invoke<FeedbackConfig>("feedback_get_config");
  if (!config?.enabled || !detail.isConnected) return;

  function button(text: string) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = buttonClass;
    node.textContent = text;
    return node;
  }

  const open = button("在线上报启动问题");
  const drawer = document.createElement("section");
  drawer.style.cssText = "padding:12px 16px;text-align:left;overflow-wrap:anywhere";
  const review = document.createElement("div");
  review.style.cssText = "max-height:32vh;overflow:auto;";
  const controls = document.createElement("div");
  controls.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:8px;";
  drawer.hidden = true;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  status.style.cssText = "margin:0 0 8px;user-select:text;";
  const description = document.createElement("textarea");
  description.setAttribute("aria-label", "启动问题描述");
  description.rows = 2;
  description.placeholder = "请描述启动过程和异常现象，10–4000 字。请勿包含密码或聊天内容。";
  description.className = buttonClass;
  description.style.cssText = "box-sizing:border-box;width:100%;font:inherit;padding:8px;cursor:text;resize:vertical;";
  const summary = document.createElement("pre");
  summary.style.cssText = "white-space:pre-wrap;user-select:text;max-height:18vh;overflow:auto;";
  const include = document.createElement("input");
  include.type = "checkbox";
  include.checked = true;
  const label = document.createElement("label");
  label.append(include, " 附加脱敏诊断包");
  const files = document.createElement("details");
  const fileList = document.createElement("summary");
  fileList.style.cursor = "pointer";
  fileList.textContent = "查看和选择诊断文件";
  files.append(fileList);
  include.onchange = () => { files.hidden = !include.checked; };
  const send = button("提交启动反馈");
  const choices: HTMLInputElement[] = [];
  let preview: FeedbackPreview | undefined;
  let receipt: SubmitResult | undefined;
  drawer.append(status, review, controls);
  actions.append(open);
  // Keep the toggle reachable while reviewing long JSON.
  actions.parentElement?.after(drawer);
  open.onclick = async () => {
    drawer.hidden = !drawer.hidden;
    open.setAttribute("aria-expanded", String(!drawer.hidden));
    if (drawer.hidden || preview) return;
    open.disabled = true;
    status.textContent = "正在生成脱敏预览…";
    try {
      preview = await invoke<FeedbackPreview>("prepare_feedback_preview", { input: { frontendDebug: [] } });
      status.textContent = "以下摘要随反馈提交至 " + config.baseUrl + "。请先检查内容。";
      summary.textContent = preview.summaryJson;
      for (const file of preview.files) {
        const row = document.createElement("label");
        row.style.display = "block";
        const choice = document.createElement("input");
        choice.type = "checkbox";
        choice.value = file.id;
        choice.checked = file.defaultSelected;
        choices.push(choice);
        row.append(choice, " " + file.name + " · " + file.sizeBytes + " B");
        files.append(row);
      }
      review.append(description, summary, files);
      controls.append(label, send);
      description.focus();
    } catch (cause) {
      status.textContent = feedbackError(cause) + "。可重新打开重试或导出本地诊断信息。";
    } finally {
      open.disabled = false;
    }
  };

  send.onclick = async () => {
    if (!preview || send.disabled) return;
    const text = description.value.trim();
    const selected = include.checked ? choices.filter((f) => f.checked).map((f) => f.value) : [];
    const invalid = (message: string) => {
      status.textContent = message;
      status.scrollIntoView?.({ block: "nearest" });
    };
    if ([...text].length < 10 || [...text].length > 4000) {
      invalid("请填写 10–4000 字的启动问题描述");
      return;
    }
    if (include.checked && !selected.length) {
      invalid("请选择文件或取消附加诊断包");
      return;
    }
    const input: Submission = {
      previewId: preview.previewId, category: "startup_failure", reproducibility: null,
      description: text, includeBundle: include.checked, selectedFiles: selected,
      retryTicketId: receipt?.ticketId,
    };
    send.disabled = true;
    description.disabled = include.disabled = true;
    choices.forEach((file) => { file.disabled = true; });
    status.textContent = "正在提交…";
    try {
      receipt = await invoke<SubmitResult>("submit_feedback", { input });
      const saved = rememberSubmission(config.baseUrl, receipt, "startup_failure");
      status.textContent = "反馈已收到 " + receipt.ticketId + (saved ? "，稍后可在「我的反馈」查看进度。" : "，请复制编号留存。")
        + (receipt.bundleError ? "附件未上传。" + receipt.bundleError : "");
      review.hidden = true;
      label.hidden = true;
      send.hidden = !receipt.canRetry;
      if (!controls.querySelector("[data-copy-id]")) {
        const copy = button("复制编号");
        copy.dataset.copyId = "true";
        copy.onclick = async () => {
          if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
            try {
              const mod = await import("@tauri-apps/plugin-clipboard-manager");
              if (typeof mod.writeText === "function") {
                await mod.writeText(receipt!.ticketId);
                copy.textContent = "已复制";
                return;
              }
            } catch {
              // Fall through to Web Clipboard API below.
            }
          }
          try {
            await navigator.clipboard.writeText(receipt!.ticketId);
            copy.textContent = "已复制";
          } catch {
            copy.textContent = "请选中上方编号手动复制";
          }
        };
        controls.prepend(copy);
      }
      send.textContent = "重试上传附件";
    } catch (cause) {
      status.textContent = (receipt ? receipt.ticketId + " " : "") + feedbackError(cause) + "。可重试或导出诊断信息。";
    } finally {
      send.disabled = false;
      description.disabled = include.disabled = !!receipt;
      choices.forEach((file) => { file.disabled = !!receipt; });
      status.scrollIntoView?.({ block: "nearest" });
    }
  };
}
