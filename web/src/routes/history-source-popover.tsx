import { useMemo, useState } from "react";
import { Popover } from "@hermes/shared-ui";
import { ChatPinIcon, ChatPinOffIcon, ChatSearchIcon } from "@hermes/icons";
import { getSourceMeta, groupSourcesByCategory } from "@/lib/source-meta";
import s from "./history.module.css";

export interface SourcePopoverProps {
  selected: string | null;
  pinned: Set<string>;
  counts: Map<string, number>;
  onSelect: (key: string | null) => void;
  onTogglePin: (key: string) => void;
  onClose: () => void;
}

export function SourcePopover({
  selected,
  pinned,
  counts,
  onSelect,
  onTogglePin,
  onClose,
}: SourcePopoverProps) {
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const sources = Array.from(counts.entries()).map(([key, count]) => ({ key, count }));
    return groupSourcesByCategory(sources);
  }, [counts]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) || item.key.toLowerCase().includes(q),
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [groups, query]);

  return (
    <Popover.Portal>
      <Popover.Content
        className={s.popover}
        align="start"
        side="bottom"
        role="dialog"
        aria-label="来源筛选"
      >
        <div className={s.popHead}>
          <ChatSearchIcon size={12} />
          <input
            className={s.popSearch}
            placeholder="搜索来源…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoFocus
          />
        </div>
        <div className={s.popBody}>
          {filteredGroups.length === 0 ? (
            <div className={s.popEmpty}>未找到来源</div>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.group} className={s.popGroup}>
                <div className={s.popGroupLabel}>
                  {group.label} · {group.items.length}
                </div>
                {group.items.map((item) => {
                  const isSelected = selected === item.key;
                  const pinnedHere = pinned.has(item.key);
                  return (
                    <div
                      key={item.key}
                      className={s.popRow}
                      data-checked={isSelected ? "true" : undefined}
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onSelect(item.key);
                        onClose();
                      }}
                    >
                      <span className={s.popName}>{item.label}</span>
                      <button
                        type="button"
                        className={s.popPin}
                        data-pinned={pinnedHere ? "true" : undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          onTogglePin(item.key);
                        }}
                        aria-label={pinnedHere ? "取消置顶" : "置顶"}
                        title={pinnedHere ? "取消置顶" : "置顶"}
                      >
                        {pinnedHere ? <ChatPinIcon size={12} /> : <ChatPinOffIcon size={12} />}
                      </button>
                      <span className={s.popCount}>{counts.get(item.key) ?? 0}</span>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className={s.popFoot}>
          <button
            type="button"
            className={s.popLink}
            onClick={() => {
              onSelect(null);
              onClose();
            }}
          >
            全部来源
          </button>
          <span className={s.popFootMeta}>
            {selected ? getSourceMeta(selected).label : "未选择"}
          </span>
        </div>
      </Popover.Content>
    </Popover.Portal>
  );
}
