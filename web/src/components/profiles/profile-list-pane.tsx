import { useMemo } from "react";
import { Badge, Button, StatusDot } from "@hermes/shared-ui";
import {
  AiMigrationIcon,
  AiProfilesIcon,
  ChatSearchIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
} from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import { AgentAvatar } from "@/components/bots/agent-avatar";
import type { ProfileDisplayInfo } from "@/lib/profile-display";
import s from "./profile-list-pane.module.css";

export interface ProfileListPaneProps {
  profiles: readonly ProfileSummary[];
  activeProfileName: string;
  selectedProfileName: string | null;
  dirtyProfileName: string | null;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  resolveDisplay: (name: string) => ProfileDisplayInfo;
  onSelectProfile: (name: string) => void;
  onCreateProfile: () => void;
  onOpenWizard: () => void;
}

/**
 * 左侧档案列表栏（Master）：统计 + 搜索 + 新建/向导 + 紧凑纵向列表。
 * 去除卡片上占版面的完整本机路径和厚重绿框，点击即高亮选中并在右侧加载详情。
 */
export function ProfileListPane({
  profiles,
  activeProfileName,
  selectedProfileName,
  dirtyProfileName,
  searchQuery,
  onSearchChange,
  resolveDisplay,
  onSelectProfile,
  onCreateProfile,
  onOpenWizard,
}: ProfileListPaneProps) {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredProfiles = useMemo(() => {
    if (!normalizedQuery) return profiles;
    return profiles.filter((profile) => {
      const info = resolveDisplay(profile.name);
      return (
        info.label.toLowerCase().includes(normalizedQuery) ||
        profile.name.toLowerCase().includes(normalizedQuery) ||
        (profile.model ?? "").toLowerCase().includes(normalizedQuery) ||
        (profile.provider ?? "").toLowerCase().includes(normalizedQuery)
      );
    });
  }, [normalizedQuery, profiles, resolveDisplay]);

  return (
    <aside className={s.masterPane} aria-label="档案列表">
      <div className={s.masterHeader}>
        <div className={s.masterTopRow}>
          <span className={s.masterCount}>共 {profiles.length} 个档案</span>
        </div>
        <div className={s.masterActions}>
          <Button
            variant="solid"
            tone="accent"
            size="sm"
            fullWidth
            leadingIcon={<CtrlPlusIcon size={16} />}
            onClick={onCreateProfile}
          >
            新建档案
          </Button>
          <Button
            variant="outline"
            size="sm"
            fullWidth
            leadingIcon={<AiMigrationIcon size={16} />}
            onClick={onOpenWizard}
          >
            创建向导
          </Button>
        </div>
        <div className={s.searchShell}>
          <ChatSearchIcon size={16} className={s.searchIcon} aria-hidden="true" />
          <input
            type="search"
            className={s.searchInput}
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="搜索档案名、标识或模型…"
            aria-label="搜索档案"
          />
          {searchQuery ? (
            <button
              type="button"
              className={s.searchClear}
              onClick={() => onSearchChange("")}
              aria-label="清除搜索"
            >
              <CtrlCloseIcon size={12} />
            </button>
          ) : null}
        </div>
      </div>

      <div className={s.masterList} role="listbox" aria-label="所有档案">
        {filteredProfiles.length === 0 ? (
          <div className={s.listEmpty}>没有匹配“{searchQuery.trim()}”的档案。</div>
        ) : (
          filteredProfiles.map((profile) => {
            const info = resolveDisplay(profile.name);
            const isSelected = profile.name === selectedProfileName;
            const isActive = profile.name === activeProfileName;
            const isDirty = profile.name === dirtyProfileName;

            return (
              <button
                key={profile.name}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-selected={isSelected ? "true" : undefined}
                data-active={isActive ? "true" : undefined}
                data-profile={profile.name}
                className={s.listItem}
                onClick={() => onSelectProfile(profile.name)}
              >
                {info.avatarAgent ? (
                  <span className={s.listItemAvatar} aria-hidden="true">
                    <AgentAvatar agent={info.avatarAgent} size={32} />
                  </span>
                ) : (
                  <span className={s.listItemAvatarFallback} aria-hidden="true">
                    <AiProfilesIcon size={16} />
                  </span>
                )}

                <span className={s.listItemBody}>
                  <span className={s.listItemHead}>
                    <span className={s.listItemTitle} title={info.label}>
                      {info.label}
                    </span>
                    {info.secondarySlug ? (
                      <span className={s.listItemSlug} title={`目录标识：${info.secondarySlug}`}>
                        {info.secondarySlug}
                      </span>
                    ) : null}
                    <span className={s.listItemBadges}>
                      {isDirty ? (
                        <span
                          className={s.dirtyDot}
                          title="有未保存的更改"
                          aria-label="有未保存的更改"
                        />
                      ) : null}
                      {isActive ? (
                        <Badge tone="success" variant="soft" size="sm">
                          当前
                        </Badge>
                      ) : null}
                      {profile.is_default ? (
                        <Badge tone="neutral" variant="soft" size="sm">
                          默认
                        </Badge>
                      ) : null}
                      <StatusDot
                        tone={profile.gateway_running ? "success" : "neutral"}
                        size="xs"
                        title={profile.gateway_running ? "网关运行中" : "网关已停止"}
                      />
                    </span>
                  </span>

                  <span className={s.listItemMeta}>
                    <span
                      className={s.listItemModel}
                      title={profile.model ?? "未配置模型"}
                    >
                      {profile.model ?? "未配置模型"}
                    </span>
                    <span className={s.listItemSkills}>· {profile.skill_count} 技能</span>
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
