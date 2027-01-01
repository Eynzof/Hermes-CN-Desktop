import { useEffect, useRef, useState } from "react";
import { useAtom } from "jotai";
import { Button, CopyButton, Dialog } from "@hermes/shared-ui";
import { useDemoModeSnapshot } from "@/demo/flag";
import { useCommunityFeed } from "@/hooks/use-community-feed";
import { selectPrimaryQqCommunityChannel } from "@/lib/community-feed";
import { debugBus } from "@/lib/debug-bus";
import {
  feedbackCategories, feedbackError, previewInput, rememberSubmission,
  type Category, type FeedbackConfig, type FeedbackPreview, type FeedbackSeed,
  type Reproducibility, type Submission, type SubmitResult,
} from "@/lib/feedback";
import { feedbackPanelAtom } from "@/stores/feedback";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { MyFeedbackDrawer } from "./my-feedback-drawer";
import s from "./feedback.module.css";

export function FeedbackHost() {
  const [panel, setPanel] = useAtom(feedbackPanelAtom);
  // This host survives an App remount so it can report crashes. Do not carry
  // live drafts, diagnostic previews or receipts into the demo sandbox.
  const demo = useDemoModeSnapshot();
  const isolated = demo.entering || demo.active || demo.exitingTargetPath !== null;
  useEffect(() => {
    if (isolated && panel) setPanel(null);
  }, [isolated, panel, setPanel]);
  if (!panel || isolated) return null;
  const close = () => setPanel(null);
  return panel.view === "receipts"
    ? <MyFeedbackDrawer onClose={close} />
    : <FeedbackModal seed={panel.seed} onClose={close} />;
}

function size(bytes: number) {
  return bytes < 1024 ? bytes + " B" : Math.ceil(bytes / 1024) + " KB";
}

