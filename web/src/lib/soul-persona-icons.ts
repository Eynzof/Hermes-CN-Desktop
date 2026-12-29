import {
  AiSoulIcon,
  AiToolsIcon,
  AiTurboIcon,
  DocBundleIcon,
  DocChecklistIcon,
  DocCodeIcon,
  DocTreeIcon,
  ImChatBubbleIcon,
  ImChatMultiIcon,
  ImDesktopIcon,
  ImNetworkIcon,
  NavDocsIcon,
  NavKanbanIcon,
  SysActivityIcon,
  SysAnalyticsIcon,
  SysGaugeIcon,
  SysShieldOkIcon,
  UiPaletteIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import type { PersonaMarketItem } from "@/lib/persona-market";

/** 推荐领域排序：将常用工程与产品角色前置，避免默认首屏被单一垂直领域占满。 */
export const SOUL_CATEGORY_ORDER: readonly string[] = [
  "engineering",
  "product",
  "design",
  "marketing",
  "security",
  "testing",
  "project-management",
  "sales",
  "finance",
  "support",
  "academic",
  "paid-media",
  "game-development",
  "gis",
  "spatial-computing",
  "supply-chain",
  "specialized",
];

export const SOUL_FALLBACK_ICON: HermesIconComponent = AiSoulIcon;

export const SOUL_CATEGORY_ICONS: Readonly<Record<string, HermesIconComponent>> = {
  specialized: AiToolsIcon,
  engineering: DocCodeIcon,
  marketing: ImChatMultiIcon,
  "game-development": AiTurboIcon,
  gis: ImNetworkIcon,
  security: SysShieldOkIcon,
  design: UiPaletteIcon,
  sales: SysActivityIcon,
  testing: DocChecklistIcon,
  "paid-media": SysAnalyticsIcon,
  "project-management": NavKanbanIcon,
  support: ImChatBubbleIcon,
  "spatial-computing": ImDesktopIcon,
  product: DocBundleIcon,
  finance: SysGaugeIcon,
  academic: NavDocsIcon,
  "supply-chain": DocTreeIcon,
};

const CATEGORY_RANK = new Map(SOUL_CATEGORY_ORDER.map((id, index) => [id, index]));

function rankOf(category: string): number {
  return CATEGORY_RANK.get(category) ?? SOUL_CATEGORY_ORDER.length;
}

export function getPersonaCategoryIcon(category?: string | null): HermesIconComponent {
  if (!category) return SOUL_FALLBACK_ICON;
  return SOUL_CATEGORY_ICONS[category] ?? SOUL_FALLBACK_ICON;
}

export interface OrderedPersonaCategory {
  id: string;
  label: string;
  count: number;
}

export function orderedPersonaCategories(
  categories: readonly { id: string; label: string }[],
  items: readonly Pick<PersonaMarketItem, "category">[],
): OrderedPersonaCategory[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  }
  return [...categories]
    .map((category) => ({
      id: category.id,
      label: category.label,
      count: counts.get(category.id) ?? 0,
    }))
    .sort((a, b) => rankOf(a.id) - rankOf(b.id));
}

export function sortPersonaMarketItems(
  items: readonly PersonaMarketItem[],
): PersonaMarketItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const diff = rankOf(a.item.category) - rankOf(b.item.category);
      return diff !== 0 ? diff : a.index - b.index;
    })
    .map((entry) => entry.item);
}
