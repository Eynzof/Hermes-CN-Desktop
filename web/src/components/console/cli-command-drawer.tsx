import { useMemo, useState } from "react";
import { ChatPlayIcon, ChatSearchIcon, CtrlCloseIcon } from "@hermes/icons";
import { filterCliCommandGroups } from "./cli-commands";
import s from "./cli-command-drawer.module.css";

export interface CliCommandDrawerProps {
  disabled: boolean;
  onInsertCommand: (command: string) => void;
  onRunCommand: (command: string) => void;
  onClose?: () => void;
}

export function CliCommandDrawer({
  disabled,
  onInsertCommand,
  onRunCommand,
  onClose,
}: CliCommandDrawerProps) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => filterCliCommandGroups(query), [query]);

  return (
    <aside
      className={s.drawer}
      data-testid="cli-command-drawer"
      aria-label="常用 Hermes 命令"
    >
      <div className={s.header}>
        <span className={s.title}>常用 Hermes 命令</span>
        {onClose ? (
          <button
            type="button"
            className={s.closeBtn}
            onClick={onClose}
            aria-label="收起常用命令侧栏"
            title="收起常用命令侧栏"
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className={s.searchBox}>
        <ChatSearchIcon size={12} className={s.searchIcon} aria-hidden="true" />
        <input
          type="search"
          className={s.searchInput}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索命令或用途…"
          aria-label="搜索常用 Hermes 命令"
          spellCheck={false}
        />
        {query ? (
          <button
            type="button"
            className={s.clearFilterBtn}
            onClick={() => setQuery("")}
            aria-label="清空搜索词"
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className={s.list}>
        {groups.length === 0 ? (
          <div className={s.empty}>没有匹配的 Hermes 命令</div>
        ) : (
          groups.map((group) => (
            <section key={group.id} className={s.group}>
              <h4 className={s.groupTitle}>{group.title}</h4>
              <div className={s.cards}>
                {group.items.map((item) => (
                  <div
                    key={item.id}
                    className={s.card}
                    data-testid={`cli-cmd-card-${item.id}`}
                    data-readonly={item.allowDirectRun ? "true" : "false"}
                  >
                    <div className={s.cardTop}>
                      <span className={s.cardLabel}>{item.label}</span>
                      <div className={s.cardActions}>
                        <button
                          type="button"
                          className={s.miniBtn}
                          data-testid={`cli-cmd-insert-${item.id}`}
                          disabled={disabled}
                          onClick={() => onInsertCommand(item.command)}
                          title={`填入：${item.command}`}
                        >
                          填入
                        </button>
                        {item.allowDirectRun ? (
                          <button
                            type="button"
                            className={`${s.miniBtn} ${s.runBtn}`}
                            data-testid={`cli-cmd-run-${item.id}`}
                            disabled={disabled}
                            onClick={() => onRunCommand(item.command)}
                            title={`直接运行：${item.command}`}
                            aria-label={`直接运行 ${item.label}`}
                          >
                            <ChatPlayIcon size={12} aria-hidden="true" />
                            <span>运行</span>
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <code className={s.code}>{item.command.trim()}</code>
                    <span className={s.desc}>{item.desc}</span>

                    {item.secondaryCommand ? (
                      <div className={s.secondaryRow}>
                        <code className={s.secondaryCode}>
                          {item.secondaryCommand.command.trim()}
                        </code>
                        <button
                          type="button"
                          className={s.secondaryInsertBtn}
                          data-testid={`cli-cmd-secondary-${item.id}`}
                          disabled={disabled}
                          onClick={() => onInsertCommand(item.secondaryCommand!.command)}
                          title={`仅填入等待确认：${item.secondaryCommand.command}`}
                        >
                          {item.secondaryCommand.label}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </aside>
  );
}
