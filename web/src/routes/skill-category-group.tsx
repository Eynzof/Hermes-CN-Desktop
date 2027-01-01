import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { Collapsible, CollapsibleChevron, prefersReducedMotion } from "@/components/ui/collapsible";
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
  const trimmedSearch = search.trim();
  const [trackedSearch, setTrackedSearch] = useState(trimmedSearch);
  const [searchCollapsed, setSearchCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  if (trackedSearch !== trimmedSearch) {
    setTrackedSearch(trimmedSearch);
    if (searchCollapsed.size > 0) {
      setSearchCollapsed(new Set());
    }
  }

  const isSearching = trimmedSearch.length > 0;
  const activeSearchCollapsed = isSearching && trackedSearch === trimmedSearch ? searchCollapsed : null;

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
        setSearchCollapsed((prev) => {
          const next = new Set(prev);
          if (next.has(groupKey)) next.delete(groupKey);
          else next.add(groupKey);
          return next;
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
    setSearchCollapsed((prev) => {
      if (!prev.has(groupKey)) return prev;
      const next = new Set(prev);
      next.delete(groupKey);
      return next;
    });
  }, []);

  return { isCategoryOpen, toggleCategory, ensureExpanded };
}

export function useSkillListJumpScroll(input: {
  tab: SkillTab;
  isLoading: boolean;
  skillsReady: boolean;
  filtered: readonly SkillInfo[];
  groupedLength: number;
  profileKey: string;
}) {
  const { tab, isLoading, skillsReady, filtered, groupedLength, profileKey } = input;
  const skillsListRef = useRef<HTMLDivElement | null>(null);
  const scrollTokenRef = useRef(0);
  const [pendingScrollTarget, setPendingScrollTarget] = useState<{
    tab: SkillTab;
    name: string;
    token: number;
  } | null>(null);
  const [highlightedSkillName, setHighlightedSkillName] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const scheduleSkillScroll = useCallback((targetTab: SkillTab, name: string) => {
    scrollTokenRef.current += 1;
    setPendingScrollTarget({ tab: targetTab, name, token: scrollTokenRef.current });
  }, []);

  const clearJumpScrollState = useCallback(() => {
    setPendingScrollTarget(null);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightedSkillName(null);
  }, []);

  const triggerJumpHighlight = useCallback((name: string) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    setHighlightedSkillName(name);
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedSkillName((current) => (current === name ? null : current));
    }, 1_400);
  }, []);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearJumpScrollState();
  }, [clearJumpScrollState, profileKey]);

  useEffect(() => {
    if (!pendingScrollTarget) return;
    if (tab !== pendingScrollTarget.tab) return;
    if (isLoading || !skillsReady) return;
    const container = skillsListRef.current;
    if (!container) return;

    let targetEl: HTMLElement | null = null;
    const rows = container.querySelectorAll<HTMLElement>("[data-skill-name]");
    for (const row of rows) {
      if (row.dataset.skillName === pendingScrollTarget.name) {
        targetEl = row;
        break;
      }
    }
    if (!targetEl) {
      if (!filtered.some((sk) => sk.name === pendingScrollTarget.name)) {
        setPendingScrollTarget(null);
      }
      return;
    }

    setPendingScrollTarget(null);
    if (typeof targetEl.scrollIntoView === "function") {
      const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
      targetEl.scrollIntoView({ block: "center", behavior });
    }
    triggerJumpHighlight(pendingScrollTarget.name);
  }, [filtered, groupedLength, isLoading, pendingScrollTarget, skillsReady, tab, triggerJumpHighlight]);

  return {
    skillsListRef,
    highlightedSkillName,
    scheduleSkillScroll,
    clearJumpScrollState,
  };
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
  highlightedSkillName?: string | null;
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
  highlightedSkillName = null,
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
          <span className={s.groupHeadCn} title={label}>{label}</span>
          {label !== category ? (
            <span className={s.groupHeadEn} title={category}>{category}</span>
          ) : null}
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
                highlighted={highlightedSkillName === sk.name}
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
