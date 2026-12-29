import { describe, expect, it } from "vitest";
import { personaMarketCategories, personaMarketItems } from "@/lib/persona-market";
import {
  SOUL_FALLBACK_ICON,
  getPersonaCategoryIcon,
  orderedPersonaCategories,
  sortPersonaMarketItems,
} from "./soul-persona-icons";

describe("soul-persona-icons", () => {
  it("maps every persona market category to a verified non-fallback @hermes/icons component", () => {
    expect(personaMarketCategories.length).toBe(17);
    for (const category of personaMarketCategories) {
      const Icon = getPersonaCategoryIcon(category.id);
      expect(typeof Icon).toMatch(/function|object/);
      expect(Icon).not.toBe(SOUL_FALLBACK_ICON);
    }
  });

  it("falls back to AiSoulIcon for unknown or empty categories", () => {
    expect(getPersonaCategoryIcon(undefined)).toBe(SOUL_FALLBACK_ICON);
    expect(getPersonaCategoryIcon(null)).toBe(SOUL_FALLBACK_ICON);
    expect(getPersonaCategoryIcon("unknown-category")).toBe(SOUL_FALLBACK_ICON);
  });

  it("orders categories with engineering first and counts matching all personas", () => {
    const ordered = orderedPersonaCategories(personaMarketCategories, personaMarketItems);
    expect(ordered[0]?.id).toBe("engineering");
    expect(ordered[ordered.length - 1]?.id).toBe("specialized");
    const total = ordered.reduce((sum, item) => sum + item.count, 0);
    expect(total).toBe(personaMarketItems.length);
  });

  it("sorts persona market items by recommended category order without dropping items", () => {
    const sorted = sortPersonaMarketItems(personaMarketItems);
    expect(sorted).toHaveLength(personaMarketItems.length);
    expect(sorted[0]?.category).toBe("engineering");
  });
});
