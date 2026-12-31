import { useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  MessagingPlatformUpdateResponse,
  MutationOkResponse,
  type ImRedactedValue,
  type MessagingPlatformInfo,
  type MessagingPlatformTestResponse,
} from "@hermes/protocol";
import type { SegmentedOption } from "@hermes/shared-ui";
import { buildConfigUpdateRequest, useConfig } from "@/hooks/use-config";
import { useCreateAndSendSession } from "@/hooks/use-create-and-send-session";
import { useEnvVars } from "@/hooks/use-env";
import { useMessagingPlatform, useTestMessagingPlatform } from "@/hooks/use-im-onboarding";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { useStatus } from "@/hooks/use-status";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  explainTelegramFailure,
} from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import { isHttpStatus } from "@/lib/http-error";
import { withProfileQuery } from "@/lib/session-profile";
import { deleteJSON, putJSON } from "@/lib/transport";
import {
  assertWriteFence,
  captureWriteFence,
  getHomeChannelConnectionScope,
  isFenceAbortError,
  isWriteFenceValid,
  makeStaleAbortError,
  pinNativeWritePath,
  verifyFenceBeforeWrite,
  type HomeChannelWriteFence,
} from "@/lib/write-fence";
import {
  compactList,
  splitAllowedUsers,
  textFromError,
  useGatewayStartControl,
} from "./shared";

export type TelegramDmPolicy = "pairing" | "allowlist" | "open";
export type TelegramNoticeState = { tone: "ok" | "warn" | "error"; text: string };

const TELEGRAM_BOT_TOKEN_RE = /^\d+:[A-Za-z0-9_-]{30,}$/;
const TELEGRAM_PROXY_RE = /^(?:https?|socks5h?):\/\/\S+$/i;
const TELEGRAM_USER_ID_RE = /^\d+$/;
const REDACTED_SENTINEL_WRAP_RE = /^«redacted:(.*)»$/;
const REDACTED_MASK_RE = /^(?:\*{2,}|.{4}\.\.\..{4})$/;
const REMOTE_TELEGRAM_WRITE_BLOCKED_MSG = "远程模式下不支持从桌面端修改 Telegram 配置。";
const makeRemoteTelegramError = () => new Error(REMOTE_TELEGRAM_WRITE_BLOCKED_MSG);

export const SETUP_POLICY_OPTIONS: readonly SegmentedOption<TelegramDmPolicy>[] = [
  { value: "pairing", label: "需我批准" },
  { value: "allowlist", label: "仅限名单" },
  { value: "open", label: "所有私聊" },
];

export const DM_POLICY_LABELS: Record<TelegramDmPolicy, string> = {
  pairing: "需我批准",
  allowlist: "仅限名单",
  open: "所有私聊",
};

export function isRedactedPreviewValue(raw?: string | null): boolean {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return false;
  return trimmed.startsWith("«redacted") || trimmed === "***" || REDACTED_MASK_RE.test(trimmed);
}

export function formatRedactedPreview(
  raw: string | null | undefined,
  fallback: string,
): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return fallback;
  const match = REDACTED_SENTINEL_WRAP_RE.exec(trimmed);
  const inner = (match ? match[1] : trimmed).trim();
  if (!inner || inner === "***") return fallback;
  return inner;
}

export function normalizeTelegramUserIds(raw: string): { valid: boolean; normalized: string } {
  const parts = splitAllowedUsers(raw);
  if (parts.some((item) => !TELEGRAM_USER_ID_RE.test(item))) return { valid: false, normalized: "" };
  return { valid: true, normalized: compactList(parts) };
}

async function putEnvVarFenced(
  key: string,
  value: string,
  profile: string,
  fence: HomeChannelWriteFence,
): Promise<void> {
  await verifyFenceBeforeWrite(fence, makeRemoteTelegramError);
  try {
    await putJSON(
      pinNativeWritePath(fence, withProfileQuery("/api/env", profile)),
      { key, value },
      MutationOkResponse,
    );
  } catch (error) {
    if (isFenceAbortError(error)) throw makeStaleAbortError();
    throw error;
  }
}

