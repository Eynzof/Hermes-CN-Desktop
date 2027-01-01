import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  CtrlCheckIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysFailIcon,
  SysShieldOkIcon,
  UiSlidersIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { UpdatesAboutTabs } from "@/components/app-shell/advanced-hub-tabs";
import { AdvancedUpdateOptions } from "@/components/updates/advanced-update-options";
import { SectionShell } from "./section-shell";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useChangelogFeed } from "@/hooks/use-changelog-feed";
import {
  applyUpdateLabel,
  formatUpdateChannelLabel,
  updateImpact,
} from "@/lib/software-update";
import {
  CHANGELOG_CATEGORY_LABELS,
  CHANGELOG_RELEASES_URLS,
  CHANGELOG_TRACK_LABELS,
  formatReleaseDateLabel,
  getChangelogReleases,
  normalizeChangelogVersion,
  splitInlineCodeSegments,
  type ChangelogRelease,
  type ChangelogTrack,
} from "@/lib/changelog-feed";
import { openExternalUrl } from "@/lib/external-links";
import { versionLabel } from "@/lib/build-info";
import s from "./updates.module.css";

const CHANGELOG_TRACKS: readonly ChangelogTrack[] = ["desktop", "core"];

interface DisplayRelease extends ChangelogRelease {
  isCurrent: boolean;
  isAvailable: boolean;
}

