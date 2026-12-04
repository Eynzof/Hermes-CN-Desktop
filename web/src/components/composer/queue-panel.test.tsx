import ReactDOMServer from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QueuedPromptEntry } from "@/stores/composer-queue";
import { QueuePanel } from "./queue-panel";

const noop = () => {};

function entry(overrides: Partial<QueuedPromptEntry>): QueuedPromptEntry {
  return { id: "q1", text: "改用 Python", attachments: [], queuedAt: 1, ...overrides };
}

function render(entries: QueuedPromptEntry[], busy: boolean, extra: { sendingId?: string; notice?: string } = {}) {
  return ReactDOMServer.renderToStaticMarkup(
    <QueuePanel
      entries={entries}
      busy={busy}
      editingId={null}
      onSendNow={noop}
      onEdit={noop}
      onDelete={noop}
      {...extra}
    />,
  );
}

function sendNowButton(html: string): string {
  const match = html.match(/<button[^>]*aria-label="立即发送这条排队消息"[^>]*>/);
  expect(match).not.toBeNull();
  return match![0];
}

describe("QueuePanel 立即发送", () => {
  it("lets a plain-text prompt be sent now while the agent is still replying", () => {
    const button = sendNowButton(render([entry({})], true));
    expect(button).not.toContain("disabled");
    expect(button).toContain("不用等这次回复结束");
  });

  it("keeps attachments and slash commands queued until the reply ends", () => {
    const withFile = sendNowButton(render([entry({ attachments: [{ id: "f", name: "a.png", kind: "image" } as never] })], true));
    expect(withFile).toContain("disabled");
    expect(withFile).toContain("带附件的消息要等这次回复结束后发送");

    const command = sendNowButton(render([entry({ text: "/compress" })], true));
    expect(command).toContain("disabled");
  });

  it("shows progress and a fallback notice", () => {
    const html = render([entry({})], true, { sendingId: "q1", notice: "这条消息没能立即送达" });
    expect(html).toContain("发送中…");
    expect(html).toContain("这条消息没能立即送达");
  });
});
