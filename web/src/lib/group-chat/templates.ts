import type { GroupRoutingMode } from "@hermes/protocol";
import type { GroupCandidateRow } from "@/components/group-chat/create-group-dialog";

export interface GroupTemplateRoleSlot {
  id: string;
  label: string;
  keywords: readonly string[];
  isLead?: boolean;
}

export interface GroupTemplateDef {
  id: "product-review" | "code-review" | "topic-research" | "custom";
  title: string;
  description: string;
  defaultName: string;
  routing: GroupRoutingMode;
  routingBadge: string;
  purpose: string;
  slots: readonly GroupTemplateRoleSlot[];
  isCustom?: boolean;
}

export const GROUP_TEMPLATES: readonly GroupTemplateDef[] = [
  {
    id: "product-review",
    title: "产品方案评审会",
    description: "围绕方案可行性、成本测算与发布风险展开多角色评审，沉淀一页纪要。",
    defaultName: "产品方案评审会",
    routing: "lead",
    routingBadge: "组长统筹",
    purpose:
      "围绕方案可行性、成本测算与风险边界展开评审，最终由档案官沉淀一页纪要并明确待确认清单。",
    slots: [
      {
        id: "chief",
        label: "幕僚长",
        isLead: true,
        keywords: ["幕僚", "总管", "统筹", "产品", "pm", "chief", "lead", "cos", "strategy", "planner"],
      },
      {
        id: "research",
        label: "调研专家",
        keywords: ["调研", "研究", "分析", "竞品", "洞察", "research", "analyst", "scout", "search"],
      },
      {
        id: "finance",
        label: "财务官",
        keywords: ["财务", "成本", "定价", "商业", "预算", "cfo", "finance", "pricing", "biz", "cost"],
      },
      {
        id: "archivist",
        label: "档案官",
        keywords: ["档案", "纪要", "文档", "整理", "总结", "知识", "archiv", "doc", "writer", "note", "scribe"],
      },
    ],
  },
  {
    id: "code-review",
    title: "代码架构会诊",
    description: "多视角排查模块设计、并发状态机与边界风险，给出最小可执行改动。",
    defaultName: "代码架构会诊",
    routing: "auto",
    routingBadge: "智能分配",
    purpose:
      "针对模块设计、并发状态机与边界风险做多视角排查，给出可执行的最小改动方案。",
    slots: [
      {
        id: "architect",
        label: "架构师",
        isLead: true,
        keywords: ["架构", "系统", "技术", "design", "architect", "principal", "staff"],
      },
      {
        id: "engineer",
        label: "全栈工程",
        keywords: ["工程", "开发", "代码", "前端", "后端", "全栈", "dev", "code", "eng", "coder", "builder"],
      },
      {
        id: "security",
        label: "安全审计",
        keywords: ["安全", "审计", "测试", "质量", "风控", "sec", "audit", "qa", "review", "guard"],
      },
    ],
  },
  {
    id: "topic-research",
    title: "专题调研小组",
    description: "分维度收集一手资料与竞品证据，交叉核验论点后汇总结构化简报。",
    defaultName: "专题调研小组",
    routing: "everyone",
    routingBadge: "全员轮流",
    purpose:
      "围绕同一议题分维度收集证据、交叉核验结论，并整理结构化调研简报。",
    slots: [
      {
        id: "researcher",
        label: "调研专家",
        keywords: ["调研", "研究", "情报", "检索", "research", "scout", "search", "investigat"],
      },
      {
        id: "analyst",
        label: "竞品分析",
        keywords: ["竞品", "分析", "市场", "数据", "策略", "analyst", "market", "competi", "data", "finance"],
      },
      {
        id: "archivist",
        label: "档案官",
        keywords: ["档案", "纪要", "简报", "写作", "总结", "archiv", "writer", "doc", "editor", "scribe"],
      },
    ],
  },
  {
    id: "custom",
    title: "自由组建",
    description: "从空白开始自由挑选 2–6 位智能体，自主设定发言调度与协作约定。",
    defaultName: "",
    routing: "everyone",
    routingBadge: "自定义",
    purpose: "",
    slots: [],
    isCustom: true,
  },
];

export interface TemplateMatchResult {
  matchedProfiles: string[];
  leadProfile: string;
  matchedCount: number;
  totalSlots: number;
}

function candidateSearchText(row: GroupCandidateRow): string {
  return `${row.label} ${row.profile} ${row.summary} ${row.model}`.toLowerCase();
}

function scoreCandidateForSlot(row: GroupCandidateRow, slot: GroupTemplateRoleSlot): number {
  const labelLower = row.label.toLowerCase();
  const profileLower = row.profile.toLowerCase();
  const full = candidateSearchText(row);
  let score = 0;
  for (const rawKeyword of slot.keywords) {
    const kw = rawKeyword.toLowerCase();
    if (labelLower === kw || profileLower === kw) {
      score = Math.max(score, 100);
    } else if (labelLower.includes(kw)) {
      score = Math.max(score, 60);
    } else if (profileLower.includes(kw)) {
      score = Math.max(score, 45);
    } else if (full.includes(kw)) {
      score = Math.max(score, 25);
    }
  }
  return score;
}

/**
 * Deterministically matches local available agent profiles to a template's role slots
 * using Chinese/English keyword scoring (zero LLM latency).
 * Guarantees no duplicate profiles and fills up to `slots.length` when candidates exist
 * without fabricating nonexistent identities.
 */
export function matchTemplateMembers(
  template: GroupTemplateDef,
  candidates: readonly GroupCandidateRow[],
): TemplateMatchResult {
  if (template.isCustom || template.slots.length === 0) {
    return {
      matchedProfiles: [],
      leadProfile: "",
      matchedCount: 0,
      totalSlots: 0,
    };
  }

  const used = new Set<string>();
  const matchedProfiles: string[] = [];
  let leadProfile = "";

  for (const slot of template.slots) {
    let bestRow: GroupCandidateRow | null = null;
    let bestScore = 0;
    for (const row of candidates) {
      if (used.has(row.profile)) continue;
      const score = scoreCandidateForSlot(row, slot);
      if (score > bestScore) {
        bestScore = score;
        bestRow = row;
      }
    }
    if (bestRow) {
      used.add(bestRow.profile);
      matchedProfiles.push(bestRow.profile);
      if (slot.isLead && !leadProfile) {
        leadProfile = bestRow.profile;
      }
    }
  }

  const matchedCount = matchedProfiles.length;

  // If fewer than 2 matched by keywords, top up with available non-duplicate candidates
  // so the user still has an immediately runnable roster while accurately reporting matchedCount.
  if (matchedProfiles.length < 2 && candidates.length >= 2) {
    for (const row of candidates) {
      if (matchedProfiles.length >= Math.min(2, template.slots.length)) break;
      if (used.has(row.profile)) continue;
      used.add(row.profile);
      matchedProfiles.push(row.profile);
    }
  }

  if (!leadProfile && matchedProfiles.length > 0) {
    leadProfile = matchedProfiles[0]!;
  }

  return {
    matchedProfiles,
    leadProfile,
    matchedCount,
    totalSlots: template.slots.length,
  };
}
