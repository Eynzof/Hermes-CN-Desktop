import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Button } from "@hermes/shared-ui";
import {
  hasExtensionKnowledgeOverride,
} from "@/components/app-shell/workbench-extension-slots";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useWorkbenchExtensions } from "@/lib/workbench-extensions";
import {
  MAX_RECALL_PAGES_PER_MESSAGE,
  extractWikiRecallsFromMessage,
  mergeWikiRecalledPages,
  resolveWikiRecallMode,
  wikiRecallByMessageAtom,
  wikiRecallMessageKey,
  type WikiRecallMode,
  type WikiRecalledPage,
} from "@/stores/wiki-recall";
import type { ChatMessage } from "./chat-types";
import s from "./wiki-recall-pill.module.css";

export interface WikiRecallPillProps {
  readonly sessionId?: string;
  readonly profile?: string;
  readonly message: ChatMessage;
}

function formatRecallLabel(count: number, mode: WikiRecallMode): string {
  return mode === "recorded" ? `记录了 ${count} 条记忆` : `用到了 ${count} 条记忆`;
}

function WikiRecallPillButton({
  pages,
  mode,
  profile,
}: {
  readonly pages: readonly WikiRecalledPage[];
  readonly mode: WikiRecallMode;
  readonly profile: string;
}) {
  const navigate = useNavigate();
  const extensions = useWorkbenchExtensions();
  const targetRoute = hasExtensionKnowledgeOverride(extensions) ? "/wiki" : "/knowledge";
  const firstPage = pages[0]!;
  const titles = pages
    .map((p) => p.pageTitle)
    .filter((t): t is string => Boolean(t))
    .slice(0, 3);
  const titleHint =
    titles.length > 0
      ? `查看记忆星图：${titles.join("、")}${pages.length > titles.length ? "等" : ""}`
      : mode === "recorded"
        ? "前往记忆星图查看本轮记录的记忆"
        : "前往记忆星图查看本轮调用的记忆";

  // Always include explicit owner profile (even "default") so /knowledge or /wiki never crosses profiles (P0-3).
  const params = new URLSearchParams({ focus: firstPage.pageUid, profile });

  return (
    <Button
      variant="plain"
      className={s.pill}
      data-testid="chat-wiki-recall-pill"
      title={titleHint}
      onClick={() => navigate(`${targetRoute}?${params.toString()}`)}
    >
      <span className={s.dot} aria-hidden="true" />
      <span>{formatRecallLabel(pages.length, mode)}</span>
    </Button>
  );
}

/**
 * Renders a restrained clickable `用到了 N 条记忆` / `记录了 N 条记忆` traceability pill on
 * assistant turns that genuinely invoked `wiki_search` / `wiki_read` / `wiki_write`.
 * Strictly scoped to the active owner profile to prevent cross-profile title leakage.
 */
export function WikiRecallPill({ sessionId, profile: profileProp, message }: WikiRecallPillProps) {
  const inRouter = useInRouterContext();
  const activeProfile = useActiveProfileName();
  const ownerProfile = profileProp?.trim() || activeProfile || "default";
  const recallMap = useAtomValue(wikiRecallByMessageAtom);

  const pages = useMemo<readonly WikiRecalledPage[]>(() => {
    if (message.role !== "assistant") return [];
    const fromStore = sessionId
      ? recallMap[wikiRecallMessageKey(ownerProfile, sessionId, message.id)] ?? []
      : [];
    const fromTools = extractWikiRecallsFromMessage(message);
    if (fromStore.length === 0) return fromTools.slice(0, MAX_RECALL_PAGES_PER_MESSAGE);
    if (fromTools.length === 0) return fromStore.slice(0, MAX_RECALL_PAGES_PER_MESSAGE);
    return mergeWikiRecalledPages(fromStore, fromTools).slice(0, MAX_RECALL_PAGES_PER_MESSAGE);
  }, [message, ownerProfile, recallMap, sessionId]);

  if (pages.length === 0) return null;

  const mode = resolveWikiRecallMode(pages);

  if (!inRouter) {
    return (
      <span className={s.pill} data-testid="chat-wiki-recall-pill">
        <span className={s.dot} aria-hidden="true" />
        <span>{formatRecallLabel(pages.length, mode)}</span>
      </span>
    );
  }

  return <WikiRecallPillButton pages={pages} mode={mode} profile={ownerProfile} />;
}
