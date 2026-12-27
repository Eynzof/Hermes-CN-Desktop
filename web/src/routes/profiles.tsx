import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, LoadingState } from "@hermes/shared-ui";
import { AiMigrationIcon, CtrlPlusIcon } from "@hermes/icons";
import type { ProfileSummary } from "@hermes/protocol";
import {
  useActiveProfile,
  useProfiles,
  useProfileSetupCommand,
  useSetActiveProfile,
} from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { runtime } from "@/lib/runtime";
import {
  ActiveCurrentBanner,
  ProfileCard,
  ProfileCreateDialog,
  ProfileDeleteDialog,
  ProfileDescriptionDialog,
  ProfileModelDialog,
  ProfileRenameDialog,
  ProfileSoulDialog,
} from "@/components/profiles";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { SectionShell } from "./section-shell";
import s from "./profiles.module.css";

type EditorKind = "create" | "rename" | "model" | "description" | "soul" | "delete";
type Editor = { kind: EditorKind; profile?: ProfileSummary };

export function ProfilesRoute() {
  const navigate = useNavigate();
  // 资料卡「档案设置」带着 ?profile= 进来：滚到那个档案并高亮。
  const [searchParams] = useSearchParams();
  const focusedProfile = searchParams.get("profile");
  const profilesQuery = useProfiles();
  const activeQuery = useActiveProfile();
  const setActive = useSetActiveProfile();
  const setupCmd = useProfileSetupCommand();
  const profileDisplay = useProfileDisplayResolver();

  const [editor, setEditor] = useState<Editor | null>(null);
  const [restartHint, setRestartHint] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const profiles = profilesQuery.data ?? [];
  const active = activeQuery.data?.active ?? "default";
  const current = activeQuery.data?.current ?? active;
  const isLoading = profilesQuery.isLoading || activeQuery.isLoading;
  const isError = profilesQuery.isError || activeQuery.isError;
  const errorObj = profilesQuery.error || activeQuery.error;

  const sub = isError
    ? "读取失败"
    : profilesQuery.data
      ? `${profiles.length} 个档案 · 当前 ${profileDisplay.resolve(active).label}`
      : isLoading
        ? "加载中…"
        : "—";

  const handleSetActive = (name: string) => {
    if (name === active) return;
    if (runtime.isAttached()) {
      setSwitchError("当前正在使用外部 Hermes，桌面端无法替它切换档案。");
      return;
    }
    setSwitchError(null);
    setActive.mutate(name, {
      onSuccess: (result) => {
        if (result.mode === "web-sticky") setRestartHint(name);
      },
      onError: (error) => {
        setSwitchError(error.message || "切换档案失败，请重试。");
      },
    });
  };

  const closeEditor = () => setEditor(null);
  const open = (kind: EditorKind, profile?: ProfileSummary) => () =>
    setEditor({ kind, profile });

  return (
    <SectionShell title="档案" sub={sub}>
      <ContentActionStrip
        lead="每个档案都是一套独立的环境，有各自的配置、密钥、人格（SOUL.md）、对话、技能和记忆。Hermes 启动时会加载当前档案的数据。"
        actions={
          !isError && !isLoading ? (
            <>
              <Button
                variant="outline"
                size="md"
                leadingIcon={<AiMigrationIcon size={16} />}
                onClick={() => navigate("/profiles/new")}
              >
                创建向导
              </Button>
              <Button
                variant="solid"
                tone="accent"
                size="md"
                leadingIcon={<CtrlPlusIcon size={16} />}
                onClick={open("create")}
              >
                新建档案
              </Button>
            </>
          ) : undefined
        }
      />

      {runtime.isAttached() ? (
        <div className={s.warning}>
          <strong>外部 Hermes 的档案由它自己管理。</strong>
          <span>你可以查看和编辑它的档案，但桌面端不会替它切换档案或重启。</span>
        </div>
      ) : runtime.platform !== "web" ? (
        <div className={s.warning}>
          <strong>切换档案会重启内核。</strong>
          <span>
            切换时内核会自动重启，大约需要 20–30 秒，期间连接会短暂断开，
            完成后自动载入新档案的数据。
          </span>
        </div>
      ) : (
        <div className={s.warning}>
          <strong>切换后需要重启 Hermes。</strong>
          <span>
            切换档案后，要重启正在运行的 Hermes 才会生效：在终端按 <code>Ctrl+C</code> 停止，再运行 <code>hermes dashboard --no-open</code>。
          </span>
        </div>
      )}

      {switchError && <div className={s.restartHint}><strong>{switchError}</strong></div>}

      {!isError && !isLoading && <ActiveCurrentBanner active={active} current={current} />}

      {restartHint && (
        <div className={s.restartHint}>
          <strong>
            已将档案 <code>{profileDisplay.format(restartHint)}</code> 设为默认。
          </strong>
          <span>下次启动时会使用它。重启 Hermes 后刷新本页，就能看到新档案的数据。</span>
          <button
            type="button"
            onClick={() => setRestartHint(null)}
            className={s.restartDismiss}
          >
            知道了
          </button>
        </div>
      )}

      {isError ? (
        <div className={s.errorState}>
          <strong>档案列表读取失败。</strong>
          <p>
            {errorObj instanceof Error ? errorObj.message : "未知错误"}。可能是内核没有启动，或者连接的 Hermes 不是中文社区版，不支持档案功能。
          </p>
        </div>
      ) : isLoading ? (
        <LoadingState variant="page" label="正在加载档案…" />
      ) : profiles.length === 0 ? (
        <div className={s.emptyState}>
          一个档案都没有，可能是 Hermes 刚装好、还没初始化。请运行{" "}
          <code>hermes setup</code> 完成初始化。
        </div>
      ) : (
        <div className={s.grid}>
          {profiles.map((p) => (
            <ProfileCard
              key={p.name}
              profile={p}
              display={profileDisplay.resolve(p.name)}
              isActive={p.name === active}
              isSwitching={setActive.isPending && setActive.variables === p.name}
              switchDisabled={setActive.isPending}
              onSetActive={() => handleSetActive(p.name)}
              onEditModel={open("model", p)}
              onEditDescription={open("description", p)}
              onEditSoul={open("soul", p)}
              onManageSkills={() =>
                navigate(`/skills?profile=${encodeURIComponent(p.name)}`)
              }
              onRename={open("rename", p)}
              onDelete={open("delete", p)}
              fetchSetupCommand={(name) => setupCmd.mutateAsync(name)}
              focused={p.name === focusedProfile}
            />
          ))}
        </div>
      )}

      {editor?.kind === "create" && (
        <ProfileCreateDialog profiles={profiles} onClose={closeEditor} />
      )}
      {editor?.kind === "rename" && editor.profile && (
        <ProfileRenameDialog
          profile={editor.profile}
          existingNames={profiles.map((p) => p.name)}
          onClose={closeEditor}
        />
      )}
      {editor?.kind === "model" && editor.profile && (
        <ProfileModelDialog profile={editor.profile} onClose={closeEditor} />
      )}
      {editor?.kind === "description" && editor.profile && (
        <ProfileDescriptionDialog profile={editor.profile} onClose={closeEditor} />
      )}
      {editor?.kind === "soul" && editor.profile && (
        <ProfileSoulDialog profile={editor.profile} onClose={closeEditor} />
      )}
      {editor?.kind === "delete" && editor.profile && (
        <ProfileDeleteDialog profile={editor.profile} onClose={closeEditor} />
      )}
    </SectionShell>
  );
}
