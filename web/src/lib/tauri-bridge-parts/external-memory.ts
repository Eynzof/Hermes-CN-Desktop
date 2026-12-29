import { invokeCommand } from "./ipc-helpers";

export type MemoryAgent =
  | "claude"
  | "codex"
  | "gemini"
  | "workbuddy"
  | "pi"
  | "hermes"
  | "dsh"
  | "codexSqlite"
  | "doubao";

export interface BridgeFile {
  fileId: string;
  agent: MemoryAgent;
  name: string;
  size: number;
  mtime: number;
  truncated: boolean;
  reason: string | null;
}

export interface BridgeStatus {
  files: BridgeFile[];
  orphanedClone: boolean;
  syncedAt: number | null;
}

export interface BridgePreview {
  previewId: string | null;
  files: (BridgeFile & { content: string | null })[];
}

export const externalMemory = {
  discover: (targetProfile: string) =>
    invokeCommand<{ enabled: boolean; agents: MemoryAgent[] }>("external_memory_discover", { targetProfile }),
  files: (targetProfile: string, agent: MemoryAgent) =>
    invokeCommand<BridgeFile[]>("external_memory_files", { targetProfile, agent }),
  preview: (targetProfile: string, fileIds: string[]) =>
    invokeCommand<BridgePreview>("external_memory_preview", { targetProfile, fileIds }),
  connect: (targetProfile: string, previewId: string) =>
    invokeCommand<BridgeStatus>("external_memory_connect", { targetProfile, previewId }),
  refresh: (targetProfile: string) => invokeCommand<BridgeStatus>("external_memory_refresh", { targetProfile }),
  remove: (targetProfile: string, fileId: string) =>
    invokeCommand<BridgeStatus>("external_memory_remove", { targetProfile, fileId }),
  disconnect: (targetProfile: string) =>
    invokeCommand<BridgeStatus>("external_memory_disconnect", { targetProfile }),
  inspect: (targetProfile: string, workspacePath: string) =>
    invokeCommand<string>("inspect_workspace_git_handoff", { targetProfile, workspacePath }),
};

export type ExternalMemoryBridge = typeof externalMemory;
