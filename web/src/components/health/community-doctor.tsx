import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  DocFileConfigIcon,
  ImGatewayIcon,
  ImNetworkIcon,
  SysEnvIcon,
} from "@hermes/icons";
import { Button, SegmentedControl } from "@hermes/shared-ui";
import { useCommunityDoctor } from "@/hooks/use-community-doctor";
import { runtime } from "@/lib/runtime";
import {
  redactDiagnosticText,
  type DoctorAction,
  type DoctorCheckItem,
  type DoctorGroupId,
} from "@/lib/community-doctor";
import { DoctorCheckRow } from "./doctor-check-row";
import { DoctorHero } from "./doctor-hero";
import { ConfigPreviewModal, DiagnosticsPreviewModal } from "./doctor-modals";
import rowStyles from "./doctor-check-row.module.css";
import s from "./community-doctor.module.css";

type FilterMode = "all" | "issues";

interface FeedbackNotice {
  tone: "ok" | "err" | "neutral";
  message: string;
  showPreviewAction?: boolean;
}

function renderGroupIcon(id: DoctorGroupId) {
  if (id === "config") return <DocFileConfigIcon size={16} aria-hidden="true" />;
  if (id === "network") return <ImNetworkIcon size={16} aria-hidden="true" />;
  if (id === "local") return <SysEnvIcon size={16} aria-hidden="true" />;
  return <ImGatewayIcon size={16} aria-hidden="true" />;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CommunityDoctor() {
  const navigate = useNavigate();
  const doctor = useCommunityDoctor();
  const { model } = doctor;

  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [userExpanded, setUserExpanded] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackNotice | null>(null);
  const [diagModalOpen, setDiagModalOpen] = useState(false);
  const [diagPreviewText, setDiagPreviewText] = useState("");
  const [configModal, setConfigModal] = useState<{
    open: boolean;
    loading: boolean;
    pathLabel: string;
    yaml: string;
    error?: string;
    highlightLine?: number;
    highlightFieldPath?: string;
  }>({
    open: false,
    loading: false,
    pathLabel: doctor.configPathDisplay,
    yaml: "",
  });

  const copiedTimerRef = useRef<number | null>(null);
  const configAbortRef = useRef<AbortController | null>(null);
  const prevProfileRef = useRef(doctor.activeProfile);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      configAbortRef.current?.abort();
    };
  }, []);

  // Reset transient modals, feedback, filters, and expanded overrides whenever profile changes.
  useEffect(() => {
    if (prevProfileRef.current === doctor.activeProfile) return;
    prevProfileRef.current = doctor.activeProfile;
    configAbortRef.current?.abort();
    configAbortRef.current = null;
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setConfigModal({
      open: false,
      loading: false,
      pathLabel: doctor.configPathDisplay,
      yaml: "",
    });
    setDiagModalOpen(false);
    setDiagPreviewText("");
    setFeedback(null);
    setUserExpanded({});
    setFilterMode("all");
    setCopied(false);
  }, [doctor.activeProfile, doctor.configPathDisplay]);

  // Reset filter automatically when all issues clear so user is never stuck on an empty filtered view.
  useEffect(() => {
    if (model.issueCount === 0 && filterMode === "issues") {
      setFilterMode("all");
    }
  }, [filterMode, model.issueCount]);

  // Surface real gateway restart status transitions inside feedback banner.
  useEffect(() => {
    if (!doctor.gatewayRestart.message) return;
    const safeMsg = redactDiagnosticText(doctor.gatewayRestart.message);
    if (doctor.gatewayRestart.phase === "success") {
      setFeedback({ tone: "ok", message: safeMsg });
    } else if (doctor.gatewayRestart.phase === "error") {
      setFeedback({ tone: "err", message: safeMsg });
    }
  }, [doctor.gatewayRestart.message, doctor.gatewayRestart.phase]);

  const isExpanded = useCallback(
    (check: DoctorCheckItem): boolean => {
      if (check.id in userExpanded) return Boolean(userExpanded[check.id]);
      return check.status === "err" || check.status === "warn";
    },
    [userExpanded],
  );

  const handleToggleCheck = useCallback(
    (id: string) => {
      const check = model.checks.find((c) => c.id === id);
      if (!check) return;
      const currentlyOpen = isExpanded(check);
      setUserExpanded((prev) => ({ ...prev, [id]: !currentlyOpen }));
    },
    [isExpanded, model.checks],
  );

  const allExpanded = useMemo(
    () => model.checks.length > 0 && model.checks.every((check) => isExpanded(check)),
    [isExpanded, model.checks],
  );

  const handleToggleExpandAll = useCallback(() => {
    if (allExpanded) {
      const next: Record<string, boolean> = {};
      for (const check of model.checks) {
        next[check.id] = check.status === "err" || check.status === "warn";
      }
      setUserExpanded(next);
    } else {
      const next: Record<string, boolean> = {};
      for (const check of model.checks) {
        next[check.id] = true;
      }
      setUserExpanded(next);
    }
  }, [allExpanded, model.checks]);

  const handleRunScan = useCallback(() => {
    setFilterMode("all");
    setUserExpanded({});
    setFeedback(null);
    void doctor.runScan();
  }, [doctor]);

  const handleCancelScan = useCallback(() => {
    doctor.cancelScan();
    setFeedback({ tone: "neutral", message: "已取消本次体检，已保留当前已完成的检测结果。" });
  }, [doctor]);

  const openDiagnosticsPreview = useCallback(() => {
    setDiagPreviewText(doctor.buildDiagnosticsText());
    setDiagModalOpen(true);
  }, [doctor]);

  const handleCopySummary = useCallback(async () => {
    const text = doctor.buildDiagnosticsText();
    setDiagPreviewText(text);
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopied(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
      setFeedback({
        tone: "ok",
        message: "已复制脱敏诊断摘要（已隐藏密钥与本机用户名路径），可直接用于社区排查。",
        showPreviewAction: true,
      });
    } else {
      setDiagModalOpen(true);
      setFeedback({
        tone: "neutral",
        message: "浏览器限制了自动写入剪贴板，已为你打开脱敏诊断摘要预览弹窗。",
      });
    }
  }, [doctor]);

  const openConfigPreview = useCallback(
    async (highlightLine?: number, highlightFieldPath?: string) => {
      configAbortRef.current?.abort();
      const controller = new AbortController();
      configAbortRef.current = controller;
      const targetProfile = doctor.activeProfile;
      setConfigModal({
        open: true,
        loading: true,
        pathLabel: doctor.configPathDisplay,
        yaml: "",
        highlightLine,
        highlightFieldPath,
      });
      const result = await doctor.loadConfigYamlPreview(controller.signal);
      if (controller.signal.aborted || prevProfileRef.current !== targetProfile) return;
      setConfigModal({
        open: true,
        loading: false,
        pathLabel: result.pathLabel,
        yaml: result.yaml,
        error: result.ok ? undefined : result.error,
        highlightLine,
        highlightFieldPath,
      });
    },
    [doctor],
  );

  const handleAction = useCallback(
    async (action: DoctorAction) => {
      const actionProfile = doctor.activeProfile;
      if (action.id === "navigate" && action.route) {
        navigate(action.route);
        return;
      }
      if (action.id === "view-config") {
        void openConfigPreview(action.highlightLine, action.highlightFieldPath);
        return;
      }
      if (action.id === "open-config-dir") {
        const res = await doctor.openConfigDir();
        if (prevProfileRef.current === actionProfile) {
          setFeedback({ tone: res.ok ? "ok" : "err", message: redactDiagnosticText(res.message) });
        }
        return;
      }
      if (action.id === "open-home-dir") {
        const res = await doctor.openHomeDir();
        if (prevProfileRef.current === actionProfile) {
          setFeedback({ tone: res.ok ? "ok" : "err", message: redactDiagnosticText(res.message) });
        }
        return;
      }
      if (action.id === "reset-proxy-system") {
        const res = await doctor.resetProxyToSystem();
        if (prevProfileRef.current === actionProfile) {
          setFeedback({ tone: res.ok ? "ok" : "err", message: redactDiagnosticText(res.message) });
        }
        return;
      }
      if (action.id === "restart-proxy-gateway") {
        const res = await doctor.restartProxyGateway();
        if (prevProfileRef.current === actionProfile) {
          setFeedback({ tone: res.ok ? "ok" : "err", message: redactDiagnosticText(res.message) });
        }
        return;
      }
      if (action.id === "restart-gateway") {
        void doctor.gatewayRestart.restart();
      }
    },
    [doctor, navigate, openConfigPreview],
  );

  const busyActionId = doctor.gatewayRestart.busy
    ? "restart-gateway"
    : doctor.busyProxyAction ?? null;

  const canOpenLocalDir = runtime.platform !== "web" && !runtime.isRemote();

  return (
    <div className={s.root} data-testid="community-doctor" data-tour="health-doctor-panel">
      <DoctorHero
        model={model}
        activeProfile={doctor.activeProfile}
        coreVersion={doctor.coreVersion}
        lastCheckedAt={doctor.lastCheckedAt}
        lastElapsedMs={doctor.lastElapsedMs}
        wasCancelled={doctor.wasCancelled}
        copied={copied}
        onRunScan={handleRunScan}
        onCancelScan={handleCancelScan}
        onCopySummary={() => void handleCopySummary()}
        onPreviewSummary={openDiagnosticsPreview}
      />

      {feedback && (
        <div
          className={s.feedbackBar}
          data-tone={feedback.tone}
          role="status"
          aria-live="polite"
          data-testid="doctor-feedback-bar"
        >
          <span className={s.feedbackMain}>{feedback.message}</span>
          <div className={s.feedbackActions}>
            {feedback.showPreviewAction && (
              <Button type="button" variant="outline" size="xs" onClick={openDiagnosticsPreview}>
                查看内容
              </Button>
            )}
            <Button type="button" variant="ghost" size="xs" onClick={() => setFeedback(null)}>
              收起
            </Button>
          </div>
        </div>
      )}

      {!model.isScanning && model.issueCount > 0 && (
        <div className={s.filterBar} data-testid="doctor-filter-bar">
          <div className={s.filterLeft}>
            <SegmentedControl<FilterMode>
              ariaLabel="检查项筛选"
              size="sm"
              value={filterMode}
              onValueChange={setFilterMode}
              options={[
                { value: "all", label: `全部检查项（${model.counts.total}）` },
                { value: "issues", label: `仅看异常与需关注（${model.issueCount}）` },
              ]}
            />
          </div>
          <div className={s.filterRight}>
            <button
              type="button"
              className={s.textLinkBtn}
              data-testid="doctor-toggle-expand-all"
              onClick={handleToggleExpandAll}
            >
              {allExpanded ? "仅展开问题项" : "展开全部详情"}
            </button>
          </div>
        </div>
      )}

      <div className={s.groupsStack}>
        {model.groups.map((group) => {
          const groupChecks = model.checks.filter((c) => c.group === group.id);
          const visibleChecks =
            filterMode === "issues"
              ? groupChecks.filter((c) => c.status === "err" || c.status === "warn")
              : groupChecks;

          if (visibleChecks.length === 0) return null;

          const gErr = groupChecks.filter((c) => c.status === "err").length;
          const gWarn = groupChecks.filter((c) => c.status === "warn").length;
          const gScan = groupChecks.filter((c) => c.status === "scanning").length;
          const gPend = groupChecks.filter((c) => c.status === "pending").length;
          const gOk = groupChecks.filter((c) => c.status === "ok").length;

          const gTone =
            gErr > 0
              ? "err"
              : gWarn > 0
                ? "warn"
                : gScan > 0
                  ? "info"
                  : gPend === groupChecks.length
                    ? "neutral"
                    : "ok";

          let gBadgeText = `${gOk} / ${groupChecks.length} 正常`;
          if (gErr > 0 && gWarn > 0) gBadgeText = `${gErr} 异常 · ${gWarn} 需关注`;
          else if (gErr > 0) gBadgeText = `${gErr} 项异常`;
          else if (gWarn > 0) gBadgeText = `${gWarn} 项需关注`;
          else if (gScan > 0) gBadgeText = "正在检测";
          else if (gPend === groupChecks.length) gBadgeText = "等待检测";

          const fullItems: DoctorCheckItem[] = [];
          const compactItems: DoctorCheckItem[] = [];
          for (const check of visibleChecks) {
            if (
              isExpanded(check) ||
              check.status === "err" ||
              check.status === "warn" ||
              check.status === "scanning"
            ) {
              fullItems.push(check);
            } else {
              compactItems.push(check);
            }
          }

          const hasOddTail = compactItems.length >= 2 && compactItems.length % 2 === 1;

          return (
            <section
              key={group.id}
              className={s.groupCard}
              data-group={group.id}
              data-testid={`doctor-group-${group.id}`}
            >
              <div className={s.groupHead}>
                <div className={s.groupHeadLeft}>
                  <span className={s.groupIcon} data-tone={gTone} aria-hidden="true">
                    {renderGroupIcon(group.id)}
                  </span>
                  <div className={s.groupTitleWrap}>
                    <h3 className={s.groupTitle}>{group.title}</h3>
                    <span className={s.groupSub}>{group.sub}</span>
                  </div>
                </div>
                <div className={s.groupHeadRight}>
                  <span className={s.badge} data-tone={gTone}>
                    <span className={s.badgeDot} />
                    {gBadgeText}
                  </span>
                </div>
              </div>

              <div className={rowStyles.checksList}>
                {fullItems.map((check) => (
                  <DoctorCheckRow
                    key={check.id}
                    check={check}
                    expanded={isExpanded(check)}
                    spanAll={false}
                    busyActionId={busyActionId}
                    onToggle={handleToggleCheck}
                    onAction={(action) => void handleAction(action)}
                    onNavigateRoute={(route) => navigate(route)}
                    onInspectConfigLine={(line, fp) => void openConfigPreview(line, fp)}
                  />
                ))}

                {compactItems.length >= 2 ? (
                  <div className={rowStyles.checksPairGrid}>
                    {compactItems.map((check, idx) => (
                      <DoctorCheckRow
                        key={check.id}
                        check={check}
                        expanded={isExpanded(check)}
                        spanAll={hasOddTail && idx === compactItems.length - 1}
                        busyActionId={busyActionId}
                        onToggle={handleToggleCheck}
                        onAction={(action) => void handleAction(action)}
                        onNavigateRoute={(route) => navigate(route)}
                        onInspectConfigLine={(line, fp) => void openConfigPreview(line, fp)}
                      />
                    ))}
                  </div>
                ) : compactItems.length === 1 ? (
                  <DoctorCheckRow
                    check={compactItems[0]!}
                    expanded={isExpanded(compactItems[0]!)}
                    spanAll={false}
                    busyActionId={busyActionId}
                    onToggle={handleToggleCheck}
                    onAction={(action) => void handleAction(action)}
                    onNavigateRoute={(route) => navigate(route)}
                    onInspectConfigLine={(line, fp) => void openConfigPreview(line, fp)}
                  />
                ) : null}
              </div>
            </section>
          );
        })}
      </div>

      <DiagnosticsPreviewModal
        open={diagModalOpen}
        text={diagPreviewText}
        onOpenChange={setDiagModalOpen}
        onCopy={() => {
          void copyTextToClipboard(diagPreviewText).then((ok) => {
            if (ok) {
              setDiagModalOpen(false);
              setFeedback({ tone: "ok", message: "已复制脱敏诊断摘要到剪贴板。" });
            }
          });
        }}
      />

      <ConfigPreviewModal
        open={configModal.open}
        loading={configModal.loading}
        pathLabel={configModal.pathLabel}
        yaml={configModal.yaml}
        error={configModal.error}
        highlightLine={configModal.highlightLine}
        highlightFieldPath={configModal.highlightFieldPath}
        canOpenDir={canOpenLocalDir}
        onOpenChange={(open) => {
          if (!open) configAbortRef.current?.abort();
          setConfigModal((prev) => ({ ...prev, open }));
        }}
        onOpenDir={() => {
          const actionProfile = doctor.activeProfile;
          void doctor.openConfigDir().then((res) => {
            if (prevProfileRef.current === actionProfile) {
              setFeedback({ tone: res.ok ? "ok" : "err", message: redactDiagnosticText(res.message) });
            }
          });
        }}
        onOpenAdvancedConfig={() => {
          setConfigModal((prev) => ({ ...prev, open: false }));
          navigate("/config");
        }}
      />
    </div>
  );
}
