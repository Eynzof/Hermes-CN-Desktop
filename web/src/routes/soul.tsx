import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ImRefreshIcon } from "@hermes/icons";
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
  const [searchParams] = useSearchParams();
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

  const error = soulQuery.error;
  const rawError = error instanceof Error ? error.message : error ? String(error) : null;
  const errorMessage = rawError ? sanitizeSoulCopy(rawError) : null;

  const presets = editor.index?.presets ?? [];
  const versions = editor.index?.versions ?? [];
  const currentHash = editor.baseline?.hash ?? null;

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

  const switchPresetFromBar = (preset: SoulPresetMeta) => {
    const execute = async () => {
      const content = await editor.store.readPreset(preset.id);
      if (content === null) {
        editor.setNotice({ tone: "error", text: "找不到该预设内容，可能已被删除。" });
        return;
      }
      await editor.applyContent(content, "preset", preset.name, `已切换到预设「${preset.name}」。`);
    };
    if (!editor.dirty) {
      void execute().catch(() => undefined);
      return;
    }
    setConfirm({
      title: `切换到「${preset.name}」？`,
      description: "编辑器里还有未保存改动，继续切换会丢弃这些改动。",
      confirmLabel: "丢弃改动并切换",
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
                hasUnsavedWork={Boolean(editor.dirty || editor.pendingDraft)}
                onEdit={() => {
                  setEditorSideTab("presets");
                  setView("custom");
                }}
                onOpenHistory={() => {
                  setEditorSideTab("history");
                  setView("custom");
                }}
                onSwitchPreset={switchPresetFromBar}
              />

              <PersonaCatalogPanel
                profileLabel={profileLabel}
                currentSoul={editor.text}
                dirty={editor.dirty}
                applying={editor.busy === "apply"}
                activePersonaId={activePersona.marketPersonaId}
                presetPersonaIds={presetPersonaIds}
                onApply={async (prompt, persona) => {
                  await editor.applyContent(
                    prompt,
                    "market",
                    persona.name,
                    `已设为「${profileLabel}」的当前人格。`,
                  );
                }}
                onApplyAndEdit={async (prompt, persona) => {
                  const saved = await editor.applyContent(
                    prompt,
                    "market",
                    persona.name,
                    `已设为「${profileLabel}」的当前人格。`,
                  );
                  if (saved) {
                    setEditorSideTab("presets");
                    setView("custom");
                  }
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
              editor={editor}
              personaTitle={activePersona.title}
              initialSideTab={editorSideTab}
              onBack={() => setView("catalog")}
            />
          ) : null}

          <SoulConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
        </div>
      )}
    </SectionShell>
  );
}
