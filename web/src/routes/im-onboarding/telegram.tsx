import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChatEditIcon, ChatSaveIcon, NavExternalIcon, SysFailIcon, SysSuccessIcon, UiEyeIcon, UiEyeOffIcon,
} from "@hermes/icons";
import {
  MessagingPlatformUpdateResponse, MutationOkResponse,
  type EnvVarInfo, type ImRedactedValue, type MessagingPlatformInfo, type MessagingPlatformTestResponse,
} from "@hermes/protocol";
import { SegmentedControl, type SegmentedOption } from "@hermes/shared-ui";
import { Collapsible } from "@/components/ui/collapsible";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import { useEnvVars } from "@/hooks/use-env";
import { useMessagingPlatform, useTestMessagingPlatform } from "@/hooks/use-im-onboarding";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useStatus } from "@/hooks/use-status";
import {
  buildImDiagnosticBundle, buildImDiagnosticPrompt, explainMessagingFailure, explainTelegramFailure,
} from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import {
  getProfileSwitchGeneration, isCurrentProfileGeneration, withProfileQuery,
} from "@/lib/session-profile";
import { deleteJSON, putJSON } from "@/lib/transport";
import { SectionShell } from "../section-shell";
import s from "../im-onboarding.module.css";
import { AccessControlCard } from "./access-control-card";
import { ConnectionDetailsDrawer } from "./connection-details-drawer";
import { TelegramConsoleGuide } from "./console-guides";
import { GatewayKeepaliveCard, GatewayReadyStrip } from "./gateway-keepalive-card";
import { ImHeroBand } from "./im-hero-band";
import { PlatformEnhancementsCard } from "./platform-enhancements-card";
import { ImPlatformTabs } from "./platform-tabs";
import {
  compactList, HomeChannelCard, splitAllowedUsers, textFromError, useGatewayStartControl,
} from "./shared";

type TelegramDmPolicy = "pairing" | "allowlist" | "open";
type NoticeState = { tone: "ok" | "warn" | "error"; text: string };

const TELEGRAM_BOT_TOKEN_RE = /^\d+:[A-Za-z0-9_-]{30,}$/;
const TELEGRAM_PROXY_RE = /^(?:https?|socks5h?):\/\/\S+$/i;
const TELEGRAM_USER_ID_RE = /^\d+$/;

const SETUP_POLICY_OPTIONS: readonly SegmentedOption<TelegramDmPolicy>[] = [
  { value: "pairing", label: "需我批准" },
  { value: "allowlist", label: "仅限名单" },
  { value: "open", label: "所有私聊" },
];
const DM_POLICY_LABELS: Record<TelegramDmPolicy, string> = { pairing: "需我批准", allowlist: "仅限名单", open: "所有私聊" };

function envInfoString(info?: EnvVarInfo): string {
  const passthrough = (info as { value?: unknown } | undefined)?.value;
  if (typeof passthrough === "string" && passthrough.trim()) return passthrough.trim();
  return (info?.redacted_value ?? "").trim();
}

