import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, LoadingState } from "@hermes/shared-ui";
import type { ProfileSummary } from "@hermes/protocol";
import {
  useActiveProfile,
  useActiveProfileName,
  useProfiles,
  useProfileSetupCommand,
  useSetActiveProfile,
} from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { botMetaOf, type RosterProfile } from "@/lib/bots/roster";
import { runtime } from "@/lib/runtime";
import { ProfilesPersonaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { isExplicitProfileRouting } from "@/lib/session-profile";
import { TopBar } from "@/components/top-bar/top-bar";
import {
  ActiveCurrentBanner,
  ProfileCreateDialog,
  ProfileDeleteDialog,
  ProfileDetailWorkbench,
  ProfileListPane,
  ProfileRenameDialog,
  ProfileSwitchConfirmDialog,
  ProfileUnsavedSwitchDialog,
  type ProfileDetailWorkbenchHandle,
} from "@/components/profiles";
import s from "./profiles.module.css";

type DialogState =
  | { kind: "create" }
  | { kind: "rename"; profile: ProfileSummary }
  | { kind: "delete"; profile: ProfileSummary }
  | { kind: "switch"; profile: ProfileSummary };

export function ProfilesRoute() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const focusedProfile = searchParams.get("profile");

  const profilesQuery = useProfiles();
  const activeQuery = useActiveProfile();
  const activeProfileName = useActiveProfileName();
  const setActive = useSetActiveProfile();
  const setupCmd = useProfileSetupCommand();
  const profileDisplay = useProfileDisplayResolver();

  const detailRef = useRef<ProfileDetailWorkbenchHandle | null>(null);

  const [selectedName, setSelectedName] = useState<string | null>(focusedProfile);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(
    focusedProfile ? "detail" : "list",
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [dirtySections, setDirtySections] = useState<string[]>([]);
  const [pendingSwitchTarget, setPendingSwitchTarget] = useState<string | null>(null);
  const [savingBeforeSwitch, setSavingBeforeSwitch] = useState(false);

  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [restartHint, setRestartHint] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const profiles = useMemo(() => profilesQuery.data ?? [], [profilesQuery.data]);
  // Under canonical/Webapp multiplexed gateways, soft-switches update
  // `activeProfileAtom` locally while `/api/profiles/active` remains the
  // process boot default. Derive both `active` and `current` from
  // `activeProfileName` so switching back to `default` works and
  // ActiveCurrentBanner does not drift (#19).
  const isCanonicalSoftSwitch =
    isExplicitProfileRouting() ||
    Boolean(runtime.isNativeGateway?.()) ||
    Boolean(runtime.isGatewayWebapp?.());
  const active = isCanonicalSoftSwitch
    ? activeProfileName
    : (activeQuery.data?.active ?? "default");
  const current = isCanonicalSoftSwitch
    ? activeProfileName
    : (activeQuery.data?.current ?? active);
  const isLoading = profilesQuery.isLoading || (!isCanonicalSoftSwitch && activeQuery.isLoading);
  const isError = profilesQuery.isError || (!isCanonicalSoftSwitch && activeQuery.isError);
  const errorObj = profilesQuery.error || (!isCanonicalSoftSwitch ? activeQuery.error : null);

  // 路由带 ?profile= 进来时聚焦目标档案。
  useEffect(() => {
    if (!focusedProfile) return;
    if (profiles.some((item) => item.name === focusedProfile)) {
      setSelectedName(focusedProfile);
      setMobilePane("detail");
    }
  }, [focusedProfile, profiles]);

  // 保证始终有一个有效选中档案（默认选中当前激活档案，其次列表首个）。
  const effectiveSelectedName = useMemo(() => {
    if (profiles.length === 0) return null;
    if (selectedName && profiles.some((item) => item.name === selectedName)) {
      return selectedName;
    }
    if (profiles.some((item) => item.name === active)) return active;
    return profiles[0]?.name ?? null;
  }, [active, profiles, selectedName]);

  const selectedProfile = useMemo(
    () => profiles.find((item) => item.name === effectiveSelectedName) ?? null,
    [effectiveSelectedName, profiles],
  );

  // 检查所选档案是否带有 ui_meta['hermes-bots'].followDefaultModel === true
  const selectedFollowDefaultModel = useMemo(() => {
    if (!selectedProfile) return false;
    const matched = profileDisplay.bots.find(
      (bot) => (bot.name ?? bot.profile) === selectedProfile.name,
    ) as RosterProfile | undefined;
    if (!matched || !("uiMeta" in matched)) return false;
    return botMetaOf(matched)?.followDefaultModel === true;
  }, [profileDisplay.bots, selectedProfile]);

  const commitSelectProfile = useCallback(
    (name: string) => {
      setSelectedName(name);
      setDirtySections([]);
      setPendingSwitchTarget(null);
      setMobilePane("detail");
      if (searchParams.get("profile") && searchParams.get("profile") !== name) {
        const next = new URLSearchParams(searchParams);
        next.set("profile", name);
        setSearchParams(next, { replace: true });
      }
    },
    [searchParams, setSearchParams],
  );

  const handleSelectProfile = useCallback(
    (targetName: string) => {
      if (targetName === effectiveSelectedName) {
        setMobilePane("detail");
        return;
      }
      if (dirtySections.length > 0) {
        setPendingSwitchTarget(targetName);
        return;
      }
      commitSelectProfile(targetName);
    },
    [commitSelectProfile, dirtySections.length, effectiveSelectedName],
  );

  const handleSaveAndSwitch = async () => {
    if (!pendingSwitchTarget) return;
    setSavingBeforeSwitch(true);
    try {
      const ok = await detailRef.current?.saveAll();
      if (ok) {
        commitSelectProfile(pendingSwitchTarget);
      } else {
        setPendingSwitchTarget(null);
      }
    } finally {
      setSavingBeforeSwitch(false);
    }
  };

  const handleDiscardAndSwitch = () => {
    if (!pendingSwitchTarget) return;
    detailRef.current?.discardAll();
    commitSelectProfile(pendingSwitchTarget);
  };

  const switchBlockedByAttached = runtime.isAttached() && !isCanonicalSoftSwitch;

  const handleSetActive = (name: string) => {
    if (name === active) return;
    if (switchBlockedByAttached) {
      setSwitchError("当前正在使用外部 Hermes，桌面端无法替它切换档案。");
      setDialog(null);
      return;
    }
    setSwitchError(null);
    setActive.mutate(name, {
      onSuccess: (result) => {
        setDialog(null);
        if (result.mode === "web-sticky") setRestartHint(name);
      },
      onError: (error) => {
        setDialog(null);
        setSwitchError(formatOperationError(error, "切换档案"));
      },
    });
  };

  const sub = isError
    ? "读取失败"
    : profilesQuery.data
      ? `${profiles.length} 个档案 · 当前 ${profileDisplay.resolve(active).label}`
      : isLoading
        ? "加载中…"
        : "—";

  const hasNotices =
    Boolean(switchError) ||
    Boolean(restartHint) ||
    (!isError && !isLoading && active !== current);

  return (
    <main className={s.page}>
      <TopBar title="档案管理" sub={sub} />
      <ProfilesPersonaHubTabs active="profiles" />

      {hasNotices ? (
        <div className={s.noticeStrip}>
          {switchError ? (
            <div className={s.inlineNotice} data-tone="error" role="alert">
              <strong className={s.noticeText}>{switchError}</strong>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setSwitchError(null)}
              >
                知道了
              </Button>
            </div>
          ) : null}

          {!isError && !isLoading ? (
            <ActiveCurrentBanner active={active} current={current} />
          ) : null}

          {restartHint ? (
            <div className={s.inlineNotice} data-tone="success" role="status">
              <span className={s.noticeText}>
                <strong>
                  已将档案 <code>{profileDisplay.format(restartHint)}</code>{" "}
                  设为默认。
                </strong>{" "}
                下次启动时会使用它，重启 Hermes 后刷新即可载入新档案数据。
              </span>
              <Button
                variant="outline"
                size="xs"
                onClick={() => setRestartHint(null)}
              >
                知道了
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {isError ? (
        <div className={s.stateBox}>
          <div className={s.errorCard} role="alert">
            <strong>档案列表读取失败。</strong>
            <p>
              {errorObj instanceof Error ? errorObj.message : "未知错误"}
              。可能是内核没有启动，或者连接的 Hermes 不是中文社区版，不支持档案功能。
            </p>
          </div>
        </div>
      ) : isLoading ? (
        <div className={s.stateBox}>
          <LoadingState variant="page" label="正在加载档案…" />
        </div>
      ) : profiles.length === 0 ? (
        <div className={s.stateBox}>
          <div className={s.emptyCard}>
            一个档案都没有，可能是 Hermes 刚装好、还没初始化。请运行{" "}
            <code>hermes setup</code> 完成初始化。
          </div>
        </div>
      ) : (
        <div className={s.workbench} data-mobile-pane={mobilePane}>
          <div className={s.masterSlot}>
            <ProfileListPane
              profiles={profiles}
              activeProfileName={active}
              selectedProfileName={effectiveSelectedName}
              dirtyProfileName={dirtySections.length > 0 ? effectiveSelectedName : null}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              resolveDisplay={profileDisplay.resolve}
              onSelectProfile={handleSelectProfile}
              onCreateProfile={() => setDialog({ kind: "create" })}
              onOpenWizard={() => navigate("/profiles/new")}
            />
          </div>

          <div className={s.detailSlot}>
            {selectedProfile ? (
              <ProfileDetailWorkbench
                key={selectedProfile.name}
                ref={detailRef}
                profile={selectedProfile}
                display={profileDisplay.resolve(selectedProfile.name)}
                isActive={selectedProfile.name === active}
                isSwitching={
                  setActive.isPending && setActive.variables === selectedProfile.name
                }
                switchDisabled={setActive.isPending}
                isAttached={switchBlockedByAttached}
                followDefaultModel={selectedFollowDefaultModel}
                onRequestSwitchActive={() =>
                  setDialog({ kind: "switch", profile: selectedProfile })
                }
                onManageSkills={() =>
                  navigate(
                    `/skills?profile=${encodeURIComponent(selectedProfile.name)}`,
                  )
                }
                onOpenRenameSlug={() =>
                  setDialog({ kind: "rename", profile: selectedProfile })
                }
                onRequestDelete={() =>
                  setDialog({ kind: "delete", profile: selectedProfile })
                }
                onBackToList={() => setMobilePane("list")}
                fetchSetupCommand={(name) => setupCmd.mutateAsync(name)}
                onDirtyChange={setDirtySections}
              />
            ) : null}
          </div>
        </div>
      )}

      {dialog?.kind === "create" ? (
        <ProfileCreateDialog
          profiles={profiles}
          onClose={() => setDialog(null)}
          onCreated={(slug) => commitSelectProfile(slug)}
        />
      ) : null}

      {dialog?.kind === "rename" ? (
        <ProfileRenameDialog
          profile={dialog.profile}
          existingNames={profiles.map((item) => item.name)}
          onClose={() => setDialog(null)}
          onRenamed={(newSlug) => commitSelectProfile(newSlug)}
        />
      ) : null}

      {dialog?.kind === "delete" ? (
        <ProfileDeleteDialog
          profile={dialog.profile}
          onClose={() => setDialog(null)}
          onDeleted={() => {
            setDirtySections([]);
            setSelectedName(null);
          }}
        />
      ) : null}

      {dialog?.kind === "switch" ? (
        <ProfileSwitchConfirmDialog
          open
          profileLabel={profileDisplay.format(dialog.profile.name)}
          platform={runtime.platform}
          busy={setActive.isPending}
          onConfirm={() => handleSetActive(dialog.profile.name)}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {pendingSwitchTarget && selectedProfile ? (
        <ProfileUnsavedSwitchDialog
          open
          currentLabel={profileDisplay.resolve(selectedProfile.name).label}
          targetLabel={profileDisplay.resolve(pendingSwitchTarget).label}
          dirtySections={dirtySections}
          saving={savingBeforeSwitch}
          onStay={() => setPendingSwitchTarget(null)}
          onDiscardAndSwitch={handleDiscardAndSwitch}
          onSaveAndSwitch={() => void handleSaveAndSwitch()}
        />
      ) : null}
    </main>
  );
}