async function deleteEnvIgnore404Fenced(
  key: string,
  profile: string,
  fence: HomeChannelWriteFence,
): Promise<void> {
  await verifyFenceBeforeWrite(fence, makeRemoteTelegramError);
  try {
    await deleteJSON(
      pinNativeWritePath(fence, withProfileQuery("/api/env", profile)),
      { key },
      MutationOkResponse,
    );
  } catch (error) {
    if (isFenceAbortError(error)) throw makeStaleAbortError();
    if (!isHttpStatus(error, 404)) throw error;
  }
}

async function patchConfigFenced(
  patch: Record<string, unknown>,
  profile: string,
  fence: HomeChannelWriteFence,
): Promise<void> {
  await verifyFenceBeforeWrite(fence, makeRemoteTelegramError);
  try {
    await putJSON(
      pinNativeWritePath(fence, withProfileQuery("/api/config", profile)),
      buildConfigUpdateRequest(patch),
      MutationOkResponse,
    );
  } catch (error) {
    if (isFenceAbortError(error)) throw makeStaleAbortError();
    throw error;
  }
}

async function putTelegramPlatformFenced(
  profile: string,
  env: Record<string, string>,
  clearEnv: string[],
  fence: HomeChannelWriteFence,
) {
  await verifyFenceBeforeWrite(fence, makeRemoteTelegramError);
  try {
    return await putJSON(
      pinNativeWritePath(fence, withProfileQuery("/api/messaging/platforms/telegram", profile)),
      { enabled: true, env, clear_env: clearEnv },
      MessagingPlatformUpdateResponse,
    );
  } catch (error) {
    if (isFenceAbortError(error)) throw makeStaleAbortError();
    throw error;
  }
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
        message:
          "Telegram 已连接，但还没有放行任何用户。请先在下方添加数字用户 ID，或向机器人发消息后在此点击「允许」。",
      };
    }
    const okMessages: Record<string, string> = {
      open: "Telegram 已连接，当前已开放所有私聊，可直接给机器人发消息。",
      allowlist: "Telegram 已连接，名单内用户可直接给机器人发消息。",
      pairing: "Telegram 已连接，已获批用户可直接给机器人发消息。",
    };
    return {
      ...result,
      message: okMessages[posture] ?? "Telegram 已连接，可以在 Telegram 中给机器人发消息了。",
    };
  }
  const raw = result.message?.trim() ?? "";
  if (result.state === "gateway_stopped" || /gateway is not running/i.test(raw)) {
    return { ...result, message: "网关未运行。请先启动网关，再点击测试连接。" };
  }
  if (result.state === "disabled" || /\bis disabled\b/i.test(raw)) {
    return { ...result, message: "Telegram 当前未启用。请先保存并启用后再测试连接。" };
  }
  if (result.state === "pending_restart" || /not reported a connection/i.test(raw)) {
    return { ...result, message: "配置已保存，网关尚未上报 Telegram 连接状态。请重启网关后再测试。" };
  }
  const stateCodeHint =
    result.state && ["gateway_stopped", "disabled", "pending_restart", "not_configured"].includes(result.state)
      ? null
      : info?.error_code;
  const problem =
    explainTelegramFailure(stateCodeHint, raw) ??
    explainMessagingFailure("telegram", raw);
  return { ...result, message: problem ? `${problem.title}。${problem.nextStep}` : result.message };
}

