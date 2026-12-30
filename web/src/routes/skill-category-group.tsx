import { useCallback, useId, useMemo, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { isRequiredCoreSkill } from "@/lib/required-skills";
import { resolveSkillCategory } from "@/lib/skill-translations";
import { CategorySwitch, SkillRow, type SkillTab } from "./skills-panels";
import s from "./skill-category-group.module.css";

/**
 * Tracks per-tab collapsed skill categories while force-expanding matching groups
 * whenever a search query is active without clobbering the user's manual collapsed set.
 */
export function useSkillCategoryCollapse(tab: SkillTab, search: string) {
  const [collapsedCategories, setCollapsedCategories] = useState<ReadonlySet<string>>(() => new Set());
  const [searchToggleOverride, setSearchToggleOverride] = useState<{
    query: string;
    collapsed: ReadonlySet<string>;
  }>({ query: "", collapsed: new Set() });

  const trimmedSearch = search.trim();
  const isSearching = trimmedSearch.length > 0;
  const activeSearchCollapsed =
    isSearching && searchToggleOverride.query === trimmedSearch ? searchToggleOverride.collapsed : null;

  const isCategoryOpen = useCallback(
    (category: string): boolean => {
      const groupKey = `${tab}:${category}`;
      if (isSearching) return !(activeSearchCollapsed?.has(groupKey) ?? false);
      return !collapsedCategories.has(groupKey);
    },
    [activeSearchCollapsed, collapsedCategories, isSearching, tab],
  );

  const toggleCategory = useCallback(
    (category: string) => {
      const groupKey = `${tab}:${category}`;
      if (trimmedSearch.length > 0) {
        setSearchToggleOverride((prev) => {
          const next = prev.query === trimmedSearch ? new Set(prev.collapsed) : new Set<string>();
          if (next.has(groupKey)) next.delete(groupKey);
          else next.add(groupKey);
          return { query: trimmedSearch, collapsed: next };
        });
        return;
      }
      setCollapsedCategories((prev) => {
        const next = new Set(prev);
        if (next.has(groupKey)) next.delete(groupKey);
        else next.add(groupKey);
        return next;
      });
    },
    [tab, trimmedSearch],
  );

  const ensureExpanded = useCallback((targetTab: SkillTab, category: string) => {
    const groupKey = `${targetTab}:${category}`;
    setCollapsedCategories((prev) => {
      if (!prev.has(groupKey)) return prev;
      const next = new Set(prev);
      next.delete(groupKey);
      return next;
    });
  }, []);

  return { isCategoryOpen, toggleCategory, ensureExpanded };
}

export function groupBuiltinByCategory(builtin: readonly SkillInfo[]): Map<string, SkillInfo[]> {
  const map = new Map<string, SkillInfo[]>();
  for (const sk of builtin) {
    const cat = resolveSkillCategory(sk.name, sk.category);
    const arr = map.get(cat) ?? [];
    arr.push(sk);
    map.set(cat, arr);
  }
  return map;
}

export interface SkillCategoryGroupProps {
  category: string;
  label: string;
  items: readonly SkillInfo[];
  open: boolean;
  onToggle: () => void;
  tab: SkillTab;
  selectedSkillName: string | null;
  essential: ReadonlySet<string>;
  isSkillTogglePending: (name: string) => boolean;
  onSelectSkill: (skill: SkillInfo) => void;
  onToggleSkill: (skill: SkillInfo) => void;
  /** Built-in skills in this category (unfiltered) when bulk CategorySwitch is enabled. */
  categoryBuiltinSkills?: readonly SkillInfo[];
  switchPending?: boolean;
  onSwitchCategory?: (action: "enable" | "disable", names: string[]) => void;
}

export function SkillCategoryGroup({
  category,
  label,
  items,
  open,
  onToggle,
  tab,
  selectedSkillName,
  essential,
  isSkillTogglePending,
  onSelectSkill,
  onToggleSkill,
  categoryBuiltinSkills,
  switchPending = false,
  onSwitchCategory,
}: SkillCategoryGroupProps) {
  const headRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const { switchableInCategory, lockedInCategory } = useMemo(() => {
    if (!categoryBuiltinSkills || !onSwitchCategory) {
      return { switchableInCategory: null, lockedInCategory: 0 };
    }
    const switchable = categoryBuiltinSkills.filter(
      (sk) => !isRequiredCoreSkill(sk, essential),
    );
    return {
      switchableInCategory: switchable,
      lockedInCategory: categoryBuiltinSkills.length - switchable.length,
    };
  }, [categoryBuiltinSkills, essential, onSwitchCategory]);

  return (
    <section
      className={s.groupSection}
      data-skill-category-group={category}
      data-expanded={open ? "true" : "false"}
    >
      <div ref={headRef} className={s.groupHead}>
        <button
          type="button"
          className={s.groupToggle}
          data-skill-group-toggle={category}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
        >
          <CollapsibleChevron
            open={open}
            lockstep
            size={12}
            className={s.groupChevron}
          />
          <span className={s.groupHeadCn}>{label}</span>
          <span className={s.groupHeadEn}>{category}</span>
          <span className={s.groupHeadNum}>{items.length}</span>
        </button>

        {switchableInCategory && onSwitchCategory ? (
          <CategorySwitch
            label={label}
            // 整组开关管这个分类的全部可停用内置技能，和当前的搜索、筛选无关，自动跳过系统必选。
            skills={switchableInCategory}
            lockedCount={lockedInCategory}
            pending={switchPending}
            onSwitch={onSwitchCategory}
          />
        ) : null}
      </div>

      <Collapsible
        id={panelId}
        open={open}
        mode="reveal"
        progressTargetRef={headRef}
        anchorRef={headRef}
      >
        <div className={s.groupItems}>
          {items.map((sk) => {
            const required = isRequiredCoreSkill(sk, essential);
            return (
              <SkillRow
                key={sk.name}
                skill={sk}
                active={selectedSkillName === sk.name}
                onSelect={() => onSelectSkill(sk)}
                onToggle={() => onToggleSkill(sk)}
                showBuiltinTag={tab === "builtin" && selectedSkillName === sk.name}
                essential={required}
                pending={isSkillTogglePending(sk.name)}
              />
            );
          })}
        </div>
      </Collapsible>
    </section>
  );
}
