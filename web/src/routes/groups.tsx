import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { CtrlCheckIcon, CtrlPlusIcon, SysFailIcon, SysWarnIcon } from "@hermes/icons";
import { ProfileAvatar } from "@/components/bots/profile-avatar";
import {
  CreateGroupDialog,
  useGroupCandidates,
} from "@/components/group-chat/create-group-dialog";
import { GroupLauncherForm } from "@/components/group-chat/group-launcher-form";
import {
  groupCreateHoldText,
  useGroupCapabilities,
  useGroupGatewayState,
  useGroupsLiveSync,
  type GroupGatewayPhase,
} from "@/hooks/use-group-chat";
import { useStartGroupGateway } from "@/hooks/use-start-group-gateway";
import { groupErrorText, isGroupsUnsupported } from "@/lib/group-chat/labels";
import { groupRoomRoute } from "@/lib/group-route-memory";
import {
  GROUP_TEMPLATES,
  matchTemplateMembers,
  type GroupTemplateDef,
} from "@/lib/group-chat/templates";
import { SectionShell } from "./section-shell";
import s from "./groups.module.css";

/** 网关没在跑、群归它所有时，工作台上方的说明。 */
const GATEWAY_HINT: Partial<Record<GroupGatewayPhase, string>> = {
  starting: "群聊服务启动中，已有的群稍后会出现。",
  paused: "群聊服务没能启动，已有的群暂时看不到，成员也不会回复。",
  stopped: "群聊服务已停止，已有的群暂时看不到，成员也不会回复。",
};

