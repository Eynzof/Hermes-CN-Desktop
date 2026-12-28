import type { GroupRoomEvent, GroupRoomMember } from "@hermes/protocol";
import { messageAttachments, type GroupMessageAttachment } from "./attachments";
import { memberLabel } from "./roster";

export interface GroupAggregatedAttachment {
  key: string;
  seq: number;
  eventId: string;
  attachment: GroupMessageAttachment;
  senderName: string;
  createdAt: number;
}

export interface GroupDeliverableRef {
  key: string;
  seq: number;
  eventId?: string;
  memberId: string;
  authorName: string;
  title: string;
  code?: string;
  href?: string;
  kindLabel: string;
  createdAt: number;
}

const ARCHIVE_CODE_RE = /\b([A-Z]{2,8}-\d{4}-\d{3,6})\b/g;
const ARTIFACT_LINK_RE = /\/artifacts(?:\/|\?slug=)([A-Za-z0-9._-]+)/g;

/** Normalize legacy `/artifacts/<slug>` links into the registered `/artifacts?slug=<slug>` route. */
export function normalizeArtifactLibraryHref(href: string): string {
  const trimmed = href.trim();
  const match = /^\/artifacts\/([^/?#]+)$/.exec(trimmed);
  if (!match) return trimmed;
  let slug = match[1]!;
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Keep raw segment when malformed.
  }
  return `/artifacts?slug=${encodeURIComponent(slug)}`;
}

function cleanHeadingTitle(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .trim();
}

function findNearestTitle(text: string, code: string): string {
  for (const rawLine of text.split("\n")) {
    const line = cleanHeadingTitle(rawLine);
    if (!line) continue;
    if (line.includes(code)) {
      const stripped = line
        .replace(code, "")
        .replace(/[|｜·—–:\-：]+\s*$/, "")
        .replace(/^\s*[|｜·—–:\-：]+/, "")
        .trim();
      if (stripped.length >= 2) return stripped.slice(0, 64);
    }
  }
  const firstHeading = text
    .split("\n")
    .map(cleanHeadingTitle)
    .find((l) => l.length >= 2 && l.length <= 64);
  return firstHeading || code;
}

/** Extract structured deliverable references (archive codes / `/artifacts/...` links) from a single member message. */
export function extractDeliverablesFromText(input: {
  text: string;
  seq: number;
  eventId?: string;
  memberId: string;
  authorName: string;
  createdAt: number;
  hasPublishArtifactTool?: boolean;
}): GroupDeliverableRef[] {
  const results: GroupDeliverableRef[] = [];
  const seen = new Set<string>();

  for (const match of input.text.matchAll(ARCHIVE_CODE_RE)) {
    const code = match[1]!;
    if (seen.has(`code:${code}`)) continue;
    seen.add(`code:${code}`);
    const title = findNearestTitle(input.text, code);
    results.push({
      key: `deliv-${input.seq}-${code}`,
      seq: input.seq,
      eventId: input.eventId,
      memberId: input.memberId,
      authorName: input.authorName,
      title,
      code,
      kindLabel: "归档产物",
      createdAt: input.createdAt,
    });
  }

  for (const match of input.text.matchAll(ARTIFACT_LINK_RE)) {
    const slug = match[1]!;
    if (seen.has(`slug:${slug}`)) continue;
    seen.add(`slug:${slug}`);
    results.push({
      key: `art-${input.seq}-${slug}`,
      seq: input.seq,
      eventId: input.eventId,
      memberId: input.memberId,
      authorName: input.authorName,
      title: slug,
      href: `/artifacts?slug=${encodeURIComponent(slug)}`,
      kindLabel: "产物库",
      createdAt: input.createdAt,
    });
  }

  if (results.length === 0 && input.hasPublishArtifactTool) {
    const firstLine = input.text
      .split("\n")
      .map(cleanHeadingTitle)
      .find((line) => line.length >= 2);
    results.push({
      key: `pub-${input.seq}`,
      seq: input.seq,
      eventId: input.eventId,
      memberId: input.memberId,
      authorName: input.authorName,
      title: (firstLine || "成员发布的产物").slice(0, 64),
      href: "/artifacts",
      kindLabel: "已发布产物",
      createdAt: input.createdAt,
    });
  }

  return results;
}

/** Aggregate all user-uploaded attachments from `groups.log`, newest first. */
export function extractGroupAttachments(
  events: readonly GroupRoomEvent[],
): GroupAggregatedAttachment[] {
  const items: GroupAggregatedAttachment[] = [];
  for (const event of events) {
    if (event.kind !== "message.user") continue;
    const attachments = messageAttachments(event.payload.attachments);
    if (!attachments.length) continue;
    const senderName = /^cron(-notice)?:/.test(event.actor.id) ? "定时任务" : "你";
    for (const attachment of attachments) {
      items.push({
        key: `${event.event_id}:${attachment.attachmentId}`,
        seq: event.seq,
        eventId: event.event_id,
        attachment,
        senderName,
        createdAt: event.created_at,
      });
    }
  }
  return items.sort((a, b) => b.seq - a.seq);
}

/** Aggregate member deliverables/archive references from `groups.log`, newest first. */
export function extractGroupDeliverables(
  events: readonly GroupRoomEvent[],
  members: readonly GroupRoomMember[],
): GroupDeliverableRef[] {
  const byId = new Map(members.map((m) => [m.member_id, m]));
  const publishedMessages = new Set<string>();
  for (const event of events) {
    if (event.kind !== "turn.tools") continue;
    const msgId = typeof event.payload.message_event_id === "string" ? event.payload.message_event_id : "";
    const tools = Array.isArray(event.payload.tools) ? event.payload.tools : [];
    if (
      msgId &&
      tools.some(
        (t) =>
          t &&
          typeof t === "object" &&
          typeof (t as { name?: unknown }).name === "string" &&
          /publish_artifact|artifact/i.test((t as { name: string }).name),
      )
    ) {
      publishedMessages.add(msgId);
    }
  }

  const items: GroupDeliverableRef[] = [];
  for (const event of events) {
    if (event.kind !== "message.member") continue;
    const text = typeof event.payload.text === "string" ? event.payload.text : "";
    const memberId =
      event.actor.kind === "member"
        ? event.actor.id
        : typeof event.payload.member_id === "string"
          ? event.payload.member_id
          : "";
    const member = byId.get(memberId);
    const authorName =
      event.actor.display_name?.trim() || (member ? memberLabel(member) : memberId || "成员");
    items.push(
      ...extractDeliverablesFromText({
        text,
        seq: event.seq,
        eventId: event.event_id,
        memberId,
        authorName,
        createdAt: event.created_at,
        hasPublishArtifactTool: publishedMessages.has(event.event_id),
      }),
    );
  }
  return items.sort((a, b) => b.seq - a.seq);
}
