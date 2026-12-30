import { useEffect, useMemo, useState } from "react";
import {
  ChatSearchIcon,
  CtrlChevronRightIcon,
  CtrlCloseIcon,
  NavExternalIcon,
} from "@hermes/icons";
import { Badge, Button, Select } from "@hermes/shared-ui";
import {
  filterPersonaMarket,
  loadPersonaPrompt,
  personaMarketCategories,
  personaMarketItems,
  personaMarketSource,
  type PersonaMarketItem,
} from "@/lib/persona-market";
import {
  getPersonaCategoryIcon,
  orderedPersonaCategories,
  sortPersonaMarketItems,
} from "@/lib/soul-persona-icons";
import { hashSoul } from "@/lib/soul-store";
import { formatOperationError } from "@/lib/error-normalizer";
import { PersonaPreviewDrawer } from "./persona-preview-drawer";
import s from "./persona-catalog-panel.module.css";

const PAGE_SIZE = 24;

interface PersonaCatalogPanelProps {
  profileLabel: string;
  currentHash: string | null;
  currentSoul: string;
  dirty: boolean;
  applying: boolean;
  activePersonaId: string | null;
  presetPersonaIds: ReadonlySet<string>;
  onApply(prompt: string, persona: PersonaMarketItem): Promise<boolean>;
  onApplyAndEdit(prompt: string, persona: PersonaMarketItem): Promise<boolean>;
  onSaveAsPreset(prompt: string, persona: PersonaMarketItem): Promise<void>;
}