export function GroupsRoute() {
  useGroupsLiveSync();
  const navigate = useNavigate();
  const location = useLocation();
  const capabilities = useGroupCapabilities();
  const gatewayState = useGroupGatewayState();
  const gatewayPhase = gatewayState.phase;
  const gatewayStart = useStartGroupGateway();
  const { rows: candidates, loading: candidatesLoading } = useGroupCandidates();

  const [selectedTemplateId, setSelectedTemplateId] = useState<GroupTemplateDef["id"]>("product-review");
  const [dialogOpen, setDialogOpen] = useState(false);

  const unsupported =
    isGroupsUnsupported(capabilities.error) ||
    (capabilities.data && !capabilities.data.methods.includes("groups.create"));
  const unreachable = capabilities.isError && !unsupported;
  const driverDown = capabilities.data && !capabilities.data.driver;
  const gatewayHint = GATEWAY_HINT[gatewayPhase];
  const createBlocked = groupCreateHoldText(gatewayState);
  const createDisabled = Boolean(unsupported || createBlocked);

  // 兼容 ⌘K 全局快捷唤起弹窗兜底。
  const openCreateGroupNonce =
    typeof (location.state as { openCreateGroup?: unknown } | null)?.openCreateGroup === "number"
      ? (location.state as { openCreateGroup: number }).openCreateGroup
      : null;

  useEffect(() => {
    if (openCreateGroupNonce === null) return;
    if (!createDisabled) setDialogOpen(true);
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [createDisabled, location.pathname, location.search, navigate, openCreateGroupNonce]);

  const templateMatches = useMemo(
    () =>
      new Map(
        GROUP_TEMPLATES.map((tpl) => [tpl.id, matchTemplateMembers(tpl, candidates)] as const),
      ),
    [candidates],
  );

  const activeTemplate =
    GROUP_TEMPLATES.find((tpl) => tpl.id === selectedTemplateId) ?? GROUP_TEMPLATES[0]!;

  const healthy = !unsupported && !unreachable && !gatewayHint && !driverDown;

  return (
    <SectionShell
      title="新建协作群聊"
      sub="选一套场景班底或自由组建，建群后可直接发起首轮讨论"
    >
      <div className={s.launcher} data-testid="groups-launcher-page" data-tour="groups-workspace">
        <div className={s.introRow}>
          <div className={s.introText}>
            <h2 className={s.introTitle}>从模板快速组建多智能体群聊</h2>
            <p className={s.introSub}>
              {candidates.length > 0
                ? `已根据本地 ${candidates.length} 个可用身份自动匹配分工，选中模板即可微调并 30 秒开群。`
                : "按场景选一套协作班底，或直接自由勾选 2–6 位智能体。每个成员使用各自的模型、技能与记忆参与讨论。"}
            </p>
          </div>
          {healthy ? (
            <div className={s.healthPill} data-testid="groups-service-healthy">
              <span className={s.healthDot} aria-hidden="true" />
              <span>群聊服务运行中 · {candidates.length} 个身份就绪</span>
            </div>
          ) : null}
        </div>

        {unsupported ? (
          <div className={s.banner} data-tone="error">
            <SysFailIcon size={16} className={s.bannerIcon} aria-hidden="true" />
            <span>
              当前内核不支持群聊。请在「高级 → 更新与关于 → 软件更新」里把 Hermes 内核升级到 1.0 或更新版本。
            </span>
          </div>
        ) : unreachable ? (
          <div className={s.banner} data-tone="warn">
            <SysWarnIcon size={16} className={s.bannerIcon} aria-hidden="true" />
            <span>暂时连不上群聊服务：{groupErrorText(capabilities.error)}</span>
            <Button
              size="xs"
              variant="ghost"
              disabled={capabilities.isFetching}
              onClick={() => void capabilities.refetch()}
            >
              重试
            </Button>
          </div>
        ) : gatewayHint ? (
          <div
            className={s.banner}
            data-tone={gatewayPhase === "starting" ? "info" : "warn"}
            role="status"
          >
            {gatewayPhase === "starting" ? (
              <LoadingIndicator size="xs" />
            ) : (
              <SysWarnIcon size={16} className={s.bannerIcon} aria-hidden="true" />
            )}
            <span>{gatewayHint}</span>
            {gatewayPhase !== "starting" ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={gatewayStart.busy || gatewayStart.locked}
                onClick={() => void gatewayStart.start()}
              >
                {gatewayStart.busy ? "启动中…" : "启动群聊服务"}
              </Button>
            ) : null}
            {gatewayPhase !== "starting" && gatewayStart.error && !gatewayStart.busy ? (
              <span className={s.bannerDetail} role="alert">
                没能启动：{gatewayStart.error}
              </span>
            ) : null}
          </div>
        ) : driverDown ? (
          <div className={s.banner} data-tone="warn">
            <SysWarnIcon size={16} className={s.bannerIcon} aria-hidden="true" />
            <span>群聊服务没有运行，成员暂时不会回复。可以重启 Hermes 后再试。</span>
          </div>
        ) : null}

        <section className={s.templateSection} aria-label="内置高复用模板">
          <div className={s.sectionHead}>
            <span className={s.sectionTitle}>内置高复用模板</span>
            <span className={s.sectionHint}>点击切换预设班底、调度模式与群目标</span>
          </div>

          <div className={s.templateGrid} role="radiogroup" aria-label="群聊场景模板">
            {GROUP_TEMPLATES.map((tpl) => {
              const selected = tpl.id === activeTemplate.id;
              const match = templateMatches.get(tpl.id)!;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={s.templateCard}
                  data-selected={selected ? "true" : undefined}
                  data-testid={`group-template-${tpl.id}`}
                  onClick={() => setSelectedTemplateId(tpl.id)}
                >
                  <div className={s.templateTop}>
                    <span className={s.templateTitle}>{tpl.title}</span>
                    {selected ? (
                      <span className={s.templateCheck} aria-hidden="true">
                        <CtrlCheckIcon size={12} />
                      </span>
                    ) : tpl.isCustom ? (
                      <CtrlPlusIcon size={12} className={s.templatePlus} aria-hidden="true" />
                    ) : null}
                  </div>
                  <p className={s.templateDesc}>{tpl.description}</p>
                  <div className={s.templateFoot}>
                    <span className={s.templateModeChip}>{tpl.routingBadge}</span>
                    {tpl.isCustom ? (
                      <span className={s.templateMatchText}>2–6 位成员</span>
                    ) : (
                      <span className={s.templateMatchRight}>
                        {match.matchedProfiles.length > 0 ? (
                          <span className={s.templateAvatars} aria-hidden="true">
                            {match.matchedProfiles.slice(0, 4).map((profile) => (
                              <span key={profile} className={s.templateAvatarCell}>
                                <ProfileAvatar profile={profile} size={16} />
                              </span>
                            ))}
                          </span>
                        ) : null}
                        <span className={s.templateMatchText}>
                          匹配 {match.matchedCount}/{match.totalSlots}
                        </span>
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <GroupLauncherForm
          template={activeTemplate}
          candidates={candidates}
          candidatesLoading={candidatesLoading}
          disabled={createDisabled}
          disabledReason={createBlocked || (unsupported ? "当前内核不支持群聊" : undefined)}
          onCreated={(room) => navigate(groupRoomRoute(room.room_id))}
        />
      </div>

      <CreateGroupDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onCreated={(room) => navigate(groupRoomRoute(room.room_id))}
      />
    </SectionShell>
  );
}
