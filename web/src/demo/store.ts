import type {
  AnalyticsResponse,
  ArtifactContentResponse,
  ArtifactDetail,
  ArtifactListResponse,
  ArtifactSummary,
  CronCoreRun,
  CronJob,
  EnvVarsResponse,
  GroupRoom,
  GroupRoomEvent,
  McpServer,
  McpToolInfo,
  MemoryPendingItem,
  MemoryProvidersResponse,
  MessagingPlatformInfo,
  MoaConfigResponse,
  ModelInfo,
  ModelOptionsResult,
  ProfileSummary,
  SkillInfo,
  StatusResponse,
  ToolsetConfig,
  ToolsetInfo,
} from "@hermes/protocol";
import type { KanbanBoard, KanbanTaskDetail, WorkerLog } from "@/lib/kanban/types";
import type { MemoryInfo, ReviewFile, UiTurnStats } from "@/lib/runtime";
import { createDemoProfiles, type DemoRosterRow } from "./fixtures/agents";
import { createDemoArtifacts, type DemoArtifactRecord } from "./fixtures/artifacts";
import { createDemoEcosystem } from "./fixtures/ecosystem";
import { createDemoGroups, type DemoGroupRoomState } from "./fixtures/groups";
import { createDemoKanban, DEMO_KANBAN_COLUMNS, type DemoKanbanState } from "./fixtures/kanban";
import {
  DEMO_GIT_DIFFS,
  DEMO_GIT_REVIEW_FILES,
  DEMO_MEDIA_FILES,
  DEMO_WORKSPACE_FILES,
  DEMO_WORKSPACE_ROOT,
} from "./fixtures/media";
import { createDemoSessions, type DemoSessionRecord } from "./fixtures/sessions";
import { createDemoV111State, type DemoV111State } from "./fixtures/v111-demo";
import { createDemoWanderWikiState, type DemoWanderWikiState } from "./fixtures/wander-wiki";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export class DemoStore {
  readonly createdAtMs: number;
  profiles: ProfileSummary[];
  roster: DemoRosterRow[];
  activeProfile = "default";
  sessions: Map<string, DemoSessionRecord>;
  artifacts: Map<string, DemoArtifactRecord>;
  groups: Map<string, DemoGroupRoomState>;
  kanban: DemoKanbanState;
  status: StatusResponse;
  config: Record<string, unknown>;
  modelInfo: ModelInfo;
  modelOptions: ModelOptionsResult;
  moaConfig: MoaConfigResponse;
  envVars: EnvVarsResponse;
  toolsets: ToolsetInfo[];
  toolsetConfigs: Record<string, ToolsetConfig>;
  skills: SkillInfo[];
  skillContents: Record<string, string>;
  mcpServers: McpServer[];
  mcpToolsByServer: Record<string, McpToolInfo[]>;
  memoryProviders: MemoryProvidersResponse;
  memoryInfo: MemoryInfo;
  pendingMemory: MemoryPendingItem[];
  soulByProfile: Record<string, string>;
  soulStoreFiles: Map<string, string>;
  cronJobs: CronJob[];
  cronRunsByJobId: Record<string, CronCoreRun[]>;
  messagingPlatforms: MessagingPlatformInfo[];
  analytics: AnalyticsResponse;
  turnStats: UiTurnStats[];
  uiStoreSeedKv: Record<string, unknown>;
  workspaceFiles: Map<string, string>;
  gitReviewFiles: ReviewFile[];
  gitDiffs: Record<string, string>;
  mediaFiles: Map<string, string>;
  archivedSessions = new Set<string>();
  revealedEnvValues = new Map<string, string>();
  imFeishuGroupPolicy = "disabled";
  imFeishuAllowAllUsers = false;
  imFeishuAllowedUsers = "";
  wanderWiki: DemoWanderWikiState;
  v111: DemoV111State;
  private seqCounter = 100;

  constructor(nowMs = Date.now()) {
    this.createdAtMs = nowMs;
    const nowSec = Math.floor(nowMs / 1000);
    const { profiles, roster } = createDemoProfiles(nowSec);
    this.profiles = profiles;
    this.roster = roster;
    this.sessions = new Map(createDemoSessions(nowSec).map((s) => [s.summary.id, s]));
    this.artifacts = new Map(createDemoArtifacts(nowMs).map((a) => [a.detail.slug, a]));
    this.groups = new Map(createDemoGroups(nowSec).map((g) => [g.room.room_id, g]));
    this.kanban = createDemoKanban(nowSec);

    const eco = createDemoEcosystem(nowMs);
    this.status = eco.status;
    this.config = eco.config;
    this.modelInfo = eco.modelInfo;
    this.modelOptions = eco.modelOptions;
    this.moaConfig = eco.moaConfig;
    this.envVars = eco.envVars;
    this.toolsets = eco.toolsets;
    this.toolsetConfigs = eco.toolsetConfigs;
    this.skills = eco.skills;
    this.skillContents = eco.skillContents;
    this.mcpServers = eco.mcpServers;
    this.mcpToolsByServer = eco.mcpToolsByServer;
    this.memoryProviders = eco.memoryProviders;
    this.memoryInfo = eco.memoryInfo;
    this.pendingMemory = eco.pendingMemory;
    this.soulByProfile = eco.soulByProfile;
    this.soulStoreFiles = new Map(Object.entries(eco.soulStoreFiles));
    this.cronJobs = eco.cronJobs;
    this.cronRunsByJobId = eco.cronRunsByJobId;
    this.messagingPlatforms = eco.messagingPlatforms;
    this.analytics = eco.analytics;
    this.turnStats = eco.turnStats;
    this.uiStoreSeedKv = eco.uiStoreSeedKv;
    this.workspaceFiles = new Map(Object.entries(DEMO_WORKSPACE_FILES));
    this.gitReviewFiles = clone(DEMO_GIT_REVIEW_FILES);
    this.gitDiffs = { ...DEMO_GIT_DIFFS };
    this.mediaFiles = new Map(Object.entries(DEMO_MEDIA_FILES));
    this.wanderWiki = createDemoWanderWikiState(nowMs);
    this.v111 = createDemoV111State();
  }

  nextId(prefix: string): string {
    this.seqCounter += 1;
    return `${prefix}-${this.seqCounter}`;
  }

  listSessions(profile?: string | null, includeArchived = false) {
    const rows = Array.from(this.sessions.values())
      .filter((entry) => {
        // Core creates canonical agent sessions ("Bot Chat") with hidden=true
        // so they belong exclusively to the H241 decoupled 智能体 rail.
        if (entry.summary.title === "Bot Chat") return false;
        if (!includeArchived && this.archivedSessions.has(entry.summary.id)) return false;
        if (profile && profile !== "all") {
          return (entry.summary.profile ?? "default") === profile;
        }
        return true;
      })
      .map((entry) => ({
        ...clone(entry.summary),
        ...(includeArchived ? { archived: this.archivedSessions.has(entry.summary.id) } : {}),
      }))
      .sort((a, b) => (b.last_active ?? b.started_at) - (a.last_active ?? a.started_at));
    return rows;
  }

  listArtifacts(filter: { q?: string; kind?: string; project?: string; session_id?: string } = {}): ArtifactListResponse {
    const needle = filter.q?.trim().toLowerCase() ?? "";
    const all = Array.from(this.artifacts.values()).map((r) => r.detail);
    const items: ArtifactSummary[] = [];
    const projects = new Set<string>();
    const countsByKind: Record<string, number> = {};

    for (const detail of all) {
      if (detail.project) projects.add(detail.project);
      countsByKind[detail.kind] = (countsByKind[detail.kind] ?? 0) + 1;
      if (filter.kind && filter.kind !== "all" && detail.kind !== filter.kind) continue;
      if (filter.project && detail.project !== filter.project) continue;
      if (filter.session_id && detail.session_id !== filter.session_id) continue;
      if (needle) {
        const hay = `${detail.title}\n${detail.slug}\n${detail.summary ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      const { versions: _v, current_files: _f, ...summary } = detail;
      items.push(clone(summary));
    }

    return {
      items,
      total: items.length,
      projects: Array.from(projects),
      counts_by_kind: countsByKind,
      indexed_at: new Date(this.createdAtMs).toISOString(),
    };
  }

  getArtifactDetail(slug: string): ArtifactDetail | null {
    const found = this.artifacts.get(slug);
    return found ? clone(found.detail) : null;
  }

  getArtifactContent(slug: string, version?: number, filePath?: string): ArtifactContentResponse | null {
    const found = this.artifacts.get(slug);
    if (!found) return null;
    const targetVersion = version ?? found.detail.current_version;
    const files = found.filesByVersion[targetVersion] ?? found.filesByVersion[found.detail.current_version];
    if (!files?.length) return null;
    const targetPath = filePath || found.detail.entry_file;
    const file = files.find((f) => f.path === targetPath) ?? files[0]!;
    const metaEntry = found.detail.current_files.find((e) => e.path === file.path);
    return {
      slug: found.detail.slug,
      version: targetVersion,
      path: file.path,
      mime_type: file.mimeType,
      size_bytes: file.content.length,
      encoding: file.encoding,
      content: file.content,
      sha256: metaEntry?.sha256 ?? "demo000000000000000000000000000000000000000000000000000000000000",
    };
  }

  getArtifactDataUrl(slug: string, version?: number, filePath?: string): string | null {
    const content = this.getArtifactContent(slug, version, filePath);
    if (!content) return null;
    if (content.encoding === "base64") {
      return `data:${content.mime_type};base64,${content.content}`;
    }
    try {
      const encoded =
        typeof btoa === "function"
          ? btoa(unescape(encodeURIComponent(content.content)))
          : Buffer.from(content.content, "utf8").toString("base64");
      return `data:${content.mime_type};base64,${encoded}`;
    } catch {
      return null;
    }
  }

  getKanbanBoard(slug?: string): KanbanBoard {
    const targetSlug = slug || this.kanban.currentBoard;
    const details = this.kanban.tasksByBoard[targetSlug] ?? this.kanban.tasksByBoard[this.kanban.currentBoard] ?? [];
    const tenants = new Set<string>();
    const assignees = new Set<string>();
    const byCol = new Map<string, KanbanTaskDetail["task"][]>();
    for (const col of DEMO_KANBAN_COLUMNS) byCol.set(col, []);

    for (const item of details) {
      const col = byCol.get(item.task.status) ?? byCol.get("triage")!;
      col.push(clone(item.task));
      if (item.task.tenant) tenants.add(item.task.tenant);
      if (item.task.assignee) assignees.add(item.task.assignee);
    }

    return {
      columns: DEMO_KANBAN_COLUMNS.map((name) => ({ name, tasks: byCol.get(name) ?? [] })),
      tenants: Array.from(tenants),
      assignees: Array.from(assignees),
      latest_event_id: this.kanban.latestEventId,
      now: Math.floor(Date.now() / 1000),
    };
  }

  findKanbanTask(taskId: string, boardSlug?: string): { board: string; detail: KanbanTaskDetail } | null {
    const candidates = boardSlug ? [boardSlug] : Object.keys(this.kanban.tasksByBoard);
    for (const board of candidates) {
      const list = this.kanban.tasksByBoard[board] ?? [];
      const found = list.find((item) => item.task.id === taskId);
      if (found) return { board, detail: found };
    }
    return null;
  }

  getKanbanLog(taskId: string): WorkerLog {
    return (
      this.kanban.logsByTaskId[taskId] ?? {
        exists: true,
        size_bytes: 96,
        truncated: false,
        content: `[demo] 任务 ${taskId} 运行日志仅在内存中模拟。`,
      }
    );
  }

  listGroupRooms(): GroupRoom[] {
    return Array.from(this.groups.values())
      .map((entry) => clone(entry.room))
      .sort((a, b) => b.updated_at - a.updated_at);
  }

  appendGroupEvent(
    roomId: string,
    event: {
      event_id: string;
      kind: string;
      actor: GroupRoomEvent["actor"];
      payload: Record<string, unknown>;
      created_at: number;
      authority_epoch?: number | null;
    },
  ): GroupRoomEvent | null {
    const state = this.groups.get(roomId);
    if (!state) return null;
    const seq = (state.room.latest_seq ?? state.events.length) + 1;
    const full: GroupRoomEvent = {
      room_id: roomId,
      seq,
      event_id: event.event_id,
      kind: event.kind,
      actor: event.actor,
      payload: event.payload,
      created_at: event.created_at,
      ...(event.authority_epoch !== undefined ? { authority_epoch: event.authority_epoch } : {}),
    };
    state.events.push(full);
    state.room.latest_seq = seq;
    state.room.updated_at = full.created_at;
    return clone(full);
  }

  resolveWorkspaceFile(rawPath: string): { relPath: string; content: string } | null {
    const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const rootStripped = rawPath.startsWith(DEMO_WORKSPACE_ROOT)
      ? rawPath.slice(DEMO_WORKSPACE_ROOT.length).replace(/^\/+/, "")
      : normalized;
    if (this.workspaceFiles.has(rootStripped)) {
      return { relPath: rootStripped, content: this.workspaceFiles.get(rootStripped)! };
    }
    if (this.workspaceFiles.has(rawPath)) {
      return { relPath: rawPath, content: this.workspaceFiles.get(rawPath)! };
    }
    return null;
  }

  syncMemoryMetadata(): void {
    const text = this.memoryInfo.memory.entries.map((entry) => `- ${entry.content}`).join("\n");
    this.memoryInfo.memory.content = text;
    this.memoryInfo.memory.charCount = text.length;
    this.memoryInfo.memory.lastModified = Date.now();
    this.memoryProviders.pending_count = this.pendingMemory.length;
  }
}
