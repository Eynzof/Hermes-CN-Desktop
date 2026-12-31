/**
 * Thin data adapter contract consumed by `@hermes/wiki-ui` workspace panels.
 * Both Community HTTP adapters and external overlays implement this interface
 * without leaking transport, authentication, or branding concerns into the UI package.
 */

import type {
  ClarifyItemDto,
  CommitNotesResultDto,
  MaintainResultDto,
  NoteOpDto,
  NotesGraphChangesDto,
  NotesGraphDto,
  WikiActivityDto,
  WikiBootstrapResultDto,
  WikiChatContext,
  WikiJournalDto,
  WikiJourneyDto,
  WikiLinksDto,
  WikiMigrateResultDto,
  WikiRollbackResultDto,
  WikiSearchHitDto,
  WikiStatusDto,
  WikiUndoResultDto,
} from "./notes";

export interface WikiSearchOptions {
  readonly includeHistory?: boolean;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface WikiJournalOptions {
  readonly beforeSeq?: number;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface WikiActivityOptions {
  readonly days?: number;
  readonly signal?: AbortSignal;
}

export interface WikiResolveClarifyInput {
  readonly answer: string;
  readonly answeredBy?: "human";
}

export interface WikiResolveClarifyResultDto {
  readonly ok: boolean;
  readonly item?: ClarifyItemDto;
  readonly seq?: number;
  readonly batchId?: string;
}

export interface WikiCommitOpsInput {
  readonly ops: readonly NoteOpDto[];
  readonly actor?: "human";
  readonly baseEpoch?: string;
}

export interface WikiDataAdapter {
  getStatus(signal?: AbortSignal): Promise<WikiStatusDto>;
  getGraph(signal?: AbortSignal): Promise<NotesGraphDto>;
  getChanges?(epoch: string, since: number, signal?: AbortSignal): Promise<NotesGraphChangesDto>;
  getLinks?(signal?: AbortSignal): Promise<WikiLinksDto | null>;
  getJournal?(opts?: WikiJournalOptions): Promise<WikiJournalDto | null>;
  getActivity?(opts?: WikiActivityOptions): Promise<WikiActivityDto | null>;
  getJourney?(signal?: AbortSignal): Promise<WikiJourneyDto | null>;
  search(query: string, opts?: WikiSearchOptions): Promise<readonly WikiSearchHitDto[]>;
  getClarifyItems(status?: string, signal?: AbortSignal): Promise<readonly ClarifyItemDto[]>;
  resolveClarify(uid: string, input: WikiResolveClarifyInput): Promise<WikiResolveClarifyResultDto>;
  triggerMaintain(opts?: { readonly maxItems?: number }): Promise<MaintainResultDto>;
  commitOps?(input: WikiCommitOpsInput): Promise<CommitNotesResultDto>;
  undoBatch?(batchId: string): Promise<WikiUndoResultDto>;
  migrate?(opts?: { readonly includeLegacy?: boolean }): Promise<WikiMigrateResultDto>;
  bootstrap?(opts?: { readonly includeLegacy?: boolean }): Promise<WikiBootstrapResultDto | null>;
  acknowledgeAwakening?(): Promise<{ readonly ok: boolean } | null>;
  rollback?(input?: { readonly writeBackSummary?: boolean }): Promise<WikiRollbackResultDto>;
  onStartChatWithContext?(context: WikiChatContext): void | Promise<void>;
  onStartChatWithPrompt?(prompt: string): void | Promise<void>;
  onOpenSession?(sessionId: string, messageId?: string | number): void | Promise<void>;
}

/** Alias kept for ergonomics alongside `WikiDataAdapter`. */
export type WikiAdapter = WikiDataAdapter;
