/**
 * HTTP adapter connecting `@hermes/wiki-ui` to the local graph-memory plugin
 * HTTP surface. Routes every call exclusively through `web/src/lib/transport.ts`
 * with explicit profile scoping, authority-lock guards on all writes, server
 * batch caps, and graceful 404 degradation on older plugin releases.
 */

import {
  MAX_COMMIT_OPS,
  MAX_MAINTAIN_ITEMS,
  type ClarifyItemDto,
  type CommitNotesResultDto,
  type MaintainResultDto,
  type NotesGraphChangesDto,
  type NotesGraphDto,
  type WikiActivityDto,
  type WikiActivityOptions,
  type WikiBootstrapResultDto,
  type WikiChatContext,
  type WikiCommitOpsInput,
  type WikiDataAdapter,
  type WikiJournalDto,
  type WikiJournalOptions,
  type WikiJourneyDto,
  type WikiLinksDto,
  type WikiMigrateResultDto,
  type WikiResolveClarifyInput,
  type WikiResolveClarifyResultDto,
  type WikiRollbackResultDto,
  type WikiSearchHitDto,
  type WikiSearchOptions,
  type WikiStatusDto,
  type WikiUndoResultDto,
} from "@hermes/wiki-ui";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, isHttpStatus, postJSON } from "@/lib/transport";
import { isProfileAuthorityLocked } from "@/lib/ui-store";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";

export const WIKI_HTTP_API_BASE = GRAPH_MEMORY_PROTOCOL.apiBase;

export type WikiHttpMigrateResult = WikiMigrateResultDto;

export interface WikiHttpRollbackInput {
  readonly writeBackSummary?: boolean;
}

export type WikiHttpRollbackResult = WikiRollbackResultDto;

export interface WikiHttpAdapterOptions {
  readonly profile?: string | null;
  readonly onStartChatWithContext?: (context: WikiChatContext) => void | Promise<void>;
  readonly onStartChatWithPrompt?: (prompt: string) => void | Promise<void>;
  readonly onOpenSession?: (sessionId: string, messageId?: string | number) => void | Promise<void>;
}

function buildPath(
  subpath: string,
  profile: string | null | undefined,
  params?: Record<string, string | number | boolean | undefined>,
): string {
  const qs = new URLSearchParams();
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) qs.set(key, String(value));
    }
  }
  const query = qs.toString();
  const base = `${WIKI_HTTP_API_BASE}${subpath}${query ? `?${query}` : ""}`;
  return withProfileQuery(base, profile);
}

function assertProfileWriteAllowed(): void {
  if (isProfileAuthorityLocked()) {
    throw new Error("档案状态尚未同步完成或本地界面存储未就绪，已拒绝写入记忆数据，请稍后重试。");
  }
}

async function fallbackOn404<T>(work: Promise<T>): Promise<T | null> {
  try {
    return await work;
  } catch (err) {
    if (isHttpStatus(err, 404)) return null;
    throw err;
  }
}

export class WikiHttpAdapter implements WikiDataAdapter {
  private readonly profile?: string | null;
  public readonly onStartChatWithContext?: (context: WikiChatContext) => void | Promise<void>;
  public readonly onStartChatWithPrompt?: (prompt: string) => void | Promise<void>;
  public readonly onOpenSession?: (sessionId: string, messageId?: string | number) => void | Promise<void>;

  constructor(options: WikiHttpAdapterOptions = {}) {
    this.profile = options.profile;
    this.onStartChatWithContext = options.onStartChatWithContext;
    this.onStartChatWithPrompt = options.onStartChatWithPrompt;
    this.onOpenSession = options.onOpenSession;
  }

  getStatus(signal?: AbortSignal): Promise<WikiStatusDto> {
    return fetchJSON<WikiStatusDto>(buildPath("/status", this.profile), { signal });
  }

  getGraph(signal?: AbortSignal): Promise<NotesGraphDto> {
    return fetchJSON<NotesGraphDto>(buildPath("/graph", this.profile), { signal });
  }

  getChanges(epoch: string, since: number, signal?: AbortSignal): Promise<NotesGraphChangesDto> {
    return fetchJSON<NotesGraphChangesDto>(
      buildPath("/changes", this.profile, { epoch, since }),
      { signal },
    );
  }

  getLinks(signal?: AbortSignal): Promise<WikiLinksDto | null> {
    return fallbackOn404(fetchJSON<WikiLinksDto>(buildPath("/links", this.profile), { signal }));
  }

  getJournal(opts: WikiJournalOptions = {}): Promise<WikiJournalDto | null> {
    return fallbackOn404(
      fetchJSON<WikiJournalDto>(
        buildPath("/journal", this.profile, {
          before_seq: opts.beforeSeq,
          limit: opts.limit ?? 50,
        }),
        { signal: opts.signal },
      ),
    );
  }