function bytes(value: number | null) {
  if (value == null) return "下载时显示大小";
  return value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB`;
}

function normalizeVer(version: string | null | undefined): string {
  return normalizeChangelogVersion(version) ?? (version ?? "").trim().replace(/^(?:runtime-)?[vV]/, "");
}

function InlineCodeText({ text }: { text: string }) {
  const segments = splitInlineCodeSegments(text);
  return (
    <>
      {segments.map((segment, index) =>
        segment.code ? (
          <code key={index} className={s.inlineCode}>{segment.text}</code>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

function ReleaseVersionDetails({
  currentVersion,
  version,
}: {
  currentVersion: string | null | undefined;
  version: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={s.componentDetails} data-open={open ? "true" : undefined}>
      <button
        type="button"
        className={s.componentDetailsTrigger}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <CollapsibleChevron open={open} size={12} />
        <span>版本详情</span>
      </button>
      <Collapsible open={open} speed="fast">
        <p>{currentVersion || "未安装"} → {version}</p>
      </Collapsible>
    </div>
  );
}

export function UpdatesRoute({ showHubTabs = true }: { showHubTabs?: boolean } = {}) {
  const updates = useSoftwareUpdate();
  const { state, busy, uiVersion, uiHotfixActive } = updates;
  const { data: runtimeInfo } = useRuntimeInfo();
  const changelog = useChangelogFeed();
  const [advanced, setAdvanced] = useState(false);
  const [diagDetailOpen, setDiagDetailOpen] = useState(false);
  const [activeTrack, setActiveTrack] = useState<ChangelogTrack>("desktop");
  const trackTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const advancedRef = useRef<HTMLElement>(null);
  const diagPartitionRef = useRef<HTMLElement>(null);
  const location = useLocation();

  useEffect(() => {
    void updates.refresh();
    if (new URLSearchParams(location.search).has("advanced")) setAdvanced(true);
  }, [location.search, updates.refresh]);

  const showAdvanced = () => {
    setAdvanced(true);
    window.setTimeout(() => advancedRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  };

  const showDiagnosticDetails = () => {
    setAdvanced(true);
    setDiagDetailOpen(true);
    window.setTimeout(() => {
      (diagPartitionRef.current ?? advancedRef.current)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 0);
  };

  // Standalone runtime updates are disabled under H318; defensively exclude any legacy runtime target.
  const activeTargets = useMemo(
    () => state.targets.filter((target) => target.kind !== "runtime"),
    [state.targets],
  );
  const activeUpdateState = useMemo(
    () => (activeTargets.length === state.targets.length ? state : { ...state, targets: activeTargets }),
    [activeTargets, state],
  );
  const ready = state.phase === "ready" && activeTargets.length > 0;
  const available = activeTargets.length > 0;
  const title = state.phase === "checking" ? "正在检查更新" : state.phase === "downloading" ? "正在下载更新"
    : state.phase === "waiting" ? "等待进行中的任务结束" : ready ? "更新已准备好" : state.phase === "applying" ? "正在安装更新"
    : state.phase === "completed" ? "更新已完成" : state.phase === "error" ? "更新未完成"
    : available ? "有更新可用" : state.checkedAt ? "已是最新版本" : "让 Hermes 保持最新";
  const total = activeTargets.every((target) => target.size != null)
    ? activeTargets.reduce((sum, target) => sum + (target.size ?? 0), 0)
    : null;

  const currentNorm = normalizeVer(state.currentVersion);
  const runtimeVersion = runtimeInfo?.current?.runtimeVersion;
  const kernelVersion = runtimeInfo?.current?.kernelVersion;
  const currentCoreNorm = runtimeVersion && !runtimeVersion.startsWith("dev-local-")
    ? normalizeVer(runtimeVersion)
    : "";
  const statusKernelLabel = currentCoreNorm || (kernelVersion ? versionLabel(kernelVersion) : null);

  const desktopReleases = useMemo<DisplayRelease[]>(() => {
    const baseReleases = getChangelogReleases(changelog, "desktop");
    const availableVersions = new Set(
      activeTargets
        .map((target) => normalizeVer(target.version))
        .filter(Boolean),
    );
    const merged: DisplayRelease[] = [];
    const seen = new Set<string>();

    // Surface any live available app/ui update at the very top even before
    // changelog.json has been published for that version.
    for (const target of activeTargets) {
      const ver = normalizeVer(target.version);
      if (!ver || seen.has(ver)) continue;
      const existing = baseReleases.find((entry) => normalizeVer(entry.version) === ver);
      if (existing) {
        seen.add(ver);
        merged.push({
          ...existing,
          isCurrent: Boolean(currentNorm) && ver === currentNorm,
          isAvailable: true,
        });
      } else {
        seen.add(ver);
        const publishedDate = target.publishedAt
          ? new Date(target.publishedAt).toISOString().slice(0, 10)
          : new Date().toISOString().slice(0, 10);
        merged.push({
          version: ver,
          date: publishedDate,
          items: [
            {
              category: target.kind === "app" ? "feature" : "improvement",
              title: target.kind === "app" ? `Hermes ${versionLabel(ver)} 桌面端更新` : "界面体验改进",
              description: target.notes || "安装新版 Hermes，获取最新功能和修复。",
            },
          ],
          isCurrent: false,
          isAvailable: true,
        });
      }
    }

    for (const entry of baseReleases) {
      const ver = normalizeVer(entry.version);
      if (!ver || seen.has(ver)) continue;
      seen.add(ver);
      merged.push({
        ...entry,
        isCurrent: Boolean(currentNorm) && ver === currentNorm,
        isAvailable: availableVersions.has(ver),
      });
    }

    return merged;
  }, [activeTargets, changelog, currentNorm]);

  const coreReleases = useMemo<DisplayRelease[]>(() => {
    const baseReleases = getChangelogReleases(changelog, "core");
    const merged: DisplayRelease[] = [];
    const seen = new Set<string>();

    for (const entry of baseReleases) {
      const ver = normalizeVer(entry.version);
      if (!ver || seen.has(ver)) continue;
      seen.add(ver);
      merged.push({
        ...entry,
        isCurrent: Boolean(currentCoreNorm) && ver === currentCoreNorm,
        isAvailable: false,
      });
    }

    return merged;
  }, [changelog, currentCoreNorm]);

  const activeReleases = activeTrack === "desktop" ? desktopReleases : coreReleases;
  const allReleasesUrl = CHANGELOG_RELEASES_URLS[activeTrack];
  const allReleasesTitle = activeTrack === "desktop"
    ? "在 GitHub 查看桌面端全部版本"
    : "在 GitHub 查看内核全部版本";

  const handleTrackKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    let targetIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      targetIndex = (currentIndex + 1) % CHANGELOG_TRACKS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      targetIndex = (currentIndex - 1 + CHANGELOG_TRACKS.length) % CHANGELOG_TRACKS.length;
    } else if (event.key === "Home") {
      targetIndex = 0;
    } else if (event.key === "End") {
      targetIndex = CHANGELOG_TRACKS.length - 1;
    }
    if (targetIndex === null) return;
    event.preventDefault();
    setActiveTrack(CHANGELOG_TRACKS[targetIndex]);
    trackTabRefs.current[targetIndex]?.focus();
  };

  const isError = state.phase === "error";
  const isUpToDate = state.phase === "completed" || (Boolean(state.checkedAt) && !available && !state.error);
  const channelLabel = formatUpdateChannelLabel(state.channel);
  const shellSub = `${versionLabel(state.currentVersion)} · ${channelLabel}`;
  const iconState = isError ? "error" : available ? "available" : isUpToDate ? "ok" : "idle";

  return (
    <SectionShell
      title="软件更新"
      sub={shellSub}
      tabs={showHubTabs ? <UpdatesAboutTabs active="updates" /> : undefined}
    >
      <section className={s.page} data-tour="updates-panel">
        <ContentActionStrip
          lead="获取最新的功能和修复，完整桌面更新会自动同步配套内置内核。"
          actions={(
            <Button
              variant="outline"
              size="md"
              disabled={busy || !updates.supported}
              loading={state.phase === "checking"}
              leadingIcon={<ImRefreshIcon size={16} />}
              onClick={() => void updates.check()}
            >
              检查更新
            </Button>
          )}
        />

      <article className={s.card} aria-live="polite">
        <div className={s.statusRow}>
          <div className={s.summary}>
            <span className={s.icon} data-state={iconState}>
              {isError ? (
                <SysFailIcon size={20} />
              ) : isUpToDate ? (
                <CtrlCheckIcon size={20} />
              ) : (
                <UiUpdateIcon size={20} />
              )}
            </span>
            <div className={s.summaryCopy}>
              <div className={s.titleLine}>
                <h2>{title}</h2>
                {state.channel === "stable" ? (
                  <span className={s.channelPill}>{channelLabel}</span>
                ) : (
                  <button type="button" className={s.channelPillButton} onClick={showAdvanced}>
                    {channelLabel}
                  </button>
                )}
                {uiHotfixActive && (
                  <span className={s.hotfixPill}>含界面热修</span>
                )}
              </div>
              <p className={s.versionSub}>
                <span>Hermes Desktop v{state.currentVersion}</span>
                {statusKernelLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>配套内置内核 {statusKernelLabel}</span>
                  </>
                ) : null}
                {uiHotfixActive ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>当前界面 {versionLabel(uiVersion)}</span>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          <div className={s.meta}>
            <span>{state.checkedAt ? `上次检查：${new Date(state.checkedAt).toLocaleString("zh-CN")}` : "还没有检查过更新"}</span>
            {state.customSource && (
              <button type="button" onClick={showAdvanced}>使用自定义镜像</button>
            )}
          </div>
        </div>

        {state.development && (
          <p className={s.notice}>当前是开发版本，整个应用的更新请用安装包测试；高级更新选项仍可使用。</p>
        )}
        {!updates.supported && (
          <p className={s.notice}>请重新启动桌面端后再使用软件更新。</p>
        )}

        {activeTargets.map((target) => (
          <section key={target.kind} className={s.release}>
            <div className={s.releaseHeading}>
              <div className={s.releaseHeadingLeft}>
                <span className={s.availableBadge}>新版本可用</span>
                <h3>{target.kind === "app" ? `Hermes ${target.version}` : "界面改进"}</h3>
              </div>
              {target.publishedAt && <span>{new Date(target.publishedAt).toLocaleDateString("zh-CN")}</span>}
            </div>
            <div className={s.notes}>
              <MarkdownText
                text={
                  target.notes || (
                    target.kind === "app"
                      ? "安装新版 Hermes，获取最新功能和修复。"
                      : "更新桌面端界面，改进功能和体验。"
                  )
                }
              />
            </div>
            <ReleaseVersionDetails
              currentVersion={target.currentVersion}
              version={target.version}
            />
          </section>
        ))}

        {state.phase === "downloading" && (
          <div className={s.download}>
            <progress aria-label="更新下载进度" max={100} value={state.progress ?? undefined} />
            <p>
              {state.progress == null ? "正在下载" : `${Math.floor(state.progress)}%`} · {bytes(state.downloadedBytes)}
              {state.totalBytes != null ? ` / ${bytes(state.totalBytes)}` : ""} · 可以继续使用 Hermes
            </p>
          </div>
        )}

        {state.phase === "waiting" && (
          <div className={s.notice}>
            <p>{state.activityError || `还有 ${state.activities.length} 项任务在运行，结束后会提醒你安装更新。`}</p>
            {state.activities.length > 0 && (
              <ul>
                {state.activities.map((activity) => (
                  <li key={activity.id}>
                    {activity.kind === "cron" ? "定时任务" : "对话或子 Agent"}
                    {activity.sessionId ? ` · ${activity.sessionId.slice(0, 12)}` : ""}
                  </li>
                ))}
              </ul>
            )}
            <Link to={state.activityError ? "/kernel" : "/"}>
              {state.activityError ? "查看内核状态" : "查看进行中的对话"}
            </Link>
          </div>
        )}

        {state.error && (
          <div className={s.error} role="alert">
            <strong>{state.error.message}</strong>
            <button type="button" onClick={showDiagnosticDetails}>查看诊断详情</button>
          </div>
        )}

        {state.warnings.length > 0 && state.phase !== "error" && (
          <p className={s.notice}>
            有些更新检查项暂时未完成。
            <button type="button" onClick={showDiagnosticDetails}>查看诊断详情</button>
          </p>
        )}

        {available && state.phase !== "completed" && (
          <p className={s.impact}>
            <SysShieldOkIcon size={16} />
            {updateImpact(activeUpdateState)}
          </p>
        )}

        {(state.phase === "downloading" || ready || (available && !["waiting", "applying", "completed"].includes(state.phase)) || state.phase === "completed") && (
          <div className={s.actions}>
            {state.phase === "downloading" ? (
              <Button variant="outline" onClick={() => void updates.cancel()}>取消下载</Button>
            ) : ready ? (
              <Button
                variant="solid"
                tone="accent"
                disabled={busy || (state.development && activeTargets.some((t) => t.kind === "app" || t.kind === "ui"))}
                onClick={() => void updates.apply()}
              >
                <ImRefreshIcon size={16} />
                {applyUpdateLabel(activeUpdateState)}
              </Button>
            ) : available && !["waiting", "applying", "completed"].includes(state.phase) ? (
              <Button variant="solid" tone="accent" disabled={busy || !updates.supported} onClick={() => void updates.download()}>
                <DocDownloadIcon size={16} />
                {state.phase === "error" ? "重新下载" : "下载更新"}
              </Button>
            ) : null}
            {state.phase === "available" && <span className={s.meta}>{bytes(total)}</span>}
            {state.phase === "completed" && (
              <span className={s.meta}>
                更新已生效{state.completedAt ? ` · ${new Date(state.completedAt).toLocaleString("zh-CN")}` : ""}
              </span>
            )}
          </div>
        )}
      </article>

      <section className={s.changelogSection} aria-labelledby="changelog-heading">
        <div className={s.changelogHeader}>
          <div className={s.changelogHeaderCopy}>
            <h2 id="changelog-heading">近期更新日志</h2>
            <p>按桌面端与内核分类查看近期版本更新</p>
          </div>
          <a
            className={s.allReleasesLink}
            href={allReleasesUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={allReleasesTitle}
            aria-label={allReleasesTitle}
            onClick={(event) => {
              event.preventDefault();
              void openExternalUrl(allReleasesUrl);
            }}
          >
            <span className={s.trimmedText}>全部版本</span>
            <NavExternalIcon size={12} aria-hidden="true" />
          </a>
        </div>

        <div className={s.trackTabs} role="tablist" aria-label="更新日志分组">
          {CHANGELOG_TRACKS.map((track, index) => {
            const active = activeTrack === track;
            return (
              <button
                key={track}
                ref={(node) => {
                  trackTabRefs.current[index] = node;
                }}
                id={`changelog-tab-${track}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`changelog-panel-${track}`}
                tabIndex={active ? 0 : -1}
                className={s.trackTab}
                data-active={active ? "true" : undefined}
                onClick={() => setActiveTrack(track)}
                onKeyDown={(event) => handleTrackKeyDown(event, index)}
              >
                <span className={s.trackTabLabel}>{CHANGELOG_TRACK_LABELS[track]}</span>
              </button>
            );
          })}
        </div>

        <div
          id={`changelog-panel-${activeTrack}`}
          role="tabpanel"
          aria-labelledby={`changelog-tab-${activeTrack}`}
          className={s.changelogCard}
        >
          {activeReleases.map((release) => {
            const displayVersion = activeTrack === "desktop" ? versionLabel(release.version) : release.version;
            const currentBadgeText = activeTrack === "desktop" ? "当前版本" : "当前内核";
            return (
              <article
                key={`${activeTrack}-${release.version}`}
                className={s.releaseGroup}
                data-available={release.isAvailable ? "true" : undefined}
              >
                <div className={s.releaseMetaRow}>
                  <div className={s.releaseDateBlock}>
                    <time className={s.releaseDate} dateTime={release.date}>
                      {formatReleaseDateLabel(release.date)}
                    </time>
                    {activeTrack === "desktop" && release.kernelVersion && (
                      <span className={s.releaseKernel}>
                        <span className={s.trimmedText}>内置内核 {release.kernelVersion}</span>
                      </span>
                    )}
                  </div>
                  <div className={s.releaseVersionBlock}>
                    {release.isAvailable && (
                      <span className={s.tagAvailable}>
                        <span className={s.trimmedText}>可更新</span>
                      </span>
                    )}
                    {release.isCurrent && (
                      <span className={s.tagCurrent}>
                        <span className={s.trimmedText}>{currentBadgeText}</span>
                      </span>
                    )}
                    {release.releaseUrl ? (
                      <a
                        className={s.releaseVersionLink}
                        href={release.releaseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(event) => {
                          event.preventDefault();
                          void openExternalUrl(release.releaseUrl!);
                        }}
                      >
                        <span className={s.trimmedText}>{displayVersion}</span>
                        <NavExternalIcon size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <span className={s.releaseVersion}>
                        <span className={s.trimmedText}>{displayVersion}</span>
                      </span>
                    )}
                  </div>
                </div>

                <ul className={s.changelogList}>
                  {release.items.map((item, idx) => (
                    <li key={`${activeTrack}-${release.version}-${idx}`} className={s.changelogRow}>
                      <span className={s.categoryBadge} data-category={item.category}>
                        <span className={s.trimmedText}>{CHANGELOG_CATEGORY_LABELS[item.category]}</span>
                      </span>
                      <p className={s.changelogBody}>
                        <strong className={s.changelogTitle}>
                          <InlineCodeText text={item.title} />
                        </strong>
                        <span className={s.changelogDash} aria-hidden="true">——</span>
                        <span className={s.changelogDesc}>
                          <InlineCodeText text={item.description} />
                        </span>
                      </p>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </section>

      <section
        ref={advancedRef}
        className={s.advanced}
        data-open={advanced ? "true" : undefined}
        data-testid="updates-advanced-section"
      >
        <button
          type="button"
          className={s.advancedTrigger}
          aria-expanded={advanced}
          data-testid="updates-advanced-toggle"
          onClick={() => setAdvanced((prev) => !prev)}
        >
          <UiSlidersIcon size={16} />
          <span>高级更新选项</span>
          <small>更新渠道、版本绑定与本机恢复、更新诊断</small>
          <CollapsibleChevron open={advanced} size={12} className={s.advancedChevron} />
        </button>
        <Collapsible open={advanced}>
          <AdvancedUpdateOptions
            offlineMode={!showHubTabs}
            diagDetailOpen={diagDetailOpen}
            onDiagDetailOpenChange={setDiagDetailOpen}
            diagPartitionRef={diagPartitionRef}
          />
        </Collapsible>
      </section>
      </section>
    </SectionShell>
  );
}
