import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  CtrlCheckIcon,
  DocDownloadIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysShieldOkIcon,
  UiSlidersIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { SectionShell } from "./section-shell";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import { useSoftwareUpdate } from "@/hooks/use-software-update";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useChangelogFeed } from "@/hooks/use-changelog-feed";
import { applyUpdateLabel, updateImpact } from "@/lib/software-update";
import {
  CHANGELOG_CATEGORY_LABELS,
  formatReleaseDateLabel,
  splitInlineCodeSegments,
  type ChangelogCategory,
  type ChangelogRelease,
} from "@/lib/changelog-feed";
import { openExternalUrl } from "@/lib/external-links";
import { versionLabel } from "@/lib/build-info";
import { useConfirm } from "@/lib/use-confirm";
import { runtime } from "@/lib/runtime";
import { ManagedRuntimePanel } from "./managed-runtime-panel";
import s from "./updates.module.css";

const RELEASES_PAGE_URL = "https://github.com/Eynzof/Hermes-CN-Desktop/releases";

type CategoryFilter = "all" | ChangelogCategory;

interface DisplayRelease extends ChangelogRelease {
  isCurrent: boolean;
  isAvailable: boolean;
}

function bytes(value: number | null) {
  if (value == null) return "下载时显示大小";
  return value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB`;
}

function normalizeVer(version: string | null | undefined): string {
  return (version ?? "").trim().replace(/^[vV]/, "");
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

export function UpdatesRoute() {
  const updates = useSoftwareUpdate();
  const { state, busy } = updates;
  const { data: runtimeInfo } = useRuntimeInfo();
  const changelog = useChangelogFeed();
  const { confirm } = useConfirm();
  const [advanced, setAdvanced] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const location = useLocation();

  useEffect(() => {
    void updates.refresh();
    if (new URLSearchParams(location.search).has("advanced")) setAdvanced(true);
  }, [location.search, updates.refresh]);

  const showAdvanced = () => {
    setAdvanced(true);
    window.setTimeout(() => advancedRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  };

  const ready = state.phase === "ready";
  const available = state.targets.length > 0;
  const title = state.phase === "checking" ? "正在检查更新" : state.phase === "downloading" ? "正在下载更新"
    : state.phase === "waiting" ? "等待进行中的任务结束" : ready ? "更新已准备好" : state.phase === "applying" ? "正在安装更新"
    : state.phase === "completed" ? "更新已完成" : state.phase === "error" ? "更新未完成"
    : available ? "有更新可用" : state.checkedAt ? "已是最新版本" : "让 Hermes 保持最新";
  const total = state.targets.every((target) => target.size != null)
    ? state.targets.reduce((sum, target) => sum + (target.size ?? 0), 0)
    : null;

  const currentNorm = normalizeVer(state.currentVersion);
  const kernelVersion = runtimeInfo?.current?.kernelVersion;

  const releases = useMemo<DisplayRelease[]>(() => {
    const availableVersions = new Set(state.targets.map((target) => normalizeVer(target.version)).filter(Boolean));
    const merged: DisplayRelease[] = [];
    const seen = new Set<string>();

    // Surface any live available app/ui update at the very top even before
    // changelog.json has been published for that version.
    for (const target of state.targets) {
      if (target.kind !== "app" && target.kind !== "ui") continue;
      const ver = normalizeVer(target.version);
      if (!ver || seen.has(ver)) continue;
      const existing = changelog.releases.find((entry) => normalizeVer(entry.version) === ver);
      if (existing) {
        seen.add(ver);
        merged.push({
          ...existing,
          isCurrent: ver === currentNorm,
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

    for (const entry of changelog.releases) {
      const ver = normalizeVer(entry.version);
      if (!ver || seen.has(ver)) continue;
      seen.add(ver);
      merged.push({
        ...entry,
        isCurrent: ver === currentNorm,
        isAvailable: availableVersions.has(ver),
      });
    }

    return merged;
  }, [changelog.releases, currentNorm, state.targets]);

  const filteredReleases = useMemo(() => {
    if (categoryFilter === "all") return releases;
    return releases
      .map((release) => ({
        ...release,
        items: release.items.filter((item) => item.category === categoryFilter),
      }))
      .filter((release) => release.items.length > 0);
  }, [categoryFilter, releases]);

  const isUpToDate = state.phase === "completed" || (Boolean(state.checkedAt) && !available && !state.error);
  const channelLabel = state.channel === "stable" ? "正式版" : `${state.channel} 测试版`;
  const shellSub = `${versionLabel(state.currentVersion)} · ${channelLabel}`;

  return (
    <SectionShell title="软件更新" sub={shellSub}>
      <section className={s.page}>
        <ContentActionStrip
          lead="获取最新的功能和修复，什么时候安装由你决定。"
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
            <span className={s.icon} data-state={available ? "available" : isUpToDate ? "ok" : "idle"}>
              {isUpToDate ? <CtrlCheckIcon size={20} /> : <UiUpdateIcon size={20} />}
            </span>
            <div className={s.summaryCopy}>
              <div className={s.titleLine}>
                <h2>{title}</h2>
                {state.channel === "stable" ? (
                  <span className={s.channelPill}>正式版</span>
                ) : (
                  <button type="button" className={s.channelPillButton} onClick={showAdvanced}>
                    {state.channel} 测试版
                  </button>
                )}
              </div>
              <p className={s.versionSub}>
                <span>Hermes Desktop v{state.currentVersion}</span>
                {kernelVersion ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>内置内核 {versionLabel(kernelVersion)}</span>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          <div className={s.meta}>
            <span>{state.checkedAt ? `上次检查：${new Date(state.checkedAt).toLocaleString("zh-CN")}` : "还没有检查过更新"}</span>
            {state.customSource && (
              <button type="button" onClick={showAdvanced}>使用自定义更新源</button>
            )}
          </div>
        </div>

        {state.development && (
          <p className={s.notice}>当前是开发版本，整个应用的更新请用安装包测试；高级更新选项仍可使用。</p>
        )}
        {!updates.supported && (
          <p className={s.notice}>请重新启动桌面端后再使用软件更新。</p>
        )}

        {state.targets.map((target) => (
          <section key={target.kind} className={s.release}>
            <div className={s.releaseHeading}>
              <div className={s.releaseHeadingLeft}>
                <span className={s.availableBadge}>新版本可用</span>
                <h3>{target.kind === "app" ? `Hermes ${target.version}` : target.kind === "runtime" ? "内核改进" : "界面改进"}</h3>
              </div>
              {target.publishedAt && <span>{new Date(target.publishedAt).toLocaleDateString("zh-CN")}</span>}
            </div>
            <div className={s.notes}>
              <MarkdownText
                text={
                  target.notes || (
                    target.kind === "app"
                      ? "安装新版 Hermes，获取最新功能和修复。"
                      : target.kind === "runtime"
                        ? "更新内置内核，获取社区适配的新功能和修复。"
                        : "更新桌面端界面，改进功能和体验。"
                  )
                }
              />
            </div>
            <details className={s.componentDetails}>
              <summary>版本详情</summary>
              <p>{target.currentVersion || "未安装"} → {target.version}</p>
            </details>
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
            <button type="button" onClick={showAdvanced}>查看详细原因</button>
          </div>
        )}

        {state.warnings.length > 0 && state.phase !== "error" && (
          <p className={s.notice}>
            有些组件暂时无法检查更新。
            <button type="button" onClick={showAdvanced}>查看详情</button>
          </p>
        )}

        {available && state.phase !== "completed" && (
          <p className={s.impact}>
            <SysShieldOkIcon size={16} />
            {updateImpact(state)}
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
                disabled={busy || (state.development && state.targets.some((t) => t.kind === "app" || t.kind === "ui"))}
                onClick={() => void updates.apply()}
              >
                <ImRefreshIcon size={16} />
                {applyUpdateLabel(state)}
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
            <p>最近版本的新功能、体验改进与问题修复一览</p>
          </div>
          <div className={s.changelogTools}>
            <div className={s.filterGroup} role="group" aria-label="按变更类型筛选">
              {([
                ["all", "全部"],
                ["feature", "新功能"],
                ["improvement", "改进"],
                ["fix", "修复"],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={s.filterPill}
                  data-active={categoryFilter === key ? "true" : undefined}
                  onClick={() => setCategoryFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <a
              className={s.allReleasesLink}
              href={RELEASES_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => {
                event.preventDefault();
                void openExternalUrl(RELEASES_PAGE_URL);
              }}
            >
              全部版本
              <NavExternalIcon size={12} aria-hidden="true" />
            </a>
          </div>
        </div>

        <div className={s.changelogCard}>
          {filteredReleases.map((release) => (
            <article
              key={release.version}
              className={s.releaseGroup}
              data-available={release.isAvailable ? "true" : undefined}
            >
              <div className={s.releaseMetaRow}>
                <div className={s.releaseDateBlock}>
                  <time className={s.releaseDate} dateTime={release.date}>
                    {formatReleaseDateLabel(release.date)}
                  </time>
                  {release.kernelVersion && (
                    <span className={s.releaseKernel}>内核 {release.kernelVersion}</span>
                  )}
                </div>
                <div className={s.releaseVersionBlock}>
                  {release.isAvailable && <span className={s.tagAvailable}>可更新</span>}
                  {release.isCurrent && <span className={s.tagCurrent}>当前版本</span>}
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
                      <span>{versionLabel(release.version)}</span>
                      <NavExternalIcon size={12} aria-hidden="true" />
                    </a>
                  ) : (
                    <span className={s.releaseVersion}>{versionLabel(release.version)}</span>
                  )}
                </div>
              </div>

              <ul className={s.changelogList}>
                {release.items.map((item, idx) => (
                  <li key={`${release.version}-${idx}`} className={s.changelogRow}>
                    <span className={s.categoryBadge} data-category={item.category}>
                      {CHANGELOG_CATEGORY_LABELS[item.category]}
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
          ))}
        </div>
      </section>

      <details
        ref={advancedRef}
        className={s.advanced}
        open={advanced}
        onToggle={(event) => setAdvanced(event.currentTarget.open)}
      >
        <summary>
          <UiSlidersIcon size={16} />
          <span>高级更新选项</span>
          <small>更新渠道、下载源和组件管理</small>
        </summary>
        {advanced && (
          <div className={s.advancedBody}>
            <p className={s.meta}>选择更新渠道、更换下载源，或单独管理各个组件。</p>
            <ManagedRuntimePanel advancedUpdates />
            <section className={s.componentControls}>
              <h3>内核</h3>
              <div className={s.actions}>
                <Button variant="outline" disabled={busy || !runtime.isManaged()} onClick={() => void updates.check("runtime")}>
                  检查内核更新
                </Button>
                <Button variant="outline" disabled={busy || !state.targets.some((t) => t.kind === "runtime")} onClick={() => void updates.download()}>
                  下载内核更新
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !runtime.isManaged() || !runtimeInfo?.current?.previousRuntimeVersion}
                  onClick={() => {
                    void (async () => {
                      if (await confirm({
                        title: "恢复上一版内核",
                        body: "恢复后内核会重启，你的配置和对话都会保留。",
                        confirmLabel: "恢复上一版",
                      })) {
                        await updates.rollback("runtime");
                        await updates.refresh();
                      }
                    })();
                  }}
                >
                  恢复上一版内核
                </Button>
              </div>
            </section>
            <section className={s.diagnostics}>
              <h3>更新诊断</h3>
              <dl>
                <dt>更新渠道</dt>
                <dd>{state.channel}</dd>
                <dt>下载源</dt>
                <dd>{state.downloadSource || "还未下载"}</dd>
                <dt>当前步骤</dt>
                <dd>{state.phase}</dd>
              </dl>
              {state.error && <pre>{state.error.code}: {state.error.detail}</pre>}
              {state.warnings.map((warning, index) => <pre key={index}>{warning.detail}</pre>)}
              <Link to="/logs">查看日志</Link>
            </section>
          </div>
        )}
      </details>
      </section>
    </SectionShell>
  );
}
