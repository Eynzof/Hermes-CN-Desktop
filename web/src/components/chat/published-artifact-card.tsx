import { Fragment, useContext } from "react";
import {
  CtrlChevronRightIcon,
  CtrlSpinnerIcon,
  DocBundleIcon,
  DocCodeIcon,
  DocHtmlIcon,
  DocImageIcon,
  DocLinkIcon,
  DocMarkdownIcon,
  DocPdfIcon,
  DocSlidesIcon,
  DocSvgIcon,
} from "@hermes/icons";
import type { ArtifactKind } from "@hermes/protocol";
import {
  ArtifactChatContext,
  useSessionOwnership,
} from "@/components/artifacts/artifact-card";
import { ARTIFACT_KIND_LABELS } from "@/components/artifacts/artifact-meta";
import { resolvePersistentSessionId } from "@/lib/session-map";
import type {
  PendingPublishedArtifact,
  PublishedArtifactItem,
} from "./published-artifacts";
import s from "./published-artifact-card.module.css";

function PublishedKindIcon({ kind }: { kind: ArtifactKind }) {
  switch (kind) {
    case "page":
      return <DocHtmlIcon size={16} aria-hidden="true" />;
    case "slides":
      return <DocSlidesIcon size={16} aria-hidden="true" />;
    case "markdown":
      return <DocMarkdownIcon size={16} aria-hidden="true" />;
    case "code":
      return <DocCodeIcon size={16} aria-hidden="true" />;
    case "svg":
      return <DocSvgIcon size={16} aria-hidden="true" />;
    case "image":
      return <DocImageIcon size={16} aria-hidden="true" />;
    case "pdf":
      return <DocPdfIcon size={16} aria-hidden="true" />;
    case "files":
      return <DocBundleIcon size={16} aria-hidden="true" />;
    case "link":
      return <DocLinkIcon size={16} aria-hidden="true" />;
  }
}

export interface PublishedArtifactCardProps {
  artifact: PublishedArtifactItem;
}

export function PublishedArtifactCard({ artifact }: PublishedArtifactCardProps) {
  const chatCtx = useContext(ArtifactChatContext);
  const { ownerProfile } = useSessionOwnership(chatCtx?.sessionId, chatCtx?.profile);
  const kindLabel = ARTIFACT_KIND_LABELS[artifact.kind];

  const metaItems: { key: "entry" | "files" | "slug"; text: string; mono?: boolean }[] = [];
  if (artifact.entryFile) {
    metaItems.push({ key: "entry", text: artifact.entryFile, mono: true });
  }
  if (artifact.fileCount !== null && artifact.fileCount > 1) {
    metaItems.push({ key: "files", text: `${artifact.fileCount} 个文件` });
  } else if (!artifact.entryFile && artifact.fileCount !== null && artifact.fileCount > 0) {
    metaItems.push({ key: "files", text: `${artifact.fileCount} 个文件` });
  }
  metaItems.push({ key: "slug", text: artifact.slug, mono: true });

  const metaClass = (item: { key: "entry" | "files" | "slug"; mono?: boolean }) => {
    const base =
      item.key === "slug"
        ? s.metaSlug
        : item.key === "entry"
          ? s.metaEntry
          : s.metaItem;
    return item.mono ? `${base} ${s.metaMono}` : base;
  };

  const handleOpen = () => {
    if (!chatCtx) return;
    const persistentSessionId =
      resolvePersistentSessionId(chatCtx.sessionId) ?? chatCtx.sessionId ?? null;
    chatCtx.openArtifact({
      slug: artifact.slug,
      profile: ownerProfile,
      sessionId: persistentSessionId,
      version: artifact.version ?? null,
      view: "preview",
      selectedFile: artifact.entryFile ?? null,
    });
  };

  return (
    <button
      type="button"
      className={s.card}
      onClick={handleOpen}
      disabled={!chatCtx}
      data-testid="published-artifact-card"
      data-artifact-slug={artifact.slug}
      data-artifact-kind={artifact.kind}
      aria-label={`查看产物：${artifact.title}`}
    >
      <span className={s.iconBox} aria-hidden="true">
        <PublishedKindIcon kind={artifact.kind} />
      </span>

      <span className={s.body}>
        <span className={s.titleRow}>
          <span className={s.title} title={artifact.title}>
            {artifact.title}
          </span>
        </span>

        <span className={s.metaRow}>
          {metaItems.map((item, idx) => (
            <Fragment key={item.key}>
              {idx > 0 ? (
                <span className={s.metaSep} aria-hidden="true">
                  ·
                </span>
              ) : null}
              <span
                className={metaClass(item)}
                title={item.text}
              >
                {item.text}
              </span>
            </Fragment>
          ))}
        </span>
      </span>

      <span className={s.trailing} data-testid="published-artifact-trailing">
        <span className={s.kindBadge} data-testid="published-artifact-kind-badge">
          {kindLabel}
        </span>
        {artifact.version !== null ? (
          <span className={s.versionBadge} data-testid="published-artifact-version-badge">
            {`v${artifact.version}`}
          </span>
        ) : null}
        <span
          className={s.affordance}
          data-testid="published-artifact-affordance"
          aria-hidden="true"
        >
          <span>查看产物</span>
          <CtrlChevronRightIcon size={12} />
        </span>
      </span>
    </button>
  );
}

function PendingPublishedArtifactCard({ item }: { item: PendingPublishedArtifact }) {
  const kindLabel = item.kind ? ARTIFACT_KIND_LABELS[item.kind] : null;
  return (
    <div
      className={s.pendingCard}
      role="status"
      aria-live="polite"
      data-testid="published-artifact-pending-card"
    >
      <span className={s.iconBox} aria-hidden="true">
        <CtrlSpinnerIcon className={s.spinner} size={16} />
      </span>
      <span className={s.body}>
        <span className={s.titleRow}>
          <span className={s.title} title={item.title}>
            {item.title}
          </span>
        </span>
        <span className={s.metaRow}>
          <span className={s.metaItem}>正在生成产物…</span>
        </span>
      </span>
      {kindLabel ? (
        <span className={s.trailing}>
          <span className={s.kindBadge}>{kindLabel}</span>
        </span>
      ) : null}
    </div>
  );
}

export interface PublishedArtifactListProps {
  published: readonly PublishedArtifactItem[];
  pending?: readonly PendingPublishedArtifact[];
}

export function PublishedArtifactList({
  published,
  pending = [],
}: PublishedArtifactListProps) {
  if (published.length === 0 && pending.length === 0) return null;

  return (
    <div
      className={s.list}
      data-testid="published-artifact-list"
      data-find-ignore="true"
    >
      {published.map((artifact) => (
        <PublishedArtifactCard
          key={`${artifact.slug}:${artifact.version ?? "latest"}:${artifact.toolId}`}
          artifact={artifact}
        />
      ))}
      {pending.map((item) => (
        <PendingPublishedArtifactCard key={item.toolId} item={item} />
      ))}
    </div>
  );
}