export function useTelegramController(activeProfile: string) {
  const qc = useQueryClient();
  const isRemote = runtime.isRemote();
  const gatewayStart = useGatewayStartControl();
  const statusQuery = useStatus();
  const messagingPlatformQuery = useMessagingPlatform("telegram");
  const testPlatform = useTestMessagingPlatform("telegram");
  const envQuery = useEnvVars(activeProfile);
  const configQuery = useConfig(true, activeProfile);
  const createAndSendSession = useCreateAndSendSession();
  const profileDisplay = useProfileDisplayResolver();

  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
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
  const [credentialFeedback, setCredentialFeedback] = useState<TelegramNoticeState | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyFeedback, setPolicyFeedback] = useState<TelegramNoticeState | null>(null);
  const [savingMention, setSavingMention] = useState(false);
  const [mentionFeedback, setMentionFeedback] = useState<TelegramNoticeState | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [diagnosticPending, setDiagnosticPending] = useState(false);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);

  const displayProfile = profileDisplay.format(activeProfile);
  const rawPlatform = messagingPlatformQuery.data;
  const platformInfo = localizeTelegramPlatform(rawPlatform);
  const tokenField = rawPlatform?.env_vars?.find((item) => item.key === "TELEGRAM_BOT_TOKEN");
  const allowedField = rawPlatform?.env_vars?.find((item) => item.key === "TELEGRAM_ALLOWED_USERS");
  const savedTokenSet = Boolean(tokenField?.is_set || rawPlatform?.configured);
  const savedTokenPreview = savedTokenSet
    ? formatRedactedPreview(tokenField?.redacted_value, "已保存（已隐藏）")
    : "未设置";
  const savedAllowedUsers = typeof allowedField?.value === "string" ? allowedField.value.trim() : "";

  const envMap = envQuery.data ?? {};
  const proxyEnv = envMap.TELEGRAM_PROXY;
  const savedProxySet = Boolean(proxyEnv?.is_set);
  const rawProxyPreview = proxyEnv?.redacted_value?.trim() ?? "";
  // 严禁将 Core 的 «redacted:...» 哨兵值回填进可编辑输入框
  const savedProxyPlain =
    savedProxySet && !proxyEnv?.is_password && rawProxyPreview && !isRedactedPreviewValue(rawProxyPreview)
      ? rawProxyPreview
      : "";
  const savedProxyPreview = savedProxySet
    ? formatRedactedPreview(proxyEnv?.redacted_value, "已设置专属代理")
    : "沿用全局网络代理";

  const allowAllEnvSet = Boolean(envMap.TELEGRAM_ALLOW_ALL_USERS?.is_set);
  const requireMentionEnvSet = Boolean(envMap.TELEGRAM_REQUIRE_MENTION?.is_set);
  const configExtra = (
    configQuery.data?.platforms as Record<string, Record<string, unknown> | undefined> | undefined
  )?.telegram?.extra as Record<string, unknown> | undefined;

  // Core GET /api/env 统一脱敏短布尔值为 «redacted:***»，因此策略与开关以 config 为准，is_set 仅作存在性提示
  const configuredDmPolicy =
    typeof configExtra?.dm_policy === "string" ? configExtra.dm_policy.trim().toLowerCase() : "";
  const savedDmPolicy: TelegramDmPolicy =
    configuredDmPolicy === "open" || configuredDmPolicy === "pairing" || configuredDmPolicy === "allowlist"
      ? configuredDmPolicy
      : savedAllowedUsers.length > 0
        ? "allowlist"
        : "pairing";

  const hasConfigRequireMention = typeof configExtra?.require_mention === "boolean";
  const savedRequireMention = hasConfigRequireMention ? Boolean(configExtra?.require_mention) : false;

  const effectiveProxyInput = proxyTouched ? proxyInput : savedProxyPlain;
  const effectiveDmPolicy = policyDraft ?? savedDmPolicy;
  const effectiveAllowedUsers = allowedUsersDraft ?? savedAllowedUsers;
  const effectiveRequireMention = mentionDraft ?? savedRequireMention;

  const parsedAllowedUsers = normalizeTelegramUserIds(effectiveAllowedUsers);
  const allowlistError = !parsedAllowedUsers.valid
    ? "Telegram 允许用户仅支持纯数字用户 ID，多个用英文逗号分隔。"
    : effectiveDmPolicy === "allowlist" && !parsedAllowedUsers.normalized
      ? "仅限名单模式下请至少填写一个 Telegram 数字用户 ID。"
      : null;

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
      ["messaging-platforms", profile],
      ["messaging-platforms"],
      ["env", profile],
      ["env"],
      ["config", profile],
      ["status", profile],
      ["status"],
      ["messaging-channels"],
      ["pairing", profile],
    ]) {
      void qc.invalidateQueries({ queryKey: key });
    }
  };

  const runFencedWrite = async (
    setBusy: (v: boolean) => void,
    setFeedback: (n: TelegramNoticeState | null) => void,
    fallbackError: string,
    task: (
      originProfile: string,
      fence: HomeChannelWriteFence,
      markWriteAttempted: () => void,
    ) => Promise<TelegramNoticeState | null>,
    onError?: () => void,
  ) => {
    const originProfile = activeProfile;
    const fence = captureWriteFence(() => mountedRef.current);
    let writeAttempted = false;
    const markWriteAttempted = () => {
      writeAttempted = true;
    };
    setBusy(true);
    try {
      const notice = await task(originProfile, fence, markWriteAttempted);
      if (isWriteFenceValid(fence) && notice) setFeedback(notice);
    } catch (error) {
      if (isFenceAbortError(error) || !isWriteFenceValid(fence)) {
        if (mountedRef.current) onError?.();
        return;
      }
      onError?.();
      setFeedback({ tone: "error", text: textFromError(error) ?? fallbackError });
    } finally {
      if (writeAttempted && getHomeChannelConnectionScope() === fence.connectionScope) {
        invalidateTelegramQueries(originProfile);
      }
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleSaveCredentials = async () => {
    if (isRemote || savingCredentials) return;
    setCredentialFeedback(null);
    testPlatform.reset();

    const trimmedToken = botToken.trim();
    const trimmedProxy = effectiveProxyInput.trim();
    if (!savedTokenSet && !trimmedToken) {
      return setCredentialFeedback({ tone: "error", text: "请先粘贴从 @BotFather 获取的 Bot Token。" });
    }
    if (trimmedToken && (isRedactedPreviewValue(trimmedToken) || !TELEGRAM_BOT_TOKEN_RE.test(trimmedToken))) {
      return setCredentialFeedback({
        tone: "error",
        text: "Bot Token 格式不正确，请粘贴从 @BotFather 复制的完整令牌（形如 123456789:ABC...）。",
      });
    }
    if (proxyTouched && trimmedProxy && (isRedactedPreviewValue(trimmedProxy) || !TELEGRAM_PROXY_RE.test(trimmedProxy))) {
      return setCredentialFeedback({
        tone: "error",
        text: "专属代理格式不正确，请以 http://、https:// 或 socks5:// 开头。",
      });
    }
    let normalizedSetupUsers = "";
    if (!connectedView && setupPolicy === "allowlist") {
      const parsed = normalizeTelegramUserIds(setupAllowedUsers);
      if (!parsed.valid || !parsed.normalized) {
        return setCredentialFeedback({
          tone: "error",
          text: "仅限名单模式下请填写至少一个纯数字 Telegram 用户 ID，多个用英文逗号分隔。",
        });
      }
      normalizedSetupUsers = parsed.normalized;
    }

    await runFencedWrite(
      setSavingCredentials,
      setCredentialFeedback,
      "保存 Telegram 配置失败，请稍后重试。",
      async (originProfile, fence, markWriteAttempted) => {
        if (proxyTouched) {
          if (trimmedProxy) {
            markWriteAttempted();
            await putEnvVarFenced("TELEGRAM_PROXY", trimmedProxy, originProfile, fence);
          } else if (savedProxyPlain) {
            // 仅当输入框原为明文回填且用户主动清空时删除；脱敏态留空保持不变（使用右侧「清除专属代理」删除）
            markWriteAttempted();
            await deleteEnvIgnore404Fenced("TELEGRAM_PROXY", originProfile, fence);
          }
        }
        if (!connectedView) {
          markWriteAttempted();
          if (setupPolicy === "open") {
            await putEnvVarFenced("TELEGRAM_ALLOW_ALL_USERS", "true", originProfile, fence);
          } else {
            // 无条件清理旧 TELEGRAM_ALLOW_ALL_USERS，防止脱敏值导致 Fail-Open 残留
            await deleteEnvIgnore404Fenced("TELEGRAM_ALLOW_ALL_USERS", originProfile, fence);
          }
          await patchConfigFenced(
            { platforms: { telegram: { extra: { dm_policy: setupPolicy } } } },
            originProfile,
            fence,
          );
        }

        const envPayload: Record<string, string> = {};
        if (trimmedToken) envPayload.TELEGRAM_BOT_TOKEN = trimmedToken;
        if (!connectedView && setupPolicy === "allowlist" && normalizedSetupUsers) {
          envPayload.TELEGRAM_ALLOWED_USERS = normalizedSetupUsers;
        }
        markWriteAttempted();
        const updateRes = await putTelegramPlatformFenced(originProfile, envPayload, [], fence);
        assertWriteFence(fence, makeRemoteTelegramError);

        setBotToken("");
        setProxyTouched(false);
        setJustSaved(true);
        setEditOpen(false);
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
    await runFencedWrite(
      setSavingCredentials,
      setCredentialFeedback,
      "清除专属代理失败，请稍后重试。",
      async (originProfile, fence, markWriteAttempted) => {
        markWriteAttempted();
        await deleteEnvIgnore404Fenced("TELEGRAM_PROXY", originProfile, fence);
        if (hasSavedCredentials && !explicitlyDisabled) {
          await putTelegramPlatformFenced(originProfile, {}, [], fence);
        }
        assertWriteFence(fence, makeRemoteTelegramError);
        setProxyInput("");
        setProxyTouched(false);
        return { tone: "ok", text: "已清除专属代理，将沿用全局网络代理设置。" };
      },
    );
  };

  const handleSavePolicy = async () => {
    if (isRemote || savingPolicy) return;
    setPolicyFeedback(null);
    const parsed = normalizeTelegramUserIds(effectiveAllowedUsers);
    if (!parsed.valid) {
      return setPolicyFeedback({
        tone: "error",
        text: "Telegram 允许用户仅支持纯数字用户 ID，多个用英文逗号分隔。",
      });
    }
    if (effectiveDmPolicy === "allowlist" && !parsed.normalized) {
      return setPolicyFeedback({
        tone: "error",
        text: "仅限名单模式下请至少填写一个 Telegram 数字用户 ID。",
      });
    }

    await runFencedWrite(
      setSavingPolicy,
      setPolicyFeedback,
      "保存私聊访问策略失败，请稍后重试。",
      async (originProfile, fence, markWriteAttempted) => {
        markWriteAttempted();
        if (effectiveDmPolicy === "open") {
          await putEnvVarFenced("TELEGRAM_ALLOW_ALL_USERS", "true", originProfile, fence);
        } else {
          // 非 open 策略保存时无条件删除 TELEGRAM_ALLOW_ALL_USERS，避免 Fail-Open 权限收回失效
          await deleteEnvIgnore404Fenced("TELEGRAM_ALLOW_ALL_USERS", originProfile, fence);
        }
        await patchConfigFenced(
          { platforms: { telegram: { extra: { dm_policy: effectiveDmPolicy } } } },
          originProfile,
          fence,
        );

        const envPayload: Record<string, string> = {};
        const clearEnv: string[] = [];
        if (allowedUsersDraft !== null) {
          if (parsed.normalized) envPayload.TELEGRAM_ALLOWED_USERS = parsed.normalized;
          else if (savedAllowedUsers) clearEnv.push("TELEGRAM_ALLOWED_USERS");
        }
        const updateRes = await putTelegramPlatformFenced(originProfile, envPayload, clearEnv, fence);
        assertWriteFence(fence, makeRemoteTelegramError);

        setPolicyDraft(null);
        setAllowedUsersDraft(null);
        const hot = Boolean(updateRes.hot_served || updateRes.live?.applied);
        return {
          tone: hot ? "ok" : "warn",
          text: hot ? "私聊访问策略已保存并生效。" : "私聊访问策略已保存，重启网关后生效。",
        };
      },
    );
  };

  const handleClearAllowAllEnv = async () => {
    if (isRemote || savingPolicy) return;
    setPolicyFeedback(null);
    await runFencedWrite(
      setSavingPolicy,
      setPolicyFeedback,
      "清除 TELEGRAM_ALLOW_ALL_USERS 失败，请稍后重试。",
      async (originProfile, fence, markWriteAttempted) => {
        markWriteAttempted();
        await deleteEnvIgnore404Fenced("TELEGRAM_ALLOW_ALL_USERS", originProfile, fence);
        const updateRes = await putTelegramPlatformFenced(originProfile, {}, [], fence);
        assertWriteFence(fence, makeRemoteTelegramError);
        const hot = Boolean(updateRes.hot_served || updateRes.live?.applied);
        return {
          tone: hot ? "ok" : "warn",
          text: hot ? "已清除旧开放标记，当前策略已生效。" : "已清除旧开放标记，重启网关后生效。",
        };
      },
    );
  };

  const handleToggleRequireMention = async (checked: boolean) => {
    if (isRemote || savingMention) return;
    setMentionDraft(checked);
    setMentionFeedback(null);
    await runFencedWrite(
      setSavingMention,
      setMentionFeedback,
      "保存群聊触发设置失败，请稍后重试。",
      async (originProfile, fence, markWriteAttempted) => {
        markWriteAttempted();
        await putEnvVarFenced("TELEGRAM_REQUIRE_MENTION", checked ? "true" : "false", originProfile, fence);
        // 仅写入 require_mention，不触碰 group_policy
        await patchConfigFenced(
          { platforms: { telegram: { extra: { require_mention: checked } } } },
          originProfile,
          fence,
        );
        const updateRes = await putTelegramPlatformFenced(originProfile, {}, [], fence);
        assertWriteFence(fence, makeRemoteTelegramError);

        setMentionDraft(null);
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
  };

  const configuredSummary: Record<string, ImRedactedValue> = {
    TELEGRAM_BOT_TOKEN: { isSet: savedTokenSet, redactedValue: savedTokenPreview },
    TELEGRAM_ALLOWED_USERS: {
      isSet: Boolean(savedAllowedUsers),
      redactedValue: savedAllowedUsers || "未设置",
      value: savedAllowedUsers || undefined,
    },
    TELEGRAM_ALLOW_ALL_USERS: {
      isSet: allowAllEnvSet,
      redactedValue: allowAllEnvSet ? "已设置（值已隐藏）" : "未设置",
    },
    TELEGRAM_PROXY: { isSet: savedProxySet, redactedValue: savedProxyPreview },
    TELEGRAM_REQUIRE_MENTION: {
      isSet: requireMentionEnvSet || hasConfigRequireMention,
      redactedValue: hasConfigRequireMention
        ? String(savedRequireMention)
        : requireMentionEnvSet
          ? "已设置（值已隐藏）"
          : "未设置",
    },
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

  const dmPolicySummary =
    allowAllEnvSet && savedDmPolicy !== "open"
      ? `${DM_POLICY_LABELS[savedDmPolicy]}（检测到 TELEGRAM_ALLOW_ALL_USERS，重新保存可清理）`
      : DM_POLICY_LABELS[savedDmPolicy];
  const groupModeSummary = hasConfigRequireMention
    ? savedRequireMention
      ? "仅 @机器人 触发"
      : "已放行成员直接对话"
    : requireMentionEnvSet
      ? "已由环境变量配置（值已隐藏）"
      : "已放行成员直接对话";

  return {
    isRemote,
    gatewayStart,
    statusData: statusQuery.data,
    displayProfile,
    rawPlatform,
    platformInfo,
    savedTokenSet,
    savedTokenPreview,
    savedAllowedUsers,
    savedProxySet,
    savedProxyPlain,
    savedProxyPreview,
    showAllowAllEnvWarning: allowAllEnvSet && savedDmPolicy !== "open",
    dmPolicySummary,
    groupModeSummary,
    botToken,
    setBotToken,
    showToken,
    setShowToken,
    effectiveProxyInput,
    setProxyInput,
    setProxyTouched,
    setupPolicy,
    setSetupPolicy,
    setupAllowedUsers,
    setSetupAllowedUsers,
    editOpen,
    setEditOpen,
    detailsOpen,
    setDetailsOpen,
    effectiveDmPolicy,
    setPolicyDraft,
    effectiveAllowedUsers,
    setAllowedUsersDraft,
    effectiveRequireMention,
    allowlistError,
    policyDirty,
    savingCredentials,
    credentialFeedback,
    setCredentialFeedback,
    savingPolicy,
    policyFeedback,
    setPolicyFeedback,
    savingMention,
    mentionFeedback,
    hasSavedCredentials,
    connectedView,
    problem,
    testPlatform,
    testResult,
    diagnosticBundle,
    diagnosticPending,
    diagnosticError,
    askHermesToDiagnose,
    handleSaveCredentials,
    handleClearProxy,
    handleSavePolicy,
    handleClearAllowAllEnv,
    handleToggleRequireMention,
    handleDisconnected,
  };
}