export function PersonaCatalogPanel({
  profileLabel,
  currentHash,
  currentSoul,
  dirty,
  applying,
  activePersonaId,
  presetPersonaIds,
  onApply,
  onApplyAndEdit,
  onSaveAsPreset,
}: PersonaCatalogPanelProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [selected, setSelected] = useState<PersonaMarketItem | null>(null);
  const [prompt, setPrompt] = useState("");
  const [loadingPrompt, setLoadingPrompt] = useState(false);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ id: string; hash: string } | null>(null);
  const [savedPresetIds, setSavedPresetIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (applied && currentHash !== applied.hash) {
      setApplied(null);
    }
  }, [applied, currentHash]);

  const categories = useMemo(
    () => orderedPersonaCategories(personaMarketCategories, personaMarketItems),
    [],
  );

  const filtered = useMemo(
    () => sortPersonaMarketItems(filterPersonaMarket(query, category)),
    [query, category],
  );
  const visible = filtered.slice(0, visibleCount);
  const hasActiveFilter = query.trim().length > 0 || category !== "all";

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [query, category]);

  useEffect(() => {
    if (!selected) {
      setPrompt("");
      setPromptError(null);
      return;
    }
    let cancelled = false;
    setLoadingPrompt(true);
    setPromptError(null);
    void loadPersonaPrompt(selected.id)
      .then((content) => {
        if (!cancelled) setPrompt(content);
      })
      .catch((error: unknown) => {
        if (!cancelled) setPromptError(formatOperationError(error, "读取人格模板"));
      })
      .finally(() => {
        if (!cancelled) setLoadingPrompt(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selected]);

  const resetFilters = () => {
    setQuery("");
    setCategory("all");
  };

  const openPersona = (persona: PersonaMarketItem) => {
    setPrompt("");
    setLoadingPrompt(true);
    setPromptError(null);
    setSelected(persona);
  };

  return (
    <section className={s.catalog} aria-label="人格库">
      <div className={s.sectionHead}>
        <h2>人格库</h2>
        <span className={s.totalCount}>{personaMarketItems.length}</span>
      </div>

      <div className={s.filters}>
        <label className={s.searchBox}>
          <ChatSearchIcon size={16} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索人格名称、领域或关键词…"
            aria-label="搜索人格"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="清空搜索">
              <CtrlCloseIcon size={16} />
            </button>
          )}
        </label>
        <label className={s.categorySelect}>
          <Select
            fullWidth={false}
            value={category}
            aria-label="选择领域"
            onChange={(event) => setCategory(event.target.value)}
          >
            <option value="all">全部领域 ({categories.length})</option>
            {categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} ({item.count})
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className={s.pillRail} role="group" aria-label="领域筛选">
        <button
          type="button"
          className={s.pill}
          data-active={category === "all" ? "true" : undefined}
          onClick={() => setCategory("all")}
        >
          <span>全部</span>
          <span className={s.pillCount}>{personaMarketItems.length}</span>
        </button>
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            className={s.pill}
            data-active={category === item.id ? "true" : undefined}
            onClick={() => setCategory(item.id)}
          >
            <span>{item.label}</span>
            <span className={s.pillCount}>{item.count}</span>
          </button>
        ))}
      </div>

      {hasActiveFilter && visible.length > 0 && (
        <div className={s.resultBar}>
          <span>匹配 {filtered.length} 个</span>
          <button type="button" onClick={resetFilters}>
            重置筛选
          </button>
        </div>
      )}

      {visible.length > 0 ? (
        <div className={s.grid} role="list" aria-label="人格列表">
          {visible.map((persona) => {
            const Icon = getPersonaCategoryIcon(persona.category);
            const isActive = activePersonaId === persona.id;
            const isPreset = presetPersonaIds.has(persona.id) || savedPresetIds.has(persona.id);
            return (
              <button
                type="button"
                role="listitem"
                key={persona.id}
                className={s.card}
                data-active={isActive ? "true" : undefined}
                onClick={() => openPersona(persona)}
              >
                <span className={s.iconBox} aria-hidden="true">
                  <Icon size={16} />
                </span>
                <span className={s.cardBody}>
                  <span className={s.cardTitleRow}>
                    <strong>{persona.name}</strong>
                    {isActive && (
                      <Badge tone="neutral" variant="soft" size="sm">
                        使用中
                      </Badge>
                    )}
                  </span>
                  <span className={s.description}>{persona.description}</span>
                  <span className={s.cardMeta}>
                    {persona.categoryLabel}
                    {isPreset ? " · 已存预设" : ""}
                  </span>
                </span>
                <span className={s.cardArrow} aria-hidden="true">
                  <CtrlChevronRightIcon size={16} />
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className={s.empty}>
          <p>没有匹配的人格</p>
          <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
            重置筛选
          </Button>
        </div>
      )}

      {visibleCount < filtered.length && (
        <div className={s.loadMore}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
          >
            查看更多 · 还剩 {filtered.length - visibleCount} 个
          </Button>
        </div>
      )}

      <footer className={s.attribution}>
        <span>模板源自 Agency Agents（MIT）及社区中文译本</span>
        <a href={personaMarketSource.upstreamRepository} target="_blank" rel="noreferrer">
          官方项目 <NavExternalIcon size={12} />
        </a>
        <a href={personaMarketSource.translationRepository} target="_blank" rel="noreferrer">
          中文译本 <NavExternalIcon size={12} />
        </a>
      </footer>

      <PersonaPreviewDrawer
        persona={selected}
        prompt={prompt}
        loadingPrompt={loadingPrompt}
        error={promptError}
        profileLabel={profileLabel}
        currentSoul={currentSoul}
        dirty={dirty}
        applying={applying}
        isPresetSaved={
          selected !== null &&
          (presetPersonaIds.has(selected.id) || savedPresetIds.has(selected.id))
        }
        isApplied={
          selected !== null &&
          (activePersonaId === selected.id ||
            (applied?.id === selected.id && applied.hash === currentHash))
        }
        onClose={() => setSelected(null)}
        onApply={async (nextPrompt, persona) => {
          const ok = await onApply(nextPrompt, persona);
          if (ok) {
            setApplied({ id: persona.id, hash: hashSoul(nextPrompt) });
          }
          return ok;
        }}
        onApplyAndEdit={async (nextPrompt, persona) => {
          const ok = await onApplyAndEdit(nextPrompt, persona);
          if (ok) {
            setApplied({ id: persona.id, hash: hashSoul(nextPrompt) });
            setSelected(null);
          }
          return ok;
        }}
        onSaveAsPreset={async (nextPrompt, persona) => {
          await onSaveAsPreset(nextPrompt, persona);
          setSavedPresetIds((prev) => {
            const next = new Set(prev);
            next.add(persona.id);
            return next;
          });
        }}
      />
    </section>
  );
}
