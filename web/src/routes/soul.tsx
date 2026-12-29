import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CtrlCloseIcon, ImRefreshIcon } from "@hermes/icons";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import { ProfilesPersonaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SoulConfirmDialog, type ConfirmRequest } from "@/components/persona/soul-dialogs";
import { ActivePersonaBar } from "@/components/soul/active-persona-bar";
import { PersonaCatalogPanel } from "@/components/soul/persona-catalog-panel";
import { SoulEditorPanel } from "@/components/soul/soul-editor-panel";
import type { SoulEditorSideTab } from "@/components/soul/soul-editor-side";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSoulEditor } from "@/hooks/use-soul-editor";
import { personaMarketItems } from "@/lib/persona-market";
import { isValidProfileSlug } from "@/lib/profile-display";
import {
  resolveActivePersona,
  resolveSoulStatusBadge,
  sanitizeSoulCopy,
} from "@/lib/soul-persona-identity";
import type { SoulPresetMeta } from "@/lib/soul-store";
import { SectionShell } from "./section-shell";
import s from "./soul.module.css";

export function SoulRoute() {
  const activeProfile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedProfile = searchParams.get("profile")?.trim() || "";
  const profile =
    requestedProfile && isValidProfileSlug(requestedProfile)
      ? requestedProfile
      : activeProfile;
  const editingOtherProfile = profile !== activeProfile;
  const profileLabel = profileDisplay.resolve(profile).label;
  const activeProfileLabel = profileDisplay.resolve(activeProfile).label;

  const editor = useSoulEditor(profile);
  const { soulQuery } = editor;
  const tabParam = searchParams.get("tab");
  const [view, setView] = useState<"catalog" | "custom">(
    tabParam === "custom" ? "custom" : "catalog",
  );
  const [editorSideTab, setEditorSideTab] = useState<SoulEditorSideTab>("presets");
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  useEffect(() => {
    if (tabParam === "custom") setView("custom");
    else if (tabParam === "market") setView("catalog");
  }, [tabParam]);

  useEffect(() => {
    setConfirm(null);
  }, [profile]);

  const error = soulQuery.error;
  const rawError = error instanceof Error ? error.message : error ? String(error) : null;
  const errorMessage = rawError ? sanitizeSoulCopy(rawError) : null;

  const presets = editor.index?.presets ?? [];
  const versions = editor.index?.versions ?? [];
  const currentHash = editor.baseline?.hash ?? null;
  const hasUnsavedWork = Boolean(editor.dirty || editor.pendingDraft);

  const activePersona = useMemo(
    () =>
      resolveActivePersona({
        content: editor.baseline?.content ?? "",
        currentHash,
        presets,
        versions,
        marketItems: personaMarketItems,
      }),
    [currentHash, editor.baseline?.content, presets, versions],
  );

  const presetPersonaIds = useMemo(() => {
    const ids = new Set<string>();
    for (const preset of presets) {
      if (preset.origin?.kind === "market" && preset.origin.personaId) {
        ids.add(preset.origin.personaId);
      }
    }
    return ids;
  }, [presets]);

  const statusBadge = resolveSoulStatusBadge(editor, Boolean(errorMessage));
  const subtitle =
    view === "custom"
      ? `${profileLabel} · 编辑人格`
      : activePersona.source === "empty"
        ? `${profileLabel} · 未设置人格`
        : `${profileLabel} · 当前：${activePersona.title}`;

  const noticeTone =
    editor.notice?.tone === "ok"
      ? "success"
      : editor.notice?.tone === "warn"
        ? "warning"
        : editor.notice?.tone === "error"
          ? "danger"
          : "info";

  const openEditor = (sideTab: SoulEditorSideTab = "presets") => {
    setEditorSideTab(sideTab);
    setView("custom");
  };

  const returnToCatalog = () => {
    setView("catalog");
    if (searchParams.has("tab")) {
      const next = new URLSearchParams(searchParams);
      next.delete("tab");
      setSearchParams(next, { replace: true });
    }
  };

  const switchPresetFromBar = (preset: SoulPresetMeta) => {
    const hadPendingDraft = Boolean(editor.pendingDraft);
    const execute = async () => {
      const content = await editor.store.readPreset(preset.id);
      if (content === null) {
        editor.setNotice({ tone: "error", text: "找不到该预设内容，可能已被删除。" });
        return;
      }
      const saved = await editor.applyContent(
        content,
        "preset",
        preset.name,
        `已切换到预设「${preset.name}」。`,
      );
      if (saved && hadPendingDraft) {
        editor.discardDraft();
      }
    };
    if (!hasUnsavedWork) {
      void execute().catch(() => undefined);
      return;
    }
    setConfirm({
      title: `切换到「${preset.name}」？`,
      description: hadPendingDraft
        ? "当前有一份未处理草稿或未保存改动，继续切换会丢弃它们。"
        : "编辑器里还有未保存改动，继续切换会丢弃这些改动。",
      confirmLabel: "丢弃并切换",
      onConfirm: execute,
    });
  };

  const refreshButton = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      loading={soulQuery.isFetching}
      leadingIcon={<ImRefreshIcon size={16} />}
      onClick={() => void soulQuery.refetch()}
    >
      刷新
    </Button>
  );

  return (
    <SectionShell
      title="档案与人格"
      sub={subtitle}
      tabs={<ProfilesPersonaHubTabs active="soul" end={refreshButton} />}
    >
      {soulQuery.isLoading || (!editor.ready && !errorMessage) ? (
        <LoadingState variant="page" label="正在加载人格…" />
      ) : (
        <div className={s.soulPage}>
          {editingOtherProfile && (
            <Alert
              tone="info"
              size="sm"
              layout="inline"
              actions={
                <div className={s.scopeActions}>
                  <Link
                    to={`/profiles?profile=${encodeURIComponent(profile)}`}
                    className={s.inlineLink}
                  >
                    返回档案详情
                  </Link>
                  <Link
                    to={view === "custom" ? "/soul?tab=custom" : "/soul"}
                    className={s.inlineLink}
                  >
                    回到{activeProfileLabel}
                  </Link>
                </div>
              }
            >
              正在编辑「<strong>{profileLabel}</strong>」的人格
            </Alert>
          )}

          {errorMessage && (
            <Alert tone="danger" size="sm">
              {errorMessage}
            </Alert>
          )}

          {view === "catalog" ? (
            <>
              <ActivePersonaBar
                identity={activePersona}
                statusBadge={statusBadge}
                presets={presets}
                versionCount={versions.length}
                currentHash={currentHash}
                busy={editor.busy !== null}
                hasUnsavedWork={hasUnsavedWork}
                onEdit={() => openEditor("presets")}
                onOpenHistory={() => openEditor("history")}
                onSwitchPreset={switchPresetFromBar}
              />

              {editor.conflict && (
                <Alert
                  tone="warning"
                  size="sm"
                  layout="inline"
                  actions={
                    <Button type="button" variant="outline" size="xs" onClick={() => openEditor("presets")}>
                      继续编辑
                    </Button>
                  }
                >
                  当前人格在外部被修改，已暂停保存以避免覆盖。
                </Alert>
              )}

              {!editor.conflict && editor.pendingDraft && (
                <Alert
                  tone="info"
                  size="sm"
                  layout="inline"
                  actions={
                    <Button type="button" variant="outline" size="xs" onClick={() => openEditor("presets")}>
                      继续编辑
                    </Button>
                  }
                >
                  有一份未保存草稿，可进入编辑页恢复或丢弃。
                </Alert>
              )}

              {editor.notice && (
                <Alert
                  tone={noticeTone}
                  size="sm"
                  layout="inline"
                  actions={
                    <button
                      type="button"
                      className={s.noticeClose}
                      aria-label="关闭提示"
                      onClick={() => editor.setNotice(null)}
                    >
                      <CtrlCloseIcon size={16} />
                    </button>
                  }
                >
                  {sanitizeSoulCopy(editor.notice.text)}
                </Alert>
              )}

              <PersonaCatalogPanel
                key={profile}
                profileLabel={profileLabel}
                currentHash={currentHash}
                currentSoul={editor.text}
                dirty={hasUnsavedWork}
                applying={editor.busy === "apply"}
                activePersonaId={activePersona.marketPersonaId}
                presetPersonaIds={presetPersonaIds}
                onApply={async (prompt, persona) => {
                  const hadPendingDraft = Boolean(editor.pendingDraft);
                  const saved = await editor.applyContent(
                    prompt,
                    "market",
                    persona.name,
                    `已设为「${profileLabel}」的当前人格。`,
                  );
                  if (saved && hadPendingDraft) {
                    editor.discardDraft();
                  }
                  return saved;
                }}
                onApplyAndEdit={async (prompt, persona) => {
                  const hadPendingDraft = Boolean(editor.pendingDraft);
                  const saved = await editor.applyContent(
                    prompt,
                    "market",
                    persona.name,
                    `已设为「${profileLabel}」的当前人格。`,
                  );
                  if (saved) {
                    if (hadPendingDraft) editor.discardDraft();
                    openEditor("presets");
                  }
                  return saved;
                }}
                onSaveAsPreset={async (prompt, persona) => {
                  await editor.createPreset(persona.name, prompt, {
                    kind: "market",
                    personaId: persona.id,
                    personaName: persona.name,
                  });
                }}
              />
            </>
          ) : editor.ready ? (
            <SoulEditorPanel
              key={profile}
              editor={editor}
              personaTitle={activePersona.title}
              initialSideTab={editorSideTab}
              onBack={returnToCatalog}
            />
          ) : null}

          <SoulConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
        </div>
      )}
    </SectionShell>
  );
}
