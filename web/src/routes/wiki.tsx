import { useMemo } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { NavDocsIcon, NavExternalIcon } from "@hermes/icons";
import { WikiWorkspacePanel } from "@hermes/wiki-ui";
import "@hermes/wiki-ui/styles.css";
import { Alert, Button } from "@hermes/shared-ui";
import { WANDER_MEMORY_WEBSITE_URL } from "@/components/memory/wander-memory-intro-card";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useWikiMemoryAvailability } from "@/hooks/use-wiki-memory";
import { openExternalUrl } from "@/lib/external-links";
import { formatShortcut } from "@/lib/shortcut-keys";
import { createWikiHttpAdapter } from "@/lib/wiki-http-adapter";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";
import { composerPrefillAtom } from "@/stores/panel";
import { wikiRecallEventsAtom } from "@/stores/wiki-recall";
import { SectionShell } from "./section-shell";
import { SettingsHero } from "./settings-hero";
import s from "./wiki.module.css";

export interface WikiRouteProps {
  /** Rendered via `/knowledge` full-bleed standalone entry without the 02 Config Level-2 sidebar. */
  standalone?: boolean;
}

export function WikiRoute({ standalone = false }: WikiRouteProps = {}) {
  const activeProfile = useActiveProfileName();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const profileParam = searchParams.get("profile")?.trim() || "";
  const profile = profileParam || activeProfile;
  const focusPageUid = searchParams.get("focus")?.trim() || null;
  const wikiMemory = useWikiMemoryAvailability({ checkInstalled: false });
  const setComposerPrefill = useSetAtom(composerPrefillAtom);
  const allRecallEvents = useAtomValue(wikiRecallEventsAtom);

  const profileRecallEvents = useMemo(
    () => allRecallEvents.filter((ev) => ev.profile === profile),
    [allRecallEvents, profile],
  );

  const privacyShortcutLabel = useMemo(
    () => formatShortcut("H", { shift: true }),
    [],
  );

  const adapter = useMemo(
    () =>
      createWikiHttpAdapter({
        profile,
        onStartChatWithContext: (ctx) => {
          setComposerPrefill({
            text: `请结合我的长期记忆《${ctx.title}》继续聊：`,
            nonce: Date.now(),
          });
          navigate("/");
        },
        onStartChatWithPrompt: (prompt) => {
          setComposerPrefill({ text: prompt, nonce: Date.now() });
          navigate("/");
        },
        onOpenSession: (sessionId) => {
          const qs = profile && profile !== "default" ? `?profile=${encodeURIComponent(profile)}` : "";
          navigate(`/tasks/${encodeURIComponent(sessionId)}${qs}`);
        },
      }),
    [navigate, profile, setComposerPrefill],
  );

  const providerConfigPath = `/memory/providers/${encodeURIComponent(GRAPH_MEMORY_PROTOCOL.providerId)}`;
  const maintainFocusPath = `/models/auxiliary?focus=${encodeURIComponent(GRAPH_MEMORY_PROTOCOL.maintainTaskKey)}`;
  const openWebsite = () => {
    void openExternalUrl(WANDER_MEMORY_WEBSITE_URL);
  };

  return (
    <SectionShell
      title="记忆星图（WanderMemory）"
      sub="个人记忆星图（WanderMemory） · 星盘观测、演进脉络与待决定事项"
      topBarActions={
        standalone && wikiMemory.enabled ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={s.topBarWebsiteAction}
            trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />}
            onClick={openWebsite}
          >
            查看功能与性能评测
          </Button>
        ) : undefined
      }
      fitViewport
    >
      <div
        className={s.wikiPage}
        data-testid="wiki-route"
        data-standalone={standalone ? "true" : undefined}
      >
        {!standalone ? (
          <SettingsHero
            className={s.wikiHero}
            icon={<NavDocsIcon size={24} />}
            eyebrow="本地个人记忆星图"
            title="记忆星图（WanderMemory）"
            description="仅保存在本机的个人长期记忆观测台。对话中的关键事实与规则会自动沉淀为星图与演进脉络，规则冲突由你亲自拍板。"
            badge={
              <div className={s.heroActions}>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />}
                  onClick={openWebsite}
                >
                  查看功能与性能评测
                </Button>
              </div>
            }
          />
        ) : null}

        {!standalone && !wikiMemory.enabled ? (
          <Alert tone="info" size="sm" className={s.setupAlert}>
            <div className={s.setupNotice}>
              <span>
                当前档案尚未启用个人记忆星图（WanderMemory）插件，内置记忆照常可用。
              </span>
              <Link to={providerConfigPath} className={s.setupLink}>
                前往记忆插件配置
              </Link>
            </div>
          </Alert>
        ) : null}

        {standalone && !wikiMemory.enabled ? (
          <section
            className={s.standaloneBanner}
            data-testid="wiki-standalone-setup-banner"
            aria-label="个人记忆星图未启用引导"
          >
            <div className={s.standaloneBannerText}>
              <strong>当前档案尚未启用个人记忆星图（WanderMemory）</strong>
              <span>
                Hermes 中文社区自研的本地长期记忆引擎，会自动沉淀对话里的关键事实和偏好，数据只留在你本机，原有内置记忆照常可用。
              </span>
            </div>
            <div className={s.standaloneBannerActions}>
              <Link to={providerConfigPath} className={s.setupLink}>
                前往记忆插件配置
              </Link>
              <Button
                type="button"
                variant="outline"
                size="sm"
                trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />}
                onClick={openWebsite}
              >
                查看功能与性能评测
              </Button>
            </div>
          </section>
        ) : null}

        <div className={s.workspaceFrame} data-tour="knowledge-star-map">
          <WikiWorkspacePanel
            key={profile}
            adapter={adapter}
            profileKey={profile}
            title="个人记忆星图（WanderMemory）"
            initialView="graph"
            initialPageUid={focusPageUid}
            privacyShortcutLabel={privacyShortcutLabel}
            liveRecallEvents={profileRecallEvents}
            onConfigureMaintenanceModel={() => navigate(maintainFocusPath)}
            onRollbackToBuiltin={() => navigate(providerConfigPath)}
            onOpenExternalLinkUrl={(url) => { void openExternalUrl(url); }}
            onOpenDeepLink={(path) => navigate(path)}
          />
        </div>
      </div>
    </SectionShell>
  );
}
