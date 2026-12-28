import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AiSoulIcon,
  ImRefreshIcon,
  NavMarketplaceIcon,
  NavUserIcon,
} from "@hermes/icons";
import { Button, LoadingState } from "@hermes/shared-ui";
import { PersonaMarketPanel } from "@/components/persona/persona-market-panel";
import { SoulWorkbench } from "@/components/persona/soul-workbench";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useSoulEditor, type SoulEditor } from "@/hooks/use-soul-editor";
import { isValidProfileSlug } from "@/lib/profile-display";
import { ProfilesPersonaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import settings from "./settings.module.css";
import s from "./soul.module.css";

export const HERMES_PERSONA_TAB_LABEL = "Hermes 人格";

export function soulHeroBadge(editor: Pick<SoulEditor, "pendingDraft" | "conflict" | "dirty" | "notice">, failed: boolean): string {
  if (failed) return "读取失败";
  if (editor.conflict) return "外部有修改";
  if (editor.pendingDraft) return "有草稿";
  if (editor.dirty) return "未保存";
  return "已同步";
}

export function SoulRoute() {
  const activeProfile = useActiveProfileName();
  const [searchParams] = useSearchParams();
  const requestedProfile = searchParams.get("profile")?.trim() || "";
  const profile =
    requestedProfile && isValidProfileSlug(requestedProfile)
      ? requestedProfile
      : activeProfile;
  const editingOtherProfile = profile !== activeProfile;
  const editor = useSoulEditor(profile);
  const { soulQuery } = editor;
  const tabParam = searchParams.get("tab");
  const [page, setPage] = useState<"market" | "custom">(
    tabParam === "custom" ? "custom" : "market",
  );

  useEffect(() => {
    if (tabParam === "custom") setPage("custom");
    else if (tabParam === "market") setPage("market");
  }, [tabParam]);

  const error = soulQuery.error;
  const errorMessage = error instanceof Error ? error.message : error ? String(error) : null;

  const clean = !errorMessage && !editor.dirty && !editor.conflict && !editor.pendingDraft;

  return (
    <SectionShell
      title="档案与人格"
      sub="从人格市场挑选，或自己编辑 SOUL.md"
      tabs={<ProfilesPersonaHubTabs active="soul" />}
    >
      <SettingsHero
        ok={!errorMessage}
        icon={<AiSoulIcon size={24} />}
        eyebrow="Hermes Agent 人格中心"
        title="选一个专家人格，或者自己写一个"
        description={
          editingOtherProfile ? (
            <>
              正在编辑档案 <strong>{profile}</strong> 的 SOUL.md（当前活跃档案为{" "}
              <strong>{activeProfile}</strong>）。每次改动都会留下历史版本，调好的人格可以存成预设随时切换。{" "}
              <Link
                to={`/profiles?profile=${encodeURIComponent(profile)}`}
                className={s.inlineLink}
              >
                返回档案详情
              </Link>
              {" · "}
              <Link to={`/soul?tab=${page}`} className={s.inlineLink}>
                回到当前档案
              </Link>
            </>
          ) : (
            <>
              人格写在当前档案 <strong>{profile}</strong> 的 SOUL.md 里，是智能体的第一身份。每次改动都会留下历史版本，调好的人格可以存成预设随时切换。切换档案请前往{" "}
              <Link to="/profiles" className={s.inlineLink}>档案</Link> 页。
            </>
          )
        }
        badge={(
          <span className={settings.statusBadge} data-on={clean}>
            {soulHeroBadge(editor, Boolean(errorMessage))}
          </span>
        )}
      />
      {soulQuery.isLoading || (!editor.ready && !errorMessage) ? (
        <LoadingState variant="page" label="正在加载人格…" />
      ) : (
        <div className={s.soulPage}>
          {errorMessage && <div className={s.errorState}>{errorMessage}</div>}

          <div className={s.tabsBar}>
            <div className={s.pageTabs} role="tablist" aria-label="人格市场或自定义人格">
              <button
                type="button"
                role="tab"
                aria-selected={page === "market"}
                data-active={page === "market" ? "true" : undefined}
                onClick={() => setPage("market")}
              >
                <NavMarketplaceIcon size={16} /> 人格市场
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={page === "custom"}
                data-active={page === "custom" ? "true" : undefined}
                onClick={() => setPage("custom")}
              >
                <NavUserIcon size={16} /> {HERMES_PERSONA_TAB_LABEL}
                {(editor.dirty || editor.pendingDraft) && <span className={s.tabDot} aria-label="有未保存的改动" />}
              </button>
            </div>
            <Button
              type="button"
              variant="outline"
              size="md"
              loading={soulQuery.isFetching}
              leadingIcon={<ImRefreshIcon size={16} />}
              onClick={() => void soulQuery.refetch()}
            >
              刷新
            </Button>
          </div>

          {page === "market" ? (
            <PersonaMarketPanel
              profile={profile}
              currentSoul={editor.text}
              dirty={editor.dirty}
              applying={editor.busy === "apply"}
              onApply={async (prompt, persona) => {
                await editor.applyContent(
                  prompt,
                  "market",
                  persona.name,
                  `已应用「${persona.name}」，新开的对话会使用它。原来的内容在历史版本里。`,
                );
              }}
              onSaveAsPreset={async (prompt, persona) => {
                await editor.createPreset(persona.name, prompt, {
                  kind: "market",
                  personaId: persona.id,
                  personaName: persona.name,
                });
              }}
            />
          ) : editor.ready ? (
            <SoulWorkbench editor={editor} />
          ) : null}
        </div>
      )}
    </SectionShell>
  );
}