function isEnvTruthy(info?: EnvVarInfo): boolean {
  if (!info?.is_set) return false;
  const raw = envInfoString(info).toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

function normalizeTelegramUserIds(raw: string): { valid: boolean; normalized: string } {
  const parts = splitAllowedUsers(raw);
  if (parts.some((item) => !TELEGRAM_USER_ID_RE.test(item))) return { valid: false, normalized: "" };
  return { valid: true, normalized: compactList(parts) };
}

async function deleteEnvIgnore404(key: string, profile: string): Promise<void> {
  try {
    await deleteJSON(withProfileQuery("/api/env", profile), { key }, MutationOkResponse);
  } catch (error) {
    if (!/^HTTP\s+404\b/i.test(textFromError(error) ?? "")) throw error;
  }
}

async function putEnvVar(key: string, value: string, profile: string): Promise<void> {
  await putJSON(withProfileQuery("/api/env", profile), { key, value }, MutationOkResponse);
}

async function putTelegramPlatform(profile: string, env: Record<string, string>, clearEnv: string[] = []) {
  return putJSON(
    withProfileQuery("/api/messaging/platforms/telegram", profile),
    { enabled: true, env, clear_env: clearEnv },
    MessagingPlatformUpdateResponse,
  );
}

/** 将 Telegram 运行期英文错误翻译为面向终端用户的中文说明。 */
export function localizeTelegramPlatform(
  info?: MessagingPlatformInfo | null,
): MessagingPlatformInfo | null | undefined {
  if (!info || info.state === "connected") return info;
  const problem = explainTelegramFailure(info.error_code, info.error_message);
  return problem ? { ...info, error_message: `${problem.detail}${problem.nextStep}` } : info;
}

export function localizeTelegramTest(
  result: MessagingPlatformTestResponse | undefined,
  info?: MessagingPlatformInfo | null,
): MessagingPlatformTestResponse | undefined {
  if (!result) return result;
  if (result.ok) {
    const rawPosture = (result as { auth_posture?: unknown }).auth_posture;
    const posture = typeof rawPosture === "string" ? rawPosture.trim().toLowerCase() : "";
    if (posture === "deny_all" || /no users are authorized/i.test(result.message)) {
      return {
        ...result,
        message: "Telegram 已连接，但还没有放行任何用户。请先在下方添加数字用户 ID，或向机器人发消息后在此点击「允许」。",
      };
    }
    const okMessages: Record<string, string> = {
      open: "Telegram 已连接，当前已开放所有私聊，可直接给机器人发消息。",
      allowlist: "Telegram 已连接，名单内用户可直接给机器人发消息。",
      pairing: "Telegram 已连接，已获批用户可直接给机器人发消息。",
    };
    return { ...result, message: okMessages[posture] ?? "Telegram 已连接，可以在 Telegram 中给机器人发消息了。" };
  }
  const problem =
    explainTelegramFailure(info?.error_code, result.message) ??
    explainMessagingFailure("telegram", result.message);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

function NoticeStrip({ notice }: { notice: NoticeState | null }) {
  if (!notice) return null;
  return (
    <div className={s.inlineNotice} data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>
      {notice.tone === "ok" ? <SysSuccessIcon size={16} aria-hidden="true" /> : null}
      {notice.tone === "error" ? <SysFailIcon size={16} aria-hidden="true" /> : null}
      <span>{notice.text}</span>
    </div>
  );
}

export function TelegramRoute() {
  const activeProfile = useActiveProfileName();
  return <TelegramRouteInner key={activeProfile} activeProfile={activeProfile} />;
}

function TelegramRouteInner({ activeProfile }: { activeProfile: string }) {
  const qc = useQueryClient();
  const isRemote = runtime.isRemote();
  const gatewayStart = useGatewayStartControl();
  const statusQuery = useStatus();
  const messagingPlatformQuery = useMessagingPlatform("telegram");
  const testPlatform = useTestMessagingPlatform("telegram");
  const envQuery = useEnvVars(activeProfile);
  const configQuery = useConfig(true, activeProfile);
  const patchConfig = usePatchConfig(activeProfile);
  const createAndSendSession = useCreateAndSendSession();
  const profileDisplay = useProfileDisplayResolver();

  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [botToken, setBotToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [proxyInput, setProxyInput] = useState("");
  const [proxyTouched, setProxyTouched] = useState(false);
  const [setupPolicy, setSetupPolicy] = useState<TelegramDmPolicy>("pairing");
  const [setupAllowedUsers, setSetupAllowedUsers] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<TelegramDmPolicy | null>(null);
  const [allowedUsersDraft, setAllowedUsersDraft] = useState<string | null>(null);
  const [mentionDraft, setMentionDraft] = useState<boolean | null>(null);
  const [savingCredentials, setSavingCredentials] = useState(false);
  const [credentialFeedback, setCredentialFeedback] = useState<NoticeState | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyFeedback, setPolicyFeedback] = useState<NoticeState | null>(null);
  const [savingMention, setSavingMention] = useState(false);
  const [mentionFeedback, setMentionFeedback] = useState<NoticeState | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);

  const displayProfile = profileDisplay.format(activeProfile);
  const rawPlatform = messagingPlatformQuery.data;
  const platformInfo = localizeTelegramPlatform(rawPlatform);
  const tokenField = rawPlatform?.env_vars?.find((item) => item.key === "TELEGRAM_BOT_TOKEN");
  const allowedField = rawPlatform?.env_vars?.find((item) => item.key === "TELEGRAM_ALLOWED_USERS");
  const savedTokenSet = Boolean(tokenField?.is_set || rawPlatform?.configured);
  const savedTokenPreview = tokenField?.redacted_value?.trim() || (savedTokenSet ? "已保存（已隐藏）" : "未设置");
  const savedAllowedUsers = typeof allowedField?.value === "string" ? allowedField.value.trim() : "";

  const envMap = envQuery.data ?? {};
  const proxyEnv = envMap.TELEGRAM_PROXY;
  const savedProxySet = Boolean(proxyEnv?.is_set);
  const savedProxyPlain = savedProxySet && !proxyEnv?.is_password ? envInfoString(proxyEnv) : "";
  const savedProxyPreview = savedProxySet
    ? proxyEnv?.redacted_value?.trim() || savedProxyPlain || "已设置专属代理"
    : "沿用全局网络代理";

  const savedAllowAll = isEnvTruthy(envMap.TELEGRAM_ALLOW_ALL_USERS);
  const configExtra = (
    configQuery.data?.platforms as Record<string, Record<string, unknown> | undefined> | undefined
  )?.telegram?.extra as Record<string, unknown> | undefined;

  const savedDmPolicy: TelegramDmPolicy = (() => {
    if (savedAllowAll) return "open";
    const configured = typeof configExtra?.dm_policy === "string" ? configExtra.dm_policy.trim().toLowerCase() : "";
    if (configured === "open" || configured === "pairing") return configured;
    if (configured === "allowlist" || savedAllowedUsers.length > 0) return "allowlist";
    return "pairing";
  })();

  const savedRequireMention =
    typeof configExtra?.require_mention === "boolean"
      ? configExtra.require_mention
      : isEnvTruthy(envMap.TELEGRAM_REQUIRE_MENTION);

  const effectiveProxyInput = proxyTouched ? proxyInput : savedProxyPlain;
  const effectiveDmPolicy = policyDraft ?? savedDmPolicy;
  const effectiveAllowedUsers = allowedUsersDraft ?? savedAllowedUsers;
  const effectiveRequireMention = mentionDraft ?? savedRequireMention;

  const hasSavedCredentials = savedTokenSet || justSaved;
  const explicitlyDisabled =
    rawPlatform?.state === "disabled" ||
    (rawPlatform?.configured === true && rawPlatform?.enabled === false && rawPlatform?.state !== "connected");
  const connectedView = hasSavedCredentials && !explicitlyDisabled;

  const problem =
    rawPlatform && rawPlatform.state !== "connected" && (rawPlatform.error_code || rawPlatform.error_message)
      ? explainTelegramFailure(rawPlatform.error_code, rawPlatform.error_message)
      : null;
  const testResult = localizeTelegramTest(testPlatform.data, rawPlatform);
  const policyDirty =
    (policyDraft !== null && policyDraft !== savedDmPolicy) ||
    (allowedUsersDraft !== null && allowedUsersDraft.trim() !== savedAllowedUsers);

  const invalidateTelegramQueries = (profile: string) => {
    for (const key of [
      ["messaging-platforms", profile], ["messaging-platforms"], ["env", profile], ["env"],
      ["config", profile], ["status", profile], ["status"], ["messaging-channels"], ["pairing", profile],
    ]) {
      void qc.invalidateQueries({ queryKey: key });
    }
  };

  const runProfileScoped = async (
    setBusy: (v: boolean) => void,
    setFeedback: (n: NoticeState | null) => void,
    fallbackError: string,
    task: (originProfile: string, stillCurrent: () => boolean) => Promise<NoticeState | null>,
    onError?: () => void,
  ) => {
    const originProfile = activeProfile;
    const originGen = getProfileSwitchGeneration();
    const stillCurrent = () => isCurrentProfileGeneration(originGen) && mountedRef.current;
    setBusy(true);
    try {
      const notice = await task(originProfile, stillCurrent);
      if (stillCurrent() && notice) setFeedback(notice);
    } catch (error) {
      if (!stillCurrent()) return;
      onError?.();
      setFeedback({ tone: "error", text: textFromError(error) ?? fallbackError });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSaveCredentials = async () => {
    if (isRemote || savingCredentials) return;
    setCredentialFeedback(null);
    testPlatform.reset();

    const trimmedToken = botToken.trim();
    const trimmedProxy = effectiveProxyInput.trim();
    if (!savedTokenSet && !trimmedToken) return setCredentialFeedback({ tone: "error", text: "请先粘贴从 @BotFather 获取的 Bot Token。" });
    if (trimmedToken && !TELEGRAM_BOT_TOKEN_RE.test(trimmedToken)) {
      return setCredentialFeedback({ tone: "error", text: "Bot Token 格式不正确，请粘贴从 @BotFather 复制的完整令牌（形如 123456789:ABC...）。" });
    }
    if (proxyTouched && trimmedProxy && !TELEGRAM_PROXY_RE.test(trimmedProxy)) {
      return setCredentialFeedback({ tone: "error", text: "专属代理格式不正确，请以 http://、https:// 或 socks5:// 开头。" });
    }
    let normalizedSetupUsers = "";
    if (!connectedView && setupPolicy === "allowlist") {
      const parsed = normalizeTelegramUserIds(setupAllowedUsers);
      if (!parsed.valid || !parsed.normalized) {
        return setCredentialFeedback({ tone: "error", text: "仅限名单模式下请填写至少一个纯数字 Telegram 用户 ID，多个用英文逗号分隔。" });
      }
      normalizedSetupUsers = parsed.normalized;
    }

    await runProfileScoped(
      setSavingCredentials,
      setCredentialFeedback,
      "保存 Telegram 配置失败，请稍后重试。",
      async (originProfile, stillCurrent) => {
        // TELEGRAM_PROXY / TELEGRAM_ALLOW_ALL_USERS 属于 Core 隐藏环境变量，走 /api/env 避免 PUT platform 400
        if (proxyTouched) {
          if (trimmedProxy) await putEnvVar("TELEGRAM_PROXY", trimmedProxy, originProfile);
          else if (savedProxySet) await deleteEnvIgnore404("TELEGRAM_PROXY", originProfile);
        }
        if (!connectedView) {
          if (setupPolicy === "open") await putEnvVar("TELEGRAM_ALLOW_ALL_USERS", "true", originProfile);
          else if (savedAllowAll) await deleteEnvIgnore404("TELEGRAM_ALLOW_ALL_USERS", originProfile);
          await patchConfig.mutateAsync({ platforms: { telegram: { extra: { dm_policy: setupPolicy } } } });
        }
        if (!stillCurrent()) return null;

        const envPayload: Record<string, string> = {};
        if (trimmedToken) envPayload.TELEGRAM_BOT_TOKEN = trimmedToken;
        if (!connectedView && setupPolicy === "allowlist" && normalizedSetupUsers) {
          envPayload.TELEGRAM_ALLOWED_USERS = normalizedSetupUsers;
        }
        const updateRes = await putTelegramPlatform(originProfile, envPayload);
        if (!stillCurrent()) return null;

        setBotToken("");
        setProxyTouched(false);
        setJustSaved(true);
        setEditOpen(false);
        invalidateTelegramQueries(originProfile);
        const hot = Boolean(updateRes.hot_served || updateRes.live?.applied);
        return {
          tone: hot ? "ok" : "warn",
          text: hot ? "Telegram 配置已保存并启用，新配置已生效。" : "Telegram 配置已保存，请启动或重启网关使配置生效。",
        };
      },
    );
  };

  const handleClearProxy = async () => {
    if (isRemote || savingCredentials || !savedProxySet) return;
    setCredentialFeedback(null);
    await runProfileScoped(
      setSavingCredentials,
      setCredentialFeedback,
      "清除专属代理失败，请稍后重试。",
      async (originProfile, stillCurrent) => {
        await deleteEnvIgnore404("TELEGRAM_PROXY", originProfile);
        if (hasSavedCredentials && !explicitlyDisabled) await putTelegramPlatform(originProfile, {});
        if (!stillCurrent()) return null;
        setProxyInput("");
        setProxyTouched(false);
        invalidateTelegramQueries(originProfile);
        return { tone: "ok", text: "已清除专属代理，将沿用全局网络代理设置。" };
      },
    );
  };

  const handleSavePolicy = async () => {
    if (isRemote || savingPolicy) return;
    setPolicyFeedback(null);
    const parsed = normalizeTelegramUserIds(effectiveAllowedUsers);
    if (!parsed.valid) return setPolicyFeedback({ tone: "error", text: "Telegram 允许用户仅支持纯数字用户 ID，多个用英文逗号分隔。" });
    if (effectiveDmPolicy === "allowlist" && !parsed.normalized) {
      return setPolicyFeedback({ tone: "error", text: "仅限名单模式下请至少填写一个 Telegram 数字用户 ID。" });
    }

    await runProfileScoped(
      setSavingPolicy,
      setPolicyFeedback,
      "保存私聊访问策略失败，请稍后重试。",
      async (originProfile, stillCurrent) => {
        if (effectiveDmPolicy === "open") await putEnvVar("TELEGRAM_ALLOW_ALL_USERS", "true", originProfile);
        else if (savedAllowAll) await deleteEnvIgnore404("TELEGRAM_ALLOW_ALL_USERS", originProfile);
        await patchConfig.mutateAsync({ platforms: { telegram: { extra: { dm_policy: effectiveDmPolicy } } } });

        const envPayload: Record<string, string> = {};
        const clearEnv: string[] = [];
        if (allowedUsersDraft !== null) {
          if (parsed.normalized) envPayload.TELEGRAM_ALLOWED_USERS = parsed.normalized;
          else if (savedAllowedUsers) clearEnv.push("TELEGRAM_ALLOWED_USERS");
        }
        const updateRes = await putTelegramPlatform(originProfile, envPayload, clearEnv);
        if (!stillCurrent()) return null;
        setPolicyDraft(null);
        setAllowedUsersDraft(null);
        invalidateTelegramQueries(originProfile);
        const hot = Boolean(updateRes.hot_served || updateRes.live?.applied);
        return {
          tone: hot ? "ok" : "warn",
          text: hot ? "私聊访问策略已保存并生效。" : "私聊访问策略已保存，重启网关后生效。",
        };
      },
    );
  };

  const handleToggleRequireMention = async (checked: boolean) => {
    if (isRemote || savingMention) return;
    setMentionDraft(checked);
    setMentionFeedback(null);
    await runProfileScoped(
      setSavingMention,
      setMentionFeedback,
      "保存群聊触发设置失败，请稍后重试。",
      async (originProfile, stillCurrent) => {
        await putEnvVar("TELEGRAM_REQUIRE_MENTION", checked ? "true" : "false", originProfile);
        await patchConfig.mutateAsync({
          platforms: { telegram: { extra: { require_mention: checked, group_policy: checked ? "allowlist" : "open" } } },
        });
        const updateRes = await putTelegramPlatform(originProfile, {});
        if (!stillCurrent()) return null;
        setMentionDraft(null);
        invalidateTelegramQueries(originProfile);
        const hot = Boolean(updateRes.hot_served || updateRes.live?.applied);
        return {
          tone: hot ? "ok" : "warn",
          text: hot ? "群聊触发设置已保存并生效。" : "群聊触发设置已保存，重启网关后生效。",
        };
      },
      () => setMentionDraft(null),
    );
  };

  const handleDisconnected = () => {
    const originProfile = activeProfile;
    setBotToken("");
    setProxyInput("");
    setProxyTouched(false);
    setPolicyDraft(null);
    setAllowedUsersDraft(null);
    setMentionDraft(null);
    setJustSaved(false);
    setEditOpen(false);
    setCredentialFeedback(null);
    setPolicyFeedback(null);
    setMentionFeedback(null);
    testPlatform.reset();

    const hiddenKeys = [
      savedProxySet && "TELEGRAM_PROXY",
      savedAllowAll && "TELEGRAM_ALLOW_ALL_USERS",
      envMap.TELEGRAM_REQUIRE_MENTION?.is_set && "TELEGRAM_REQUIRE_MENTION",
    ].filter((key): key is string => Boolean(key));
    if (hiddenKeys.length > 0) {
      void Promise.all(hiddenKeys.map((key) => deleteEnvIgnore404(key, originProfile).catch(() => undefined)))
        .finally(() => invalidateTelegramQueries(originProfile));
    }
  };

  const configuredSummary: Record<string, ImRedactedValue> = {
    TELEGRAM_BOT_TOKEN: { isSet: savedTokenSet, redactedValue: savedTokenPreview },
    TELEGRAM_ALLOWED_USERS: { isSet: Boolean(savedAllowedUsers), redactedValue: savedAllowedUsers || "未设置", value: savedAllowedUsers || undefined },
    TELEGRAM_ALLOW_ALL_USERS: { isSet: savedAllowAll, redactedValue: savedAllowAll ? "true" : "false" },
    TELEGRAM_PROXY: { isSet: savedProxySet, redactedValue: savedProxyPreview },
    TELEGRAM_REQUIRE_MENTION: { isSet: savedRequireMention, redactedValue: savedRequireMention ? "true" : "false" },
  };

  const diagnosticBundle = buildImDiagnosticBundle({
    platform: "telegram",
    currentProfile: activeProfile,
    statusData: statusQuery.data,
    platformInfo: rawPlatform,
    configured: configuredSummary,
    testResult: testPlatform.data,
    testError: testPlatform.error,
  });

  const askHermesToDiagnose = async () => {
    setDiagnosticError(null);
    setDiagnosticPending(true);
    try {
      await createAndSendSession(
        { text: buildImDiagnosticPrompt(diagnosticBundle), attachments: [] },
        { updateAttachment: () => undefined },
      );
    } catch (error) {
      setDiagnosticError(textFromError(error) ?? "未能打开排查对话，请稍后再试。");
    } finally {
      setDiagnosticPending(false);
    }
  };

  const renderCredentialsForm = (idPrefix: string) => (
    <div className={s.anchorBlock}>
      <div className={s.field}>
        <label className={s.fieldLabel} htmlFor={`${idPrefix}-telegram-bot-token`}>
          <b>Bot Token（必填）</b>
          <small>从 @BotFather 获取的机器人令牌，仅保存在当前档案中。</small>
        </label>
        <div className={s.fieldControl}>
          <div className={s.inputWithAction}>
            <input
              id={`${idPrefix}-telegram-bot-token`}
              type={showToken ? "text" : "password"}
              value={botToken}
              disabled={isRemote || savingCredentials}
              onChange={(event) => {
                setBotToken(event.target.value);
                if (credentialFeedback?.tone === "error") setCredentialFeedback(null);
              }}
              placeholder={savedTokenSet ? `已保存 ${savedTokenPreview}（留空保持不变）` : "粘贴从 @BotFather 获取的 Bot Token"}
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className={s.btn}
              aria-label={showToken ? "隐藏 Bot Token" : "显示 Bot Token"}
              onClick={() => setShowToken((prev) => !prev)}
            >
              {showToken ? <UiEyeOffIcon size={12} aria-hidden="true" /> : <UiEyeIcon size={12} aria-hidden="true" />}
              <span>{showToken ? "隐藏" : "显示"}</span>
            </button>
          </div>
        </div>
      </div>

      <div className={s.field}>
        <label className={s.fieldLabel} htmlFor={`${idPrefix}-telegram-proxy`}>
          <b>专属代理（选填）</b>
          <small>留空默认沿用「网络代理」全局设置，支持 http/https/socks5。</small>
        </label>
        <div className={s.fieldControl}>
          <div className={s.inputWithAction}>
            <input
              id={`${idPrefix}-telegram-proxy`}
              type="text"
              value={effectiveProxyInput}
              disabled={isRemote || savingCredentials}
              onChange={(event) => {
                setProxyInput(event.target.value);
                setProxyTouched(true);
                if (credentialFeedback?.tone === "error") setCredentialFeedback(null);
              }}
              placeholder={
                savedProxySet && !savedProxyPlain
                  ? "已设置专属代理（留空保持不变，右侧可清除）"
                  : "留空默认沿用「网络代理」全局设置，支持 http/https/socks5"
              }
              autoComplete="off"
              spellCheck={false}
            />
            {savedProxySet ? (
              <button
                type="button"
                className={s.btn}
                disabled={isRemote || savingCredentials}
                onClick={() => void handleClearProxy()}
              >
                清除专属代理
              </button>
            ) : null}
          </div>
          <div className={s.fieldSubRow}>
            <span className={s.scopeNote}>
              {savedProxySet ? `当前已配置：${savedProxyPreview}` : "未配置专属代理时将自动沿用全局代理。"}
            </span>
            <Link className={s.linkText} to="/connection#network-proxy">
              <span>前往网络代理设置</span>
              <NavExternalIcon size={12} aria-hidden="true" />
            </Link>
          </div>
        </div>
      </div>

      {!connectedView ? (
        <div className={s.inlinePolicyRow}>
          <span className={s.inlinePolicyLabel}>接入后谁可以私聊</span>
          <SegmentedControl
            ariaLabel="接入后谁可以私聊"
            size="sm"
            value={setupPolicy}
            options={SETUP_POLICY_OPTIONS}
            onValueChange={(next) => { if (!isRemote) setSetupPolicy(next); }}
          />
        </div>
      ) : null}

      {!connectedView && setupPolicy === "allowlist" ? (
        <div className={s.field}>
          <label className={s.fieldLabel} htmlFor={`${idPrefix}-telegram-setup-allowed-users`}>
            <b>允许的 Telegram 用户 ID</b>
            <small>填写纯数字用户 ID，多个用英文逗号分隔。</small>
          </label>
          <div className={s.fieldControl}>
            <input
              id={`${idPrefix}-telegram-setup-allowed-users`}
              type="text"
              value={setupAllowedUsers}
              disabled={isRemote || savingCredentials}
              onChange={(event) => setSetupAllowedUsers(event.target.value)}
              placeholder="例如 123456789,987654321"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </div>
      ) : null}

      {!connectedView && setupPolicy === "open" ? (
        <div className={s.errorBox} role="alert">
          <SysFailIcon size={16} aria-hidden="true" />
          <div>
            <b>已选择开放所有私聊</b>
            <span>任何找到该机器人的 Telegram 账号都能直接对话，不建议长期开放。</span>
          </div>
        </div>
      ) : null}

      <div className={s.sectionActions}>
        <button
          type="button"
          className={`${s.btn} ${s.primary}`}
          disabled={isRemote || savingCredentials}
          onClick={() => void handleSaveCredentials()}
        >
          <ChatSaveIcon size={16} aria-hidden="true" />
          <span>{savingCredentials ? "正在保存…" : connectedView ? "保存并更新配置" : "保存并启用"}</span>
        </button>
      </div>

      <NoticeStrip notice={credentialFeedback} />
    </div>
  );

  return (
    <SectionShell
      title="消息接入"
      sub="在聊天工具中随时与 Hermes 对话"
      tabs={<ImPlatformTabs active="telegram" profileLabel={displayProfile} />}
    >
      <div className={s.wrap}>
        <main className={s.mainCol}>
          <ImHeroBand
            platform="telegram"
            connectedView={connectedView}
            subtitle={
              connectedView
                ? `Telegram Bot · 长轮询出站连接 · Token ${savedTokenPreview}`
                : "粘贴从 @BotFather 获取的 Bot Token 即可接入，无需公网域名或回调地址。"
            }
            setupSteps={["填写 Bot Token", "验证并对话"]}
            setupActiveStep={savedTokenSet ? 2 : 1}
            platformInfo={platformInfo}
            statusData={statusQuery.data}
            hasSavedCredentials={hasSavedCredentials}
            problem={problem}
            testResult={testResult}
            testError={testPlatform.error}
            testPending={testPlatform.isPending}
            onTest={() => testPlatform.mutate()}
            secondaryAction={
              connectedView ? (
                <button
                  type="button"
                  className={editOpen ? `${s.btn} ${s.btnActive}` : s.btn}
                  disabled={isRemote}
                  aria-expanded={editOpen}
                  onClick={() => setEditOpen((prev) => !prev)}
                >
                  <ChatEditIcon size={12} aria-hidden="true" />
                  <span>{editOpen ? "收起凭据设置" : "修改凭据与代理"}</span>
                </button>
              ) : null
            }
            gatewayStart={gatewayStart}
          />

          {!connectedView ? (
            <>
              <section className={s.card} aria-label="Telegram 接入配置">
                <div className={s.cardHead}>
                  <div className={s.cardHeadCopy}>
                    <h2 className={s.cardTitle}>粘贴 Bot Token 接入 Telegram</h2>
                    <p className={s.cardSub}>
                      支持私聊、群组与话题讨论；如需代理访问，可留空沿用全局网络代理或单独填写专属代理。
                    </p>
                  </div>
                </div>
                {renderCredentialsForm("setup")}
              </section>
              <TelegramConsoleGuide />
              <GatewayReadyStrip platform="telegram" gatewayRunning={statusQuery.data?.gateway_running} />
              {hasSavedCredentials || Boolean(problem) ? (
                <ConnectionDetailsDrawer
                  platform="telegram"
                  platformLabel="Telegram"
                  summaryLabel="连接详情、排障日志与清除旧凭证"
                  summaryRows={[
                    { label: "Bot Token", value: savedTokenPreview },
                    { label: "网络代理", value: savedProxyPreview },
                    { label: "连接方式", value: "出站长轮询" },
                  ]}
                  diagnosticBundle={diagnosticBundle}
                  onAskHermes={askHermesToDiagnose}
                  askingHermes={diagnosticPending}
                  askError={diagnosticError}
                  platformInfo={rawPlatform}
                  hasSavedCredentials={hasSavedCredentials}
                  onDisconnected={handleDisconnected}
                />
              ) : null}
            </>
          ) : (
            <>
              <Collapsible open={editOpen}>
                <section className={s.card} aria-label="修改 Telegram 凭据与代理">
                  <div className={s.cardHead}>
                    <div className={s.cardHeadCopy}>
                      <h2 className={s.cardTitle}>更新 Bot Token 或专属代理</h2>
                      <p className={s.cardSub}>
                        留空 Bot Token 可仅修改代理设置；保存后将同步到当前档案「{displayProfile}」。
                      </p>
                    </div>
                  </div>
                  {renderCredentialsForm("edit")}
                </section>
              </Collapsible>

              <GatewayKeepaliveCard platform="telegram" />

              <div className={s.twoColRow}>
                <HomeChannelCard platform="telegram" platformLabel="Telegram" />
                <AccessControlCard
                  platform="telegram"
                  editablePolicy={{
                    value: effectiveDmPolicy,
                    onChange: (next) => { setPolicyDraft(next); setPolicyFeedback(null); },
                    dirty: policyDirty,
                    canSave:
                      effectiveDmPolicy !== "allowlist" ||
                      normalizeTelegramUserIds(effectiveAllowedUsers).normalized.length > 0,
                    busy: savingPolicy,
                    saveLabel: savingPolicy ? "保存中…" : "保存访问设置",
                    onSave: () => void handleSavePolicy(),
                    onReset: () => { setPolicyDraft(null); setAllowedUsersDraft(null); setPolicyFeedback(null); },
                    allowlistSummary: savedAllowedUsers ? `白名单（${savedAllowedUsers}）` : null,
                    allowedUsersInput: effectiveAllowedUsers,
                    onAllowedUsersChange: (next) => { setAllowedUsersDraft(next); setPolicyFeedback(null); },
                    allowlistPlaceholder: "123456789,987654321",
                    allowlistHint: "输入纯数字 Telegram 用户 ID，多个用英文逗号分隔；留空并保存可清空名单。",
                  }}
                  groupChat={{
                    supported: true,
                    enabled: effectiveRequireMention,
                    disabled: isRemote || savingMention,
                    onToggle: (checked) => void handleToggleRequireMention(checked),
                    title: "群聊仅在 @机器人 时回复",
                    ariaLabel: "群聊仅在 @机器人 时回复",
                    description: "开启后在群组中仅响应 @机器人 或回复机器人的消息，避免打扰日常群聊。",
                    feedback: <NoticeStrip notice={mentionFeedback} />,
                  }}
                  footerFeedback={<NoticeStrip notice={policyFeedback} />}
                />
              </div>

              <PlatformEnhancementsCard platform="telegram" gatewayStart={gatewayStart} />

              <ConnectionDetailsDrawer
                platform="telegram"
                platformLabel="Telegram"
                summaryLabel="连接详情、凭据与代理设置、@BotFather 指引与排障日志"
                open={detailsOpen}
                onOpenChange={setDetailsOpen}
                summaryRows={[
                  { label: "Bot Token", value: savedTokenPreview },
                  { label: "网络代理", value: savedProxyPreview },
                  { label: "私聊策略", value: DM_POLICY_LABELS[savedDmPolicy] },
                  { label: "群聊模式", value: savedRequireMention ? "仅 @机器人 触发" : "已放行成员直接对话" },
                  { label: "连接方式", value: "出站长轮询" },
                ]}
                manualSection={renderCredentialsForm("drawer")}
                consoleSection={<TelegramConsoleGuide />}
                diagnosticBundle={diagnosticBundle}
                onAskHermes={askHermesToDiagnose}
                askingHermes={diagnosticPending}
                askError={diagnosticError}
                platformInfo={rawPlatform}
                hasSavedCredentials={hasSavedCredentials}
                onDisconnected={handleDisconnected}
              />
            </>
          )}
        </main>
      </div>
    </SectionShell>
  );
}