  getActivity(opts: WikiActivityOptions = {}): Promise<WikiActivityDto | null> {
    return fallbackOn404(
      fetchJSON<WikiActivityDto>(
        buildPath("/activity", this.profile, { days: opts.days ?? 92 }),
        { signal: opts.signal },
      ),
    );
  }

  getJourney(signal?: AbortSignal): Promise<WikiJourneyDto | null> {
    return fallbackOn404(fetchJSON<WikiJourneyDto>(buildPath("/journey", this.profile), { signal }));
  }

  async search(query: string, opts: WikiSearchOptions = {}): Promise<readonly WikiSearchHitDto[]> {
    const res = await fetchJSON<{ hits?: readonly WikiSearchHitDto[] }>(
      buildPath("/search", this.profile, {
        q: query,
        include_history: opts.includeHistory ?? false,
        limit: Math.min(50, Math.max(1, Math.floor(opts.limit ?? 20))),
      }),
      { signal: opts.signal },
    );
    return Array.isArray(res?.hits) ? res.hits : [];
  }

  async getClarifyItems(status = "open", signal?: AbortSignal): Promise<readonly ClarifyItemDto[]> {
    const res = await fetchJSON<{ items?: readonly ClarifyItemDto[] }>(
      buildPath("/clarify", this.profile, { status }),
      { signal },
    );
    return Array.isArray(res?.items) ? res.items : [];
  }

  resolveClarify(
    uid: string,
    input: WikiResolveClarifyInput,
  ): Promise<WikiResolveClarifyResultDto> {
    assertProfileWriteAllowed();
    return postJSON<WikiResolveClarifyResultDto>(
      buildPath(`/clarify/${encodeURIComponent(uid)}/resolve`, this.profile),
      {
        answer: input.answer,
        answeredBy: input.answeredBy ?? "human",
      },
    );
  }

  triggerMaintain(opts: { readonly maxItems?: number } = {}): Promise<MaintainResultDto> {
    assertProfileWriteAllowed();
    const clamped = Math.min(
      MAX_MAINTAIN_ITEMS,
      Math.max(1, Math.floor(opts.maxItems ?? MAX_MAINTAIN_ITEMS)),
    );
    return postJSON<MaintainResultDto>(
      buildPath("/maintain", this.profile),
      { maxItems: clamped },
    );
  }

  commitOps(input: WikiCommitOpsInput): Promise<CommitNotesResultDto> {
    assertProfileWriteAllowed();
    if (!Array.isArray(input.ops) || input.ops.length === 0 || input.ops.length > MAX_COMMIT_OPS) {
      throw new Error(`单次提交操作数量需在 1 至 ${MAX_COMMIT_OPS} 之间。`);
    }
    return postJSON<CommitNotesResultDto>(buildPath("/ops", this.profile), {
      ops: input.ops,
      actor: input.actor ?? "human",
      ...(input.baseEpoch ? { baseEpoch: input.baseEpoch } : {}),
    });
  }

  undoBatch(batchId: string): Promise<WikiUndoResultDto> {
    assertProfileWriteAllowed();
    const trimmed = typeof batchId === "string" ? batchId.trim() : "";
    if (!trimmed) {
      throw new Error("撤回操作必须提供有效的批次编号。");
    }
    return postJSON<WikiUndoResultDto>(
      buildPath("/undo", this.profile),
      { batchId: trimmed },
    );
  }

  migrate(opts: { readonly includeLegacy?: boolean } = {}): Promise<WikiHttpMigrateResult> {
    assertProfileWriteAllowed();
    return postJSON<WikiHttpMigrateResult>(
      buildPath("/migrate", this.profile),
      opts.includeLegacy === undefined ? {} : { includeLegacy: opts.includeLegacy },
    );
  }

  bootstrap(opts: { readonly includeLegacy?: boolean } = {}): Promise<WikiBootstrapResultDto | null> {
    assertProfileWriteAllowed();
    return fallbackOn404(
      postJSON<WikiBootstrapResultDto>(buildPath("/bootstrap", this.profile), {
        includeLegacy: opts.includeLegacy ?? true,
      }),
    );
  }

  acknowledgeAwakening(): Promise<{ readonly ok: boolean } | null> {
    assertProfileWriteAllowed();
    return fallbackOn404(
      postJSON<{ readonly ok: boolean }>(buildPath("/journey/ack-awakening", this.profile), {}),
    );
  }

  rollback(input: WikiHttpRollbackInput = {}): Promise<WikiHttpRollbackResult> {
    assertProfileWriteAllowed();
    return postJSON<WikiHttpRollbackResult>(buildPath("/rollback", this.profile), {
      writeBackSummary: Boolean(input.writeBackSummary),
    });
  }
}

export function createWikiHttpAdapter(options: WikiHttpAdapterOptions = {}): WikiHttpAdapter {
  return new WikiHttpAdapter(options);
}
