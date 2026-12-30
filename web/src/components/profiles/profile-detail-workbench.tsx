import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Field,
  Input,
  LoadingState,
  StatusDot,
  Textarea,
} from "@hermes/shared-ui";
import {
  AiSkillsIcon,
  ChatEditIcon,
  ChatUndoIcon,
  CtrlArrowLeftIcon,
  CtrlArrowRightIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import type { ProfileSoulResponse, ProfileSummary } from "@hermes/protocol";
import { classifyOperationError } from "@/lib/error-normalizer";
import {
  useDescribeProfileAuto,
  useUpdateProfileDescription,
} from "@/hooks/use-profiles";
import { SOUL_CHAR_LIMIT, useSoul } from "@/hooks/use-soul";
import { soulStoreQueryKey } from "@/hooks/use-soul-editor";
import {
  setProfileCustomLabel,
  type ProfileDisplayInfo,
} from "@/lib/profile-display";
import { writeSoulWithHistory } from "@/lib/soul-commit";
import { isMacLike } from "@/lib/soul-format";
import { ProfileIdentityHeader } from "./profile-identity-header";
import { ProfileModelSection } from "./profile-model-section";
import s from "./profile-detail-workbench.module.css";

export interface ProfileDetailWorkbenchHandle {
  saveAll: () => Promise<boolean>;
  discardAll: () => void;
}

export interface ProfileDetailWorkbenchProps {
  profile: ProfileSummary;
  display: ProfileDisplayInfo;
  isActive: boolean;
  isSwitching: boolean;
  switchDisabled: boolean;
  isAttached: boolean;
  followDefaultModel: boolean;
  onRequestSwitchActive: () => void;
  onManageSkills: () => void;
  onOpenRenameSlug: () => void;
  onRequestDelete: () => void;
  onBackToList: () => void;
  fetchSetupCommand: (name: string) => Promise<string>;
  onDirtyChange?: (dirtySections: string[]) => void;
}

function errText(err: unknown): string {
  return classifyOperationError(err, {
    domain: "operation",
    fallbackTitle: "操作失败，请稍后重试",
  }).title;
}

/**
 * 右侧一体化档案详情与编辑工作台（Detail）：
 * 顶部身份头 + 基本信息（单行名称 + 多行描述） + 模型配置（内置更改） +
 * 人格（SOUL.md 宽敞多行编辑区） + 技能与环境摘要。
 */
export const ProfileDetailWorkbench = forwardRef<
  ProfileDetailWorkbenchHandle,
  ProfileDetailWorkbenchProps
>(function ProfileDetailWorkbench(
  {
    profile,
    display,
    isActive,
    isSwitching,
    switchDisabled,
    isAttached,
    followDefaultModel,
    onRequestSwitchActive,
    onManageSkills,
    onOpenRenameSlug,
    onRequestDelete,
    onBackToList,
    fetchSetupCommand,
    onDirtyChange,
  },
  ref,
) {
  const qc = useQueryClient();
  const updateDescription = useUpdateProfileDescription();
  const describeAuto = useDescribeProfileAuto();
  const soulQuery = useSoul({ profile: profile.name });

  // ── 显示名称草稿 ──
  const [nameBaseline, setNameBaseline] = useState(display.label);
  const [nameDraft, setNameDraft] = useState(display.label);
  const [nameTouched, setNameTouched] = useState(false);

  useEffect(() => {
    if (!nameTouched) {
      setNameBaseline(display.label);
      setNameDraft(display.label);
    }
  }, [display.label, nameTouched]);

  // ── 职责描述草稿 ──
  const serverDesc = profile.description ?? "";
  const [descBaseline, setDescBaseline] = useState(serverDesc);
  const [descDraft, setDescDraft] = useState(serverDesc);
  const [descTouched, setDescTouched] = useState(false);
  const [autoDescHint, setAutoDescHint] = useState<string | null>(null);
  const [pendingOverwriteConfirm, setPendingOverwriteConfirm] = useState(false);
  const prevServerDescRef = useRef(serverDesc);

  useEffect(() => {
    if (prevServerDescRef.current === serverDesc) return;
    prevServerDescRef.current = serverDesc;
    if (!descTouched) {
      setDescBaseline(serverDesc);
      setDescDraft(serverDesc);
    }
  }, [serverDesc, descTouched]);

  // ── 人格（SOUL.md）草稿 ──
  const serverSoul = soulQuery.data
    ? soulQuery.data.exists
      ? soulQuery.data.content
      : ""
    : null;
  const [soulBaseline, setSoulBaseline] = useState<string | null>(() => serverSoul);
  const [soulDraft, setSoulDraft] = useState<string>(() => serverSoul ?? "");
  const [soulTouched, setSoulTouched] = useState(false);

  useEffect(() => {
    if (serverSoul === null) return;
    if (soulBaseline === null || !soulTouched) {
      setSoulBaseline(serverSoul);
      setSoulDraft(serverSoul);
    }
  }, [serverSoul, soulBaseline, soulTouched]);

  // ── 统一保存态与反馈 ──
  const [savingAll, setSavingAll] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const nameDirty = nameDraft.trim() !== nameBaseline.trim();
  const descDirty = descDraft !== descBaseline;
  const soulDirty = soulBaseline !== null && soulDraft !== soulBaseline;

  const dirtySections = useMemo(() => {
    const sections: string[] = [];
    if (nameDirty) sections.push("显示名称");
    if (descDirty) sections.push("职责描述");
    if (soulDirty) sections.push("人格");
    return sections;
  }, [nameDirty, descDirty, soulDirty]);

  const isDirty = dirtySections.length > 0;

  useEffect(() => {
    onDirtyChange?.(dirtySections);
  }, [dirtySections, onDirtyChange]);

  const discardAll = useCallback(() => {
    setNameDraft(nameBaseline);
    setNameTouched(false);
    setDescDraft(descBaseline);
    setDescTouched(false);
    setAutoDescHint(null);
    setPendingOverwriteConfirm(false);
    if (soulBaseline !== null) {
      setSoulDraft(soulBaseline);
    }
    setSoulTouched(false);
    setSaveFeedback(null);
  }, [descBaseline, nameBaseline, soulBaseline]);

  const saveAll = useCallback(async (): Promise<boolean> => {
    if (!isDirty || savingAll) return true;

    const trimmedName = nameDraft.trim();
    if (nameDirty && !trimmedName) {
      setSaveFeedback({ tone: "error", text: "显示名称不能为空。" });
      return false;
    }

    setSavingAll(true);
    setSaveFeedback(null);

    try {
      if (nameDirty) {
        setProfileCustomLabel(profile.name, trimmedName);
        setNameBaseline(trimmedName);
        setNameDraft(trimmedName);
        setNameTouched(false);
      }

      if (descDirty) {
        const nextDesc = descDraft.trim();
        await updateDescription.mutateAsync({
          name: profile.name,
          description: nextDesc,
        });
        setDescBaseline(nextDesc);
        setDescDraft(nextDesc);
        setDescTouched(false);
      }

      if (soulDirty) {
        const result = await writeSoulWithHistory({
          profile: profile.name,
          content: soulDraft,
          source: "manual",
        });
        if (result.status === "saved") {
          setSoulBaseline(soulDraft);
          setSoulTouched(false);
          qc.setQueryData<ProfileSoulResponse>(["soul", profile.name], {
            content: soulDraft,
            exists: true,
          });
          void qc.invalidateQueries({ queryKey: soulStoreQueryKey(profile.name) });
        }
      }

      setSaveFeedback({
        tone: "ok",
        text: "已保存更改。人格改动将对之后新开的对话生效。",
      });
      return true;
    } catch (error) {
      setSaveFeedback({
        tone: "error",
        text: `保存失败：${errText(error)}`,
      });
      return false;
    } finally {
      setSavingAll(false);
    }
  }, [
    descDirty,
    descDraft,
    isDirty,
    nameDirty,
    nameDraft,
    profile.name,
    qc,
    savingAll,
    soulDirty,
    soulDraft,
    updateDescription,
  ]);

  useImperativeHandle(
    ref,
    () => ({
      saveAll,
      discardAll,
    }),
    [discardAll, saveAll],
  );

  // ⌘S / Ctrl+S 快捷保存
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.key.toLowerCase() !== "s"
      ) {
        return;
      }
      if (!isDirty) return;
      event.preventDefault();
      void saveAll();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDirty, saveAll]);

  const runAutoDescribe = (overwrite: boolean) => {
    setAutoDescHint(null);
    setPendingOverwriteConfirm(false);
    describeAuto.mutate(
      { name: profile.name, overwrite },
      {
        onSuccess: (res) => {
          if (res.ok && res.description) {
            // Core `/describe-auto` persists `description_auto: true` to profile.yaml
            // immediately. Sync both baseline and draft with disk so discarding edits
            // never leaves hidden persisted changes behind.
            setDescBaseline(res.description);
            setDescDraft(res.description);
            setDescTouched(false);
            setAutoDescHint(
              "已由 AI 生成并写入档案配置（待复核）；如需改为手动版本，调整后点击「保存更改」。",
            );
          } else if (
            !overwrite &&
            /user-authored|overwrite/i.test(res.reason || "")
          ) {
            setPendingOverwriteConfirm(true);
            setAutoDescHint(
              "该档案已有手动保存的职责描述，默认不会覆盖；如确认替换，请点击右侧按钮覆盖重写。",
            );
          } else {
            setAutoDescHint(res.reason || "没能自动生成描述。");
          }
        },
        onError: (error) => {
          setAutoDescHint(errText(error));
        },
      },
    );
  };

  const handleAutoDescribe = () => runAutoDescribe(false);

  const distribution = profile.distribution_name
    ? profile.distribution_version
      ? `${profile.distribution_name}@${profile.distribution_version}`
      : profile.distribution_name
    : null;
  const shortcut = isMacLike() ? "⌘S" : "Ctrl+S";
  const soulOverLimit = soulDraft.length > SOUL_CHAR_LIMIT;

  return (
    <section
      className={s.detailPane}
      aria-label={`${display.label} 档案详情`}
      data-profile-detail={profile.name}
    >
      <div className={s.detailInner}>
        <div className={s.mobileBackBar}>
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={<CtrlArrowLeftIcon size={16} />}
            onClick={onBackToList}
          >
            返回档案列表
          </Button>
          <span className={s.identitySlug}>{profile.name}</span>
        </div>

        <ProfileIdentityHeader
          profile={profile}
          display={display}
          isActive={isActive}
          isSwitching={isSwitching}
          switchDisabled={switchDisabled}
          isAttached={isAttached}
          onRequestSwitchActive={onRequestSwitchActive}
          onManageSkills={onManageSkills}
          onRequestDelete={onRequestDelete}
          fetchSetupCommand={fetchSetupCommand}
        />

        {/* ── 统一脏态保存栏 ─────────────────────────────────── */}
        {isDirty ? (
          <div className={s.saveBar} role="status" aria-live="polite">
            <div className={s.saveBarText}>
              <span className={s.dirtyDot} aria-hidden="true" />
              <strong>有未保存的更改</strong>
              <span>已修改：{dirtySections.join("、")}</span>
            </div>
            <div className={s.saveBarActions}>
              <Button
                variant="outline"
                size="sm"
                onClick={discardAll}
                disabled={savingAll}
              >
                放弃更改
              </Button>
              <Button
                variant="solid"
                tone="accent"
                size="sm"
                onClick={() => void saveAll()}
                loading={savingAll}
              >
                保存更改
                <kbd className={s.kbd}>{shortcut}</kbd>
              </Button>
            </div>
          </div>
        ) : null}

        {saveFeedback ? (
          <div
            className={s.feedbackBanner}
            data-tone={saveFeedback.tone}
            role={saveFeedback.tone === "error" ? "alert" : "status"}
          >
            <span>{saveFeedback.text}</span>
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              aria-label="关闭提示"
              onClick={() => setSaveFeedback(null)}
            >
              <CtrlCloseIcon size={12} />
            </Button>
          </div>
        ) : null}

        {/* ── 分区 1 · 基本信息 ──────────────────────────────── */}
        <section className={s.section} aria-labelledby="profile-section-basic">
          <div className={s.sectionHeader}>
            <div className={s.sectionHeadingGroup}>
              <div className={s.sectionTitleRow}>
                <h3 id="profile-section-basic" className={s.sectionTitle}>
                  基本信息
                </h3>
                {nameDirty || descDirty ? (
                  <Badge tone="warning" variant="soft" size="sm">
                    未保存
                  </Badge>
                ) : null}
              </div>
              <p className={s.sectionSub}>
                设置展示名称与职责说明，帮助快速识别和协作分派任务。
              </p>
            </div>
          </div>

          <div className={s.fieldStack}>
            <Field
              label="显示名称"
              htmlFor="profile-display-name"
              hint={
                profile.is_default
                  ? "仅修改界面展示名称，底层目录标识保持 default。"
                  : isActive
                    ? `界面展示名称（底层目录标识：${profile.name}）。正在使用的档案不能修改目录标识，请先切换到其他档案。`
                    : `界面展示名称（底层目录标识：${profile.name}）。`
              }
            >
              <div className={s.nameInputRow}>
                <Input
                  id="profile-display-name"
                  className={s.nameInput}
                  value={nameDraft}
                  onChange={(event) => {
                    setNameDraft(event.target.value);
                    setNameTouched(true);
                    setSaveFeedback(null);
                  }}
                  placeholder="输入档案显示名称"
                  disabled={savingAll}
                />
                {!profile.is_default ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<ChatEditIcon size={12} />}
                    disabled={isActive || savingAll}
                    title={
                      isActive
                        ? "正在使用的档案不能修改目录标识，请先切换到其他档案"
                        : undefined
                    }
                    onClick={onOpenRenameSlug}
                  >
                    修改目录标识
                  </Button>
                ) : null}
              </div>
            </Field>

            <div>
              <div className={s.descHeaderRow}>
                <label htmlFor="profile-description" className={s.descLabel}>
                  职责描述
                  {profile.description && profile.description_auto ? (
                    <Badge
                      tone="warning"
                      variant="soft"
                      size="sm"
                      title="自动生成，建议人工复核"
                    >
                      待复核
                    </Badge>
                  ) : null}
                </label>
                <Button
                  variant="ghost"
                  size="xs"
                  leadingIcon={<AiSkillsIcon size={12} />}
                  loading={describeAuto.isPending}
                  disabled={savingAll || describeAuto.isPending}
                  onClick={handleAutoDescribe}
                >
                  AI 自动生成
                </Button>
              </div>
              <Textarea
                id="profile-description"
                rows={4}
                className={s.descTextarea}
                value={descDraft}
                onChange={(event) => {
                  setDescDraft(event.target.value);
                  setDescTouched(true);
                  setPendingOverwriteConfirm(false);
                  setSaveFeedback(null);
                }}
                placeholder="用两三句话说明这个档案的职责边界、专长与协作方式。"
                disabled={savingAll || describeAuto.isPending}
              />
              <p className={s.fieldHint}>
                看板分派任务和协作挑选档案时会参考这段简介；手动保存后不会被自动生成覆盖。
              </p>
              {autoDescHint ? (
                <div className={s.warnTextRow}>
                  <span className={s.warnText}>{autoDescHint}</span>
                  {pendingOverwriteConfirm ? (
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={savingAll || describeAuto.isPending}
                      onClick={() => runAutoDescribe(true)}
                    >
                      确认覆盖并重新生成
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* ── 分区 2 · 模型配置 ──────────────────────────────── */}
        <ProfileModelSection
          profile={profile}
          followDefaultModel={followDefaultModel}
        />

        {/* ── 分区 3 · 人格（SOUL.md）─────────────────────────── */}
        <section className={s.section} aria-labelledby="profile-section-soul">
          <div className={s.sectionHeader}>
            <div className={s.sectionHeadingGroup}>
              <div className={s.sectionTitleRow}>
                <h3 id="profile-section-soul" className={s.sectionTitle}>
                  人格
                </h3>
                <span className={s.sectionCodeTag}>SOUL.md</span>
                {soulDirty ? (
                  <Badge tone="warning" variant="soft" size="sm">
                    未保存
                  </Badge>
                ) : null}
              </div>
              <p className={s.sectionSub}>
                {soulQuery.data?.exists === false
                  ? "当前档案还没有 SOUL.md，保存人格时会自动创建。"
                  : "定义此档案的身份、判断方式与沟通风格，保存后对新开的对话生效。"}
              </p>
            </div>
            <Link
              to={`/soul?tab=custom&profile=${encodeURIComponent(profile.name)}`}
              className={s.sectionLink}
            >
              前往高级人格页（版本与预设）
              <CtrlArrowRightIcon size={12} aria-hidden="true" />
            </Link>
          </div>

          {soulQuery.isError ? (
            <div className={s.feedbackBanner} data-tone="error" role="alert">
              <span>无法读取人格（SOUL.md）：{errText(soulQuery.error)}</span>
              <Button
                variant="outline"
                size="xs"
                onClick={() => void soulQuery.refetch()}
              >
                重试
              </Button>
            </div>
          ) : soulQuery.isLoading && soulBaseline === null ? (
            <LoadingState variant="block" label="正在加载人格…" />
          ) : (
            <>
              <textarea
                id="profile-soul-editor"
                rows={14}
                className={s.soulTextarea}
                value={soulDraft}
                onChange={(event) => {
                  setSoulDraft(event.target.value);
                  setSoulTouched(true);
                  setSaveFeedback(null);
                }}
                placeholder={"# 人格\n描述这个档案的核心角色、做事原则、输出格式与沟通风格……"}
                spellCheck={false}
                aria-label="人格（SOUL.md）"
                disabled={savingAll}
              />
              <div className={s.soulFooter}>
                <span
                  className={s.soulCharCount}
                  data-over={soulOverLimit ? "true" : undefined}
                >
                  {soulDraft.length.toLocaleString()} /{" "}
                  {SOUL_CHAR_LIMIT.toLocaleString()} 字符
                  {soulOverLimit ? " · 超出部分在注入时会被截断" : ""}
                </span>
                <div className={s.soulFooterActions}>
                  {soulDirty ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      leadingIcon={<ChatUndoIcon size={12} />}
                      disabled={savingAll}
                      onClick={() => {
                        if (soulBaseline !== null) {
                          setSoulDraft(soulBaseline);
                        }
                        setSoulTouched(false);
                      }}
                    >
                      还原修改
                    </Button>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </section>

        {/* ── 分区 4 · 技能与环境摘要 ─────────────────────────── */}
        <section className={s.section} aria-labelledby="profile-section-env">
          <div className={s.sectionHeader}>
            <div className={s.sectionHeadingGroup}>
              <h3 id="profile-section-env" className={s.sectionTitle}>
                技能与环境摘要
              </h3>
              <p className={s.sectionSub}>
                独立隔离的技能集、环境变量文件与本机数据目录。
              </p>
            </div>
          </div>

          <div className={s.summaryGrid}>
            <div className={s.summaryCard}>
              <span className={s.summaryLabel}>已启用技能</span>
              <div className={s.summaryValueRow}>
                <span className={s.summaryValue}>
                  {profile.skill_count} 个技能
                </span>
                <Button variant="outline" size="xs" onClick={onManageSkills}>
                  管理技能
                </Button>
              </div>
            </div>

            <div className={s.summaryCard}>
              <span className={s.summaryLabel}>环境配置（.env）</span>
              <div className={s.summaryValueRow}>
                <span className={s.summaryValue}>
                  <StatusDot
                    tone={profile.has_env ? "success" : "neutral"}
                    size="xs"
                  />
                  {profile.has_env ? "已配置 .env" : "未配置 .env"}
                </span>
              </div>
              {profile.has_alias || distribution ? (
                <div className={s.summaryMetaList}>
                  {profile.has_alias ? <span>已配置 CLI 别名</span> : null}
                  {distribution ? <span>分发包：{distribution}</span> : null}
                </div>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    </section>
  );
});
