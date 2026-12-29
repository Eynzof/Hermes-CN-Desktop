import { useEffect, useState } from "react";
import { Button, Drawer } from "@hermes/shared-ui";
import { openExternalUrl } from "@/lib/external-links";
import {
  feedbackError, publicIssue, receipts, saveReceipt, statusNames,
  type Receipt, type TicketStatus,
} from "@/lib/feedback";
import s from "./feedback.module.css";

function Ticket({ initial, baseUrl }: { initial: Receipt; baseUrl: string }) {
  const [receipt, setReceipt] = useState(initial);
  const [detail, setDetail] = useState<TicketStatus>();
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { ticketId, ticketToken } = receipt;
  const issue = publicIssue(receipt.publicIssueUrl);

  async function update(reply = false) {
    if (busy || (reply && !body.trim())) return;
    setBusy(true);
    setError("");
    try {
      let next: TicketStatus;
      if (reply && detail) {
        const sent = await window.hermesDesktop!.feedbackPostReply!({ ticketId, ticketToken, body: body.trim() });
        next = { ...detail, replies: [...detail.replies, sent] };
        setBody("");
      } else {
        next = await window.hermesDesktop!.feedbackGetStatus!({ ticketId, ticketToken });
      }
      if (next.ticket_id !== ticketId || !Object.hasOwn(statusNames, next.status) || !Array.isArray(next.replies)) {
        throw new Error("无法识别这条反馈的状态");
      }
      // Replies are untrusted text. Only cache status metadata in this WebView.
      const metadata = {
        ...receipt, status: next.status, fixedInVersion: next.fixed_in_version,
        publicIssueUrl: publicIssue(next.public_issue_url), lastReplyCount: next.replies.length,
      };
      setReceipt(metadata);
      setDetail(next);
      if (!saveReceipt(baseUrl, metadata)) setError("本次进度未能保存到本机");
    } catch (cause) {
      setError(feedbackError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className={s.panel}>
      <div className={s.row}>
        <strong>{receipt.title}</strong>
        <span className={s.badge}>{statusNames[receipt.status ?? "new"]}</span>
      </div>
      <div className={s.row}>
        <span className={s.muted}>{ticketId} · {new Date(receipt.createdAt).toLocaleDateString("zh-CN")}</span>
        <Button size="sm" disabled={busy} onClick={() => void update()}>刷新进度</Button>
      </div>
      {receipt.fixedInVersion && <span>修复版本 {receipt.fixedInVersion}</span>}
      {issue && <Button variant="plain" onClick={() => void openExternalUrl(issue)}>查看公开议题 ↗</Button>}
      {!detail && !!receipt.lastReplyCount && <span className={s.muted}>上次有 {receipt.lastReplyCount} 条回复，刷新后查看。</span>}
      {detail && (
        <>
          <span className={s.muted}>{detail.has_bundle ? "已收到诊断附件" : "当前无诊断附件"} · {detail.replies.length} 条回复</span>
          {detail.replies.map((reply) => (
            <section className={s.reply} key={reply.id}>
              <div className={s.row}>
                <strong>{reply.author === "team" ? (reply.by_name === "维护团队" ? "维护团队" : "维护团队 · " + reply.by_name) : "我"}</strong>
                <time className={s.muted}>{new Date(reply.created_at).toLocaleString("zh-CN")}</time>
              </div>
              <p>{reply.body}</p>
            </section>
          ))}
          <textarea rows={3} aria-label="补充回复" placeholder="补充复现步骤或回答维护者的问题" value={body}
            disabled={busy} onChange={(e) => setBody(e.target.value)} />
          <div className={s.row}>
            <span className={s.muted}>{[...body.trim()].length} / 4000</span>
            <Button size="sm" variant="solid" tone="accent"
              disabled={busy || !body.trim() || [...body.trim()].length > 4000} onClick={() => void update(true)}>发送回复</Button>
          </div>
        </>
      )}
      {error && <p role="alert" className={s.error}>{error}</p>}
    </article>
  );
}

export function MyFeedbackDrawer({ onClose }: { onClose: () => void }) {
  const [baseUrl, setBaseUrl] = useState("");
  const [list, setList] = useState<Receipt[]>();
  useEffect(() => {
    let active = true;
    void (async () => {
      const config = await window.hermesDesktop?.feedbackGetConfig?.().catch(() => undefined);
      if (!active) return;
      const base = config?.enabled ? config.baseUrl : "";
      setBaseUrl(base);
      setList(base ? receipts(base) : []);
    })();
    return () => { active = false; };
  }, []);

  return (
    <Drawer.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Drawer.Portal>
        <Drawer.Overlay />
        <Drawer.Content className={s.surface}>
          <Drawer.Header>
            <Drawer.Title className={s.title}>我的反馈</Drawer.Title>
            <Button variant="ghost" onClick={onClose}>关闭</Button>
          </Drawer.Header>
          <Drawer.Body className={s.stack}>
            <Drawer.Description className={s.muted}>
              仅保存在此设备，最多 50 条。清除本机数据后无法恢复。点击刷新进度查看维护团队的回复。
            </Drawer.Description>
            {list && !baseUrl && <p>当前未启用在线反馈。</p>}
            {list && baseUrl && !list.length && <p>本机还没有反馈记录。</p>}
            {list?.map((item) => <Ticket key={item.ticketId} initial={item} baseUrl={baseUrl} />)}
          </Drawer.Body>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
