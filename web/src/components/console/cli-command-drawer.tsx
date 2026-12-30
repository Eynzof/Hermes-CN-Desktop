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
      aria-label="Hermes CLI 常用命令"
    >
      <div className={s.header}>
        <span className={s.title}>CLI 常用命令</span>
        {onClose ? (
          <button
            type="button"
            className={s.closeBtn}
            onClick={onClose}
            aria-label="收起命令抽屉"
            title="收起命令抽屉"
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
          placeholder="过滤命令或用途…"
          aria-label="过滤 CLI 命令"
          spellCheck={false}
        />
        {query ? (
          <button
            type="button"
            className={s.clearFilterBtn}
            onClick={() => setQuery("")}
            aria-label="清空过滤词"
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className={s.hint}>点击卡片填入命令行不回车；只读诊断项支持右侧直接运行。</div>

      <div className={s.list}>
        {groups.length === 0 ? (
          <div className={s.empty}>没有匹配的 CLI 命令</div>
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
                    <button
                      type="button"
                      className={s.insertArea}
                      data-testid={`cli-cmd-insert-${item.id}`}
                      disabled={disabled}
                      onClick={() => onInsertCommand(item.command)}
                      title={`填入：${item.command}`}
                    >
                      <span className={s.cardHead}>
                        <span className={s.cardLabel}>{item.label}</span>
                        {!item.allowDirectRun ? (
                          <span className={s.insertOnlyBadge}>仅填入</span>
                        ) : null}
                      </span>
                      <code className={s.code}>{item.command.trim()}</code>
                      <span className={s.desc}>{item.desc}</span>
                    </button>

                    {item.allowDirectRun ? (
                      <button
                        type="button"
                        className={s.runBtn}
                        data-testid={`cli-cmd-run-${item.id}`}
                        disabled={disabled}
                        onClick={() => onRunCommand(item.command)}
                        title={`直接运行：${item.command}`}
                        aria-label={`直接运行 ${item.label}`}
                      >
                        <ChatPlayIcon size={12} aria-hidden="true" />
                      </button>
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