export function FeedbackModal({ seed = {}, onClose }: { seed?: FeedbackSeed; onClose: () => void }) {
  const communityFeed = useCommunityFeed();
  const qqChannel = selectPrimaryQqCommunityChannel(communityFeed);
  const [category, setCategory] = useState<Category>(seed.category ?? "ui_freeze_or_bug");
  const [frequency, setFrequency] = useState<Reproducibility>("first");
  const [description, setDescription] = useState(seed.description ?? "");
  const [contact, setContact] = useState("");
  const [config, setConfig] = useState<FeedbackConfig>();
  const [preview, setPreview] = useState<FeedbackPreview>();
  const [generation, setGeneration] = useState(0);
  const hasPreview = useRef(false);
  const [include, setInclude] = useState(category !== "feature_request");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<"submit" | "export" | null>(null);
  const [receipt, setReceipt] = useState<SubmitResult>();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [drawer, setDrawer] = useState(false);
  const status = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || notice) status.current?.scrollIntoView?.({ block: "nearest" });
  }, [error, notice]);

  useEffect(() => {
    let active = true;
    const bridge = window.hermesDesktop;
    setError("");
    setNotice("");
    setPreview(undefined);
    void (async () => {
      const config = await bridge?.feedbackGetConfig?.().catch(() => undefined);
      if (active) setConfig(config ?? { enabled: false, baseUrl: "" });
    })();
    void (async () => {
      try {
        const data = await bridge?.prepareFeedbackPreview?.(previewInput(debugBus.snapshot()));
        if (!data) throw new Error("桌面诊断服务不可用");
        if (!active) return;
        setPreview(data);
        const first = !hasPreview.current;
        hasPreview.current = true;
        setSelected((previous) => data.files.filter((file) =>
          first ? file.defaultSelected : previous.includes(file.id),
        ).map((file) => file.id));
      } catch (cause) {
        if (active) setError(feedbackError(cause));
      }
    })();
    return () => { active = false; };
  }, [generation]);

  const length = [...description.trim()].length;
  const valid = !!preview && length >= 10 && length <= 4000 && [...contact.trim()].length <= 120
    && (!include || selected.length > 0);
  async function perform(action: "submit" | "export") {
    if (busy || !preview || !valid) return;
    setBusy(action);
    setNotice("");
    setError("");
    const input: Submission = {
      previewId: preview.previewId, category, description: description.trim(),
      reproducibility: category === "feature_request" ? null : frequency,
      contact: contact.trim(), includeBundle: include, selectedFiles: include ? selected : [],
    };
    try {
      if (action === "export") {
        const path = await window.hermesDesktop!.exportFeedbackFallback!(input);
        setNotice("反馈包已保存到 " + path + "。分享前请再检查内容。");
      } else if (config?.enabled) {
        if (receipt) input.retryTicketId = receipt.ticketId;
        const result = await window.hermesDesktop!.submitFeedback!(input);
        recordFeatureUsed("feedback_in_app");
        setReceipt(result);
        setSaved(rememberSubmission(config.baseUrl, result, category));
      }
    } catch (cause) {
      setError(feedbackError(cause));
    } finally {
      setBusy(null);
    }
  }

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setNotice("已复制反馈编号");
    } catch {
      setNotice("请选中上方编号手动复制");
    }
  }

  return (
    <>
      <Dialog.Root open={!drawer} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content size="lg" className={s.surface}>
            <Dialog.Header>
              <Dialog.Title className={s.title}>{receipt ? "反馈已收到" : "反馈问题"}</Dialog.Title>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setDrawer(true)}>我的反馈</Button>
            </Dialog.Header>
            <Dialog.Body className={s.stack}>
              <Dialog.Description className={s.muted}>
                {receipt ? "请保留反馈编号。可在本机「我的反馈」中查看处理进度和回复。"
                  : config?.enabled ? "无需登录。提交前请核对诊断摘要和附件，描述中请勿填写密码、密钥或聊天内容。"
                  : config ? "当前未启用在线反馈。你可以导出反馈包，检查后手动分享。" : "正在准备本机诊断…"}
              </Dialog.Description>
              <section className={s.communityCard} aria-label="社区交流群">
                {qqChannel.image && (
                  <div className={s.communityQrFrame}>
                    <img
                      className={s.communityQrImg}
                      src={qqChannel.image}
                      alt={`Hermes Agent 中文社区${qqChannel.label}二维码`}
                    />
                  </div>
                )}
                <div className={s.communityInfo}>
                  <strong className={s.communityTitle}>扫码加入 {qqChannel.label}</strong>
                  <p className={s.communityDesc}>遇到问题直接来群里发消息并 @ 群主即可，排查响应更快。</p>
                  {qqChannel.groupNumber && (
                    <div className={s.communityMetaRow}>
                      <span className={s.communityGroupTag}>
                        <span className={s.communityGroupLabel}>群号</span>
                        <span className={s.communityGroupNumber}>{qqChannel.groupNumber}</span>
                      </span>
                      <CopyButton
                        variant="outline"
                        tone="neutral"
                        size="xs"
                        text={qqChannel.groupNumber}
                        copiedLabel="已复制"
                      >
                        复制群号
                      </CopyButton>
                    </div>
                  )}
                </div>
              </section>
              {receipt ? (
                <section className={s.panel}>
                  <div className={s.row}>
                    <strong className={s.number}>{receipt.ticketId}</strong>
                    <Button size="sm" onClick={() => void copyId(receipt.ticketId)}>复制编号</Button>
                  </div>
                  {!saved && <p role="alert">本机未保存查询凭据，无法凭编号在线查询。请复制编号留存。</p>}
                  {receipt.duplicate && <p>这条反馈之前已提交，本次没有重复建单。</p>}
                  {receipt.bundleUploaded && <p>已上传所选诊断文件。</p>}
                  {receipt.bundleError && (
                    <div className={s.stack}>
                      <p role="alert">附件未上传。{receipt.bundleError}</p>
                      {receipt.canRetry && <Button disabled={!!busy} onClick={() => void perform("submit")}>重试上传附件</Button>}
                      <span className={s.muted}>如果上传凭据已失效，请导出本地反馈包，分享时附上反馈编号。</span>
                    </div>
                  )}
                </section>
              ) : (
                <fieldset className={s.fields} disabled={!!busy}>
                  <div className={s.grid}>
                    <label className={s.field}>反馈类型
                      <select value={category} onChange={(e) => {
                        const next = e.target.value as Category;
                        setCategory(next);
                        setInclude(next !== "feature_request");
                      }}>
                        {Object.entries(feedbackCategories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    {category !== "feature_request" && (
                      <label className={s.field}>复现频率
                        <select value={frequency} onChange={(e) => setFrequency(e.target.value as Reproducibility)}>
                          <option value="first">首次出现</option>
                          <option value="intermittent">偶尔出现</option>
                          <option value="always">每次出现</option>
                        </select>
                      </label>
                    )}
                  </div>
                  <label className={s.field}>
                    <span className={s.row}>问题描述 <span className={s.muted}>{length} / 4000 · 至少 10 字</span></span>
                    <textarea aria-label="问题描述" rows={3} placeholder="做了什么、预期结果和实际情况" value={description} onChange={(e) => setDescription(e.target.value)} />
                  </label>
                  {config?.enabled && (
                    <label className={s.field}>
                      联系方式（选填）
                      <input aria-label="联系方式" value={contact} maxLength={120} placeholder="邮箱或其他联系方式" onChange={(e) => setContact(e.target.value)} />
                      <span className={s.muted}>仅维护者排查可见，加密保存 30 天自动删除，绝不公开。不会写入本地反馈包。</span>
                    </label>
                  )}
                  {preview ? (
                    <section className={s.panel}>
                      <div className={s.row}>
                        <strong>脱敏诊断摘要</strong>
                        <span className={s.muted}>{config?.enabled ? "提交至 " + config.baseUrl : "随反馈导出"}</span>
                      </div>
                      <pre className={s.snippet}>{preview.summaryJson.slice(0, 124)}{preview.summaryJson.length > 124 && "…"}</pre>
                      <details>
                        <summary>查看完整 JSON</summary>
                        <pre className={s.json}>{preview.summaryJson}</pre>
                      </details>
                      <label className={s.check}>
                        <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />
                        附加脱敏诊断包
                      </label>
                      {include && (
                        <details>
                          <summary>选择文件 · 已选 {selected.length} 个文件 · 默认压缩约 {size(preview.estimatedZipBytes)}</summary>
                          <div className={s.list}>
                            {preview.files.map((file) => (
                              <label key={file.id} className={s.check}>
                                <input type="checkbox" checked={selected.includes(file.id)} onChange={(e) => {
                                  setSelected(e.target.checked ? [...selected, file.id] : selected.filter((id) => id !== file.id));
                                }} />
                                <span>{file.name}</span><span className={s.muted}>{size(file.sizeBytes)}</span>
                              </label>
                            ))}
                          </div>
                          {!selected.length && <span role="alert">请选择文件或取消附加诊断包</span>}
                        </details>
                      )}
                      {preview.warnings.map((warning) => <p key={warning} className={s.muted}>{warning}</p>)}
                    </section>
                  ) : !error && <span role="status">正在生成脱敏预览…</span>}
                </fieldset>
              )}
              {(error || notice) && (
                <div ref={status} className={s.stack}>
                  {error && <div role="alert" className={s.error}>{error}</div>}
                  {error && !receipt && <Button size="sm" onClick={() => setGeneration((n) => n + 1)}>重新生成预览</Button>}
                  {notice && <p role="status" className={s.notice}>{notice}</p>}
                </div>
              )}
            </Dialog.Body>
            <Dialog.Footer className={s.footer}>
              <Button variant="ghost" disabled={!!busy} onClick={onClose}>{receipt ? "完成" : "取消"}</Button>
              <Button
                variant={config?.enabled ? "outline" : "solid"}
                tone={config?.enabled ? "neutral" : "accent"}
                disabled={!valid || !!busy}
                onClick={() => void perform("export")}
              >
                {busy === "export" ? "正在导出…" : "导出本地反馈包"}
              </Button>
              {!receipt && config?.enabled && (
                <Button variant="solid" tone="accent" disabled={!valid || !!busy} onClick={() => void perform("submit")}>
                  {busy === "submit" ? "正在提交…" : "提交反馈"}
                </Button>
              )}
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {drawer && <MyFeedbackDrawer onClose={() => setDrawer(false)} />}
    </>
  );
}
