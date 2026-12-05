import {
  Archive,
  BookOpen,
  Bot,
  Brain,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePause,
  Code,
  FileText,
  Globe,
  Hand,
  Lightbulb,
  ListChecks,
  Mail,
  MessageSquareText,
  PencilLine,
  Search,
  Send,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { HistoryItem, StateEvent, ToolKind } from "@/lib/activity";

export const KIND_ICON: Record<ToolKind, LucideIcon> = {
  read: FileText,
  search: Search,
  edit: PencilLine,
  command: SquareTerminal,
  code: Code,
  web: Globe,
  agent: Bot,
  skill: BookOpen,
  memory: Brain,
  plan: ListChecks,
  ask: CircleHelp,
  other: Wrench,
};

export const THOUGHT_ICON = Lightbulb;

export const STATE_ICON: Record<StateEvent["state"], LucideIcon> = {
  waiting_user: Hand,
  done: CircleCheck,
  error: CircleAlert,
  compacted: Archive,
  interrupted: CirclePause,
};

/** 时间线一项的图标（组按第一步的类别）。 */
export function itemIcon(item: HistoryItem): LucideIcon | null {
  switch (item.type) {
    case "received":
      return Mail;
    case "sent":
      return Send;
    case "narration":
      return MessageSquareText;
    case "state":
      return STATE_ICON[item.event.state];
    case "group": {
      const first = item.rows.find((row) => row.type === "step");
      return first?.type === "step" ? KIND_ICON[first.kind] : THOUGHT_ICON;
    }
    case "divider":
      return null;
  }
}
