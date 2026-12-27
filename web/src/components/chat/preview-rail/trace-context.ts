import { createContext } from "react";
import type {
  HermesUIMessage,
  SessionDetail,
  SessionMessage,
  SessionUsageResult,
} from "@hermes/protocol";
import type { ContextInspector } from "@/hooks/use-context-inventory";
import type { UiTurnStats } from "@/lib/ui-store";
import type { CliDelegationEntry } from "@/stores/cli-delegations";
import type { SubagentProgress } from "@/stores/subagents";
import type { ChatMessage } from "../chat-types";

export interface TraceFocusRequest {
  turnIndex?: number;
  messageId?: string;
  spanId?: string;
  nonce: number;
}

export interface TraceChatContextValue {
  openTraceForMessage: (target: { messageId?: string; turnIndex?: number }) => void;
}

export const TraceChatContext = createContext<TraceChatContextValue | null>(null);

export interface PreviewRailTraceTabProps {
  sessionId: string;
  gatewaySessionId?: string;
  ownerProfile?: string | null;
  rawMessages?: readonly SessionMessage[];
  runtimeMessages?: readonly HermesUIMessage[];
  chatMessages?: readonly ChatMessage[];
  turnStats?: readonly UiTurnStats[];
  sessionDetail?: SessionDetail | null;
  sessionUsage?: SessionUsageResult | null;
  contextInspector?: ContextInspector;
  subagents?: readonly SubagentProgress[];
  cliDelegations?: readonly CliDelegationEntry[];
  isLiveSession?: boolean;
  runtimeIsBusy?: boolean;
  turnStartedAt?: number;
  turnFirstTokenAt?: number;
  focusRequest?: TraceFocusRequest | null;
  onJumpToMessage?: (messageId: string) => void;
  onOpenSubagents?: () => void;
}
