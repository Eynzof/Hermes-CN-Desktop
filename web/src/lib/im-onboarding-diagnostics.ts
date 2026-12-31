import type {
  ImCredentialSummary,
  ImOnboardingApplyResult,
  ImPlatform,
  ImRedactedValue,
  MessagingPlatformInfo,
  MessagingPlatformTestResponse,
  StatusResponse,
} from "@hermes/protocol";
import { feishuCredentialsConfigured, reconcileFeishuPlatformInfo } from "./feishu-platform-reconcile";

export { feishuCredentialsConfigured, reconcileFeishuPlatformInfo };

export type ImOnboardingPlatform = ImPlatform | "telegram";

const FEISHU_RECEIVE_EVENT = "im.message.receive_v1";

type ImDiagnosticLevel = "ok" | "warn" | "error";

export interface ImDiagnosticIssue {
  level: ImDiagnosticLevel;
  title: string;
  detail: string;
  nextStep: string;
  evidence?: string | null;
}

type ImDiagnosticConfigKey = Pick<ImRedactedValue, "isSet" | "redactedValue" | "fingerprint"> & { key: string };

export interface ImDiagnosticBundle {
  kind: "hermes-im-onboarding-diagnosis";
  version: 1;
  generatedAt: string;
  platform: ImOnboardingPlatform;
  platformLabel: string;
  currentProfile: string;
  hermesHome?: string | null;
  envPath?: string | null;
  gateway: {
    running?: boolean;
    state?: string | null;
    platformState?: string | null;
    platformErrorCode?: string | null;
    platformErrorMessage?: string | null;
    updatedAt?: string | null;
  };
  officialPlatform: {
    available: boolean;
    enabled?: boolean;
    configured?: boolean;
    gatewayRunning?: boolean;
    state?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    homeChannel?: string | null;
    envVars?: Array<{
      key: string;
      required?: boolean;
      isSet?: boolean;
      redactedValue?: string | null;
      advanced?: boolean;
    }>;
  };
  onboarding: {
    qrStatus?: string | null;
    qrMessage?: string | null;
    credentialReturned?: boolean;
    lastApplyOk?: boolean | null;
    restartOk?: boolean | null;
    restartMessage?: string | null;
  };
  configuration: {
    requiredKeys: ImDiagnosticConfigKey[];
    policyKeys: ImDiagnosticConfigKey[];
  };
  test: {
    ran: boolean;
    ok?: boolean | null;
    state?: string | null;
    message?: string | null;
  };
  issues: ImDiagnosticIssue[];
}

export interface BuildImDiagnosticInput {
  platform: ImOnboardingPlatform;
  currentProfile?: string | null;
  hermesHome?: string | null;
  envPath?: string | null;
  configured?: Record<string, ImRedactedValue>;
  /** Native snapshot includes global opt-in. Older versions only expose platform settings. */
  openPolicyRequiresAllowAll?: boolean | null;
  statusData?: StatusResponse;
  platformInfo?: MessagingPlatformInfo | null;
  testResult?: MessagingPlatformTestResponse | null;
  testError?: unknown;
  applyResult?: ImOnboardingApplyResult | null;
  beginError?: unknown;
  pollError?: unknown;
  applyError?: unknown;
  stateError?: unknown;
  qrStatus?: string | null;
  qrMessage?: string | null;
  credential?: ImCredentialSummary | null;
}

const DIAGNOSTIC_REQUIRED_KEYS: Record<ImOnboardingPlatform, string[]> = {
  feishu: ["FEISHU_APP_ID", "FEISHU_APP_SECRET"],
  weixin: ["WEIXIN_ACCOUNT_ID", "WEIXIN_TOKEN"],
  dingtalk: ["DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET"],
  wecom: ["WECOM_BOT_ID", "WECOM_SECRET"],
  qqbot: ["QQ_APP_ID", "QQ_CLIENT_SECRET"],
  telegram: ["TELEGRAM_BOT_TOKEN"],
};

export const IM_PLATFORM_LABELS: Record<ImOnboardingPlatform, string> = {
  feishu: "飞书",
  weixin: "微信",
  dingtalk: "钉钉",
  wecom: "企业微信",
  qqbot: "QQ",
  telegram: "Telegram",
};

const DIAGNOSTIC_POLICY_KEYS: Record<ImOnboardingPlatform, string[]> = {
  feishu: ["FEISHU_DM_POLICY", "FEISHU_ALLOWED_USERS", "FEISHU_HOME_CHANNEL", "FEISHU_GROUP_POLICY"],
  weixin: ["WEIXIN_DM_POLICY", "WEIXIN_ALLOWED_USERS", "WEIXIN_HOME_CHANNEL", "WEIXIN_ALLOW_ALL_USERS"],
  dingtalk: ["DINGTALK_DM_POLICY", "DINGTALK_ALLOWED_USERS", "DINGTALK_ALLOW_ALL_USERS", "DINGTALK_HOME_CHANNEL"],
  wecom: ["WECOM_DM_POLICY", "WECOM_GROUP_POLICY", "WECOM_ALLOWED_USERS", "WECOM_ALLOW_ALL_USERS", "WECOM_HOME_CHANNEL"],
  qqbot: ["QQ_DM_POLICY", "QQ_GROUP_POLICY", "QQ_ALLOWED_USERS", "QQ_ALLOW_ALL_USERS", "QQ_HOME_CHANNEL", "QQBOT_HOME_CHANNEL"],
  telegram: ["TELEGRAM_ALLOWED_USERS", "TELEGRAM_ALLOW_ALL_USERS", "TELEGRAM_PROXY", "TELEGRAM_REQUIRE_MENTION", "TELEGRAM_HOME_CHANNEL"],
};

const MISSING_CREDENTIAL_COPY: Record<ImOnboardingPlatform, Pick<ImDiagnosticIssue, "detail" | "nextStep">> = {
  feishu: {
    detail: "还没有填好飞书的 App ID 和 App Secret。",
    nextStep: "先扫码绑定飞书应用，或在高级设置里填入已有应用密钥。",
  },
  weixin: {
    detail: "还没有绑定微信账号和口令，无法接收微信消息。",
    nextStep: "建议直接扫码绑定微信，不必手动填写账号和口令。",
  },
  dingtalk: {
    detail: "还没有保存钉钉机器人的 Client ID 和 Client Secret。",
    nextStep: "用手机钉钉扫码，完成后会自动保存；已有应用也可以手动填写。",
  },
  wecom: {
    detail: "还没有保存企业微信智能机器人的 Bot ID 和 Secret。",
    nextStep: "用手机企业微信扫码创建，完成后会自动校验并保存；已有智能机器人也可以展开手动填写。",
  },
  qqbot: {
    detail: "还没有保存 QQ 机器人的 AppID 和 AppSecret。",
    nextStep: "用手机 QQ 扫码绑定机器人，完成后会自动校验并保存；已有 QQ 机器人也可以展开手动填写。",
  },
  telegram: {
    detail: "还没有保存 Telegram 机器人的 Bot Token。",
    nextStep: "在 Telegram 中通过 @BotFather 获取 Bot Token，粘贴到本页保存即可。",
  },
};

function textFromUnknownError(error: unknown): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : String(error);
}

export function platformStateLabel(state?: string | null): string {
  switch (state) {
    case "connected": return "已连接";
    case "disconnected": return "已断开";
    case "connecting": return "连接中";
    case "retrying": return "正在重试";
    case "starting": return "启动中";
    case "startup_failed": return "启动失败";
    case "fatal": return "连接失败";
    case "disabled": return "未启用";
    case "not_configured": return "配置不完整";
    case "pending_restart": return "等待重启";
    case "gateway_stopped": return "网关未运行";
    case "error": return "连接错误";
    default: return state ? "未知状态" : "暂无状态";
  }
}

function safeDiagnosticValue(key: string, value?: string | null): string | null {
  if (!value) return null;
  if (!/(SECRET|TOKEN|PASSWORD|COOKIE|PRIVATE)/i.test(key)) return value;
  if (/[•*…]/.test(value) || value.length <= 8) return value;
  return "已设置（已隐藏）";
}

function configuredKey(configured: Record<string, ImRedactedValue> | undefined, key: string): ImDiagnosticConfigKey {
  const value = configured?.[key];
  return {
    key,
    isSet: Boolean(value?.isSet),
    redactedValue: safeDiagnosticValue(key, value?.redactedValue),
    fingerprint: value?.fingerprint ?? null,
  };
}

function isConfigured(configured: Record<string, ImRedactedValue> | undefined, key: string): boolean {
  return Boolean(configured?.[key]?.isSet);
}

function addIssue(issues: ImDiagnosticIssue[], issue: ImDiagnosticIssue | null | undefined) {
  if (!issue) return;
  const id = `${issue.level}:${issue.title}:${issue.nextStep}`;
  if (issues.some((item) => `${item.level}:${item.title}:${item.nextStep}` === id)) return;
  issues.push(issue);
}

const DINGTALK_PROBLEMS = {
  dingtalk_auth_failed: {
    level: "error",
    title: "钉钉不认这组密钥",
    detail: "Client ID 或 Client Secret 不对，或者应用已经被停用、删除。Hermes 不会自动重试。",
    nextStep: "重新扫码；如果是手动填写的，到钉钉开发者后台重新复制后再保存。",
  },
  dingtalk_stream_disconnected: {
    level: "warn",
    title: "暂时收不到钉钉消息",
    detail: "和钉钉的连接断开了，Hermes 正在自动重连。",
    nextStep: "等一两分钟；如果还没恢复，检查网络，开着代理的话换个节点或关掉再试。",
  },
  dingtalk_stream_error: {
    level: "error",
    title: "钉钉组件不能用",
    detail: "内核里的钉钉组件和当前版本对不上。",
    nextStep: "更新或重新安装桌面端，再重启网关。",
  },
} satisfies Record<string, ImDiagnosticIssue>;

/** 钉钉的连接问题：先看内核给的错误码，没有错误码时再从文字里认。 */
export function explainDingtalkFailure(errorCode?: string | null, rawMessage?: string | null): ImDiagnosticIssue | null {
  const raw = rawMessage?.trim() ?? "";
  let code = errorCode ?? "";
  if (!(code in DINGTALK_PROBLEMS)) {
    if (/refused the stream connection|check the dingtalk client id|不认这组/i.test(raw)) code = "dingtalk_auth_failed";
    else if (/is not receiving messages|连不上钉钉|钉钉(暂时没有响应|系统繁忙)/i.test(raw)) code = "dingtalk_stream_disconnected";
  }
  const problem = DINGTALK_PROBLEMS[code as keyof typeof DINGTALK_PROBLEMS];
  if (problem) return { ...problem, evidence: raw || code };
  if (/missing required setup/i.test(raw)) {
    return {
      level: "warn",
      title: "钉钉还没有接入",
      detail: "还没有保存机器人的 Client ID 和 Client Secret。",
      nextStep: "用手机钉钉扫码，完成后会自动保存。",
      evidence: raw,
    };
  }
  return null;
}

const isOpenPolicyError = (platform: "wecom" | "qqbot", code: string | null | undefined, raw: string) =>
  code === "open_policy_requires_allow_all" || /open policy without allow-all opt-in|requires explicit allow-all consent/i.test(raw) ||
  raw.startsWith(`${dmPolicyIssue(platform).title}。`); // 测试连接的结果可能已翻译，再次诊断时保留原提示。
function dmPolicyIssue(platform: "wecom" | "qqbot"): ImDiagnosticIssue {
  return {
    level: "error",
    title: platform === "wecom" ? "企业微信私聊权限设置冲突" : "QQ 私聊权限设置冲突",
    detail: "私聊设为对所有人开放，但未允许所有人使用机器人，平台无法启动。",
    nextStep: `请在「密钥与环境变量」中将 ${platform === "wecom" ? "WECOM" : "QQ"}_DM_POLICY 改回配对（pairing），保存后重启网关。群聊开关可以保持开启。`,
  };
}

const WECOM_PROBLEMS = {
  wecom_auth_failed: {
    level: "error",
    title: "企业微信不认这组凭据",
    detail: "Bot ID 或 Secret 不对，或者这个智能机器人已经被停用、删除。Hermes 不会自动重试。",
    nextStep: "重新扫码创建机器人；如果是手动填写的，到企业微信「工作台 → 智能机器人」重新复制 Bot ID 和 Secret 后保存。",
  },
  wecom_ws_disconnected: {
    level: "warn",
    title: "暂时收不到企业微信消息",
    detail: "和企业微信的长连接断开了，Hermes 正在自动重连。",
    nextStep: "等一两分钟；如果还没恢复，检查网络或代理设置后再试。",
  },
  wecom_kicked: {
    level: "error",
    title: "企业微信连接被另一端顶掉了",
    detail: "企业微信智能机器人同一时间只允许一个连接，检测到有另一端用同一个 Bot ID 连了上去，当前连接已被断开。",
    nextStep: "先关闭其他电脑、CLI 或测试环境里挂着同一个机器人的网关，再回到这里重启网关或重新保存。",
  },
  wecom_missing_dependency: {
    level: "error",
    title: "企业微信组件不完整",
    detail: "内核里缺少企业微信接入所需的运行组件（aiohttp / httpx）。",
    nextStep: "更新或重新安装桌面端，再重启网关。",
  },
  wecom_missing_credentials: {
    level: "warn",
    title: "企业微信还没有接入",
    detail: "还没有保存智能机器人的 Bot ID 和 Secret。",
    nextStep: "用手机企业微信扫码创建，完成后会自动保存；已有智能机器人也可以手动填写。",
  },
} satisfies Record<string, ImDiagnosticIssue>;

/** 企业微信的连接问题：先看内核给的错误码，没有明确错误码时再从文字里识别。 */
export function explainWecomFailure(errorCode?: string | null, rawMessage?: string | null): ImDiagnosticIssue | null {
  const raw = rawMessage?.trim() ?? "";
  if (isOpenPolicyError("wecom", errorCode, raw)) return dmPolicyIssue("wecom");
  let code = errorCode ?? "";
  if (code === "wecom_connect_error" || !(code in WECOM_PROBLEMS)) {
    if (/kicked|disconnected_event|another.*connection|mutual kicking|顶掉|互踢/i.test(raw)) {
      code = "wecom_kicked";
    } else if (/authentication failed|errcode\s*=?\s*400\d\d|不认这组|invalid.*secret|invalid.*bot/i.test(raw)) {
      code = "wecom_auth_failed";
    } else if (/aiohttp|httpx|not installed|组件不完整/i.test(raw)) {
      code = "wecom_missing_dependency";
    } else if (/missing required setup|WECOM_BOT_ID and WECOM_SECRET are required/i.test(raw)) {
      code = "wecom_missing_credentials";
    } else if (
      code === "wecom_connect_error" ||
      /websocket.*closed|connection interrupted|not receiving|timed out|openws\.work\.weixin\.qq\.com|连不上企业微信|企业微信(连接超时|校验超时|暂时没有响应|系统繁忙)/i.test(raw)
    ) {
      code = "wecom_ws_disconnected";
    }
  }
  const problem = WECOM_PROBLEMS[code as keyof typeof WECOM_PROBLEMS];
  if (problem) return { ...problem, evidence: raw || code };
  return null;
}

const QQ_PROBLEMS = {
  qq_auth_failed: {
    level: "error",
    title: "QQ 凭据无效或 IP 白名单未放行",
    detail: "AppID 或 AppSecret 无效、已重置，或当前出口公网 IP 未加入 QQ 开放平台 IP 白名单。Hermes 不会自动重试。",
    nextStep: "前往 QQ 开放平台（q.qq.com → 开发管理 → IP 白名单）添加当前出口公网 IP 并核对 AppID / AppSecret，或重新扫码绑定后保存。",
  },
  qq_intent_not_authorized: {
    level: "error",
    title: "QQ 机器人未开通私聊或群聊 @ 事件权限（4014）",
    detail: "4014 机器人未开通私聊或群聊 @ 事件权限，QQ 网关拒绝订阅。",
    nextStep: "请前往 QQ 开放平台（q.qq.com）确认已开通私聊与群聊 @ 事件能力配置，保存后再重启网关。",
  },
  qq_bot_offline_or_sandbox: {
    level: "error",
    title: "QQ 机器人已下线或仅在沙箱生效（4914）",
    detail: "4914 机器人已下线或仅在沙箱生效，非沙箱成员或未发布上线时无法正常连接。",
    nextStep: "请前往 QQ 开放平台（q.qq.com）确认已将当前 QQ 号与测试群加入沙箱，或已完成审核发布上线。",
  },
  qq_bot_banned: {
    level: "error",
    title: "QQ 机器人已被封禁（4915）",
    detail: "4915 机器人已被平台封禁，无法建立连接。",
    nextStep: "请前往 QQ 开放平台（q.qq.com）查看机器人封禁原因与状态，或更换新的机器人重新接入。",
  },
  qq_ws_disconnected: {
    level: "warn",
    title: "QQ 网关长连接波动",
    detail: "QQ 网关长连接波动，Hermes 正在后台自动重连。",
    nextStep: "等一两分钟观察恢复情况；若长时间未恢复，请检查网络或代理设置后再试。",
  },
  qq_missing_dependency: {
    level: "error",
    title: "QQ 接入组件不完整",
    detail: "内核里缺少 QQ 机器人所需的运行组件（aiohttp / httpx）。",
    nextStep: "更新或重新安装桌面端，再重启网关。",
  },
  qq_missing_credentials: {
    level: "warn",
    title: "QQ 还没有接入",
    detail: "还没有保存 QQ 机器人的 AppID 和 AppSecret。",
    nextStep: "用手机 QQ 扫码绑定机器人，完成后会自动保存；已有机器人也可以展开手动填写。",
  },
} satisfies Record<string, ImDiagnosticIssue>;

/** QQ 机器人的连接问题：先看 Core cn.14 的精确错误码，没有明确错误码时再从文字里识别。 */
export function explainQqFailure(errorCode?: string | null, rawMessage?: string | null): ImDiagnosticIssue | null {
  const raw = rawMessage?.trim() ?? "";
  if (isOpenPolicyError("qqbot", errorCode, raw)) return dmPolicyIssue("qqbot");
  let code = errorCode ?? "";
  if (code === "qq_connect_error" || !(code in QQ_PROBLEMS)) {
    if (/\b4915\b|banned|封禁/i.test(raw)) {
      code = "qq_bot_banned";
    } else if (/\b4914\b|offline or restricted to sandbox|仅在沙箱|已下线/i.test(raw)) {
      code = "qq_bot_offline_or_sandbox";
    } else if (/\b4014\b|intent is not authorized|未开通.*事件权限/i.test(raw)) {
      code = "qq_intent_not_authorized";
    } else if (
      /\b4004\b|authentication failed|ip\s*白名单|whitelist|不认这组\s*AppID|AppID\s*或\s*AppSecret|invalid.*secret|token response missing access_token/i.test(raw)
    ) {
      code = "qq_auth_failed";
    } else if (/aiohttp|httpx|not installed|组件不完整/i.test(raw)) {
      code = "qq_missing_dependency";
    } else if (/missing required setup|QQ_APP_ID and QQ_CLIENT_SECRET are required/i.test(raw)) {
      code = "qq_missing_credentials";
    } else if (
      code === "qq_connect_error" ||
      /websocket.*disconnected|reconnecting|api\.sgroup\.qq\.com|bots\.qq\.com|连不上\s*QQ|QQ.*(暂时繁忙|连接超时|长连接波动)/i.test(raw)
    ) {
      code = "qq_ws_disconnected";
    }
  }
  const problem = QQ_PROBLEMS[code as keyof typeof QQ_PROBLEMS];
  if (problem) return { ...problem, evidence: raw || code };
  return null;
}

const TELEGRAM_PROBLEMS = {
  telegram_auth_error: {
    level: "error",
    title: "Telegram Bot Token 无效",
    detail: "Bot Token 不正确或已被撤销，网关不会自动重试。",
    nextStep: "在 Telegram 中找 @BotFather 核对或重新生成 Token 后保存。",
  },
  telegram_polling_conflict: {
    level: "error",
    title: "Telegram 机器人连接冲突",
    detail: "有另一台设备或另一处网关正在使用同一个 Bot Token 轮询消息。",
    nextStep: "关闭其他实例后等待约半分钟，再点击测试连接或重启网关。",
  },
  telegram_network_error: {
    level: "warn",
    title: "暂时连不上 Telegram 服务",
    detail: "当前网络无法访问 Telegram 接口，网关正在后台自动重连。",
    nextStep: "检查「网络代理」全局设置，或在本页填入专属 Telegram 代理后保存。",
  },
  missing_dependency: {
    level: "error",
    title: "Telegram 接入组件不完整",
    detail: "内核缺少 python-telegram-bot 运行依赖。",
    nextStep: "更新或重新安装桌面端后重启网关。",
  },
  missing_credentials: {
    level: "warn",
    title: "Telegram 还没有接入",
    detail: "还没有保存 Telegram 机器人的 Bot Token。",
    nextStep: "粘贴从 @BotFather 获取的 Bot Token 并保存。",
  },
} satisfies Record<string, ImDiagnosticIssue>;

const TELEGRAM_GATEWAY_OR_STATE_RE =
  /\b(?:gateway is not running|not reported a connection|is disabled|restart the gateway)\b/i;
const TELEGRAM_NETWORK_ERROR_RE =
  /api\.telegram\.org|connect(?:error|timeout|refused|reset)|connection\s+(?:refused|reset|timed?\s*out|closed|error)|failed to connect|timed?\s*out|proxy|socks|econn|enet|ssl|tls|network\s*error/i;

/** Telegram 连接问题：先认 Core 错误码，再从英文报错文本识别。 */
export function explainTelegramFailure(errorCode?: string | null, rawMessage?: string | null): ImDiagnosticIssue | null {
  const raw = rawMessage?.trim() ?? "";
  let code = errorCode ?? "";
  if (code !== "telegram_connect_error" && !(code in TELEGRAM_PROBLEMS) && TELEGRAM_GATEWAY_OR_STATE_RE.test(raw)) return null;
  if (code === "telegram_connect_error" || !(code in TELEGRAM_PROBLEMS)) {
    if (/\b409\b|conflict|other getupdates/i.test(raw)) code = "telegram_polling_conflict";
    else if (/invalid\s*token|unauthori[sz]ed|\b401\b|token.*rejected/i.test(raw)) code = "telegram_auth_error";
    else if (/python-telegram-bot|not installed/i.test(raw)) code = "missing_dependency";
    else if (/missing required setup|no bot token|TELEGRAM_BOT_TOKEN/i.test(raw)) code = "missing_credentials";
    else if (code === "telegram_connect_error" || TELEGRAM_NETWORK_ERROR_RE.test(raw)) code = "telegram_network_error";
  }
  const problem = TELEGRAM_PROBLEMS[code as keyof typeof TELEGRAM_PROBLEMS];
  return problem ? { ...problem, evidence: raw || code } : null;
}

const EXPLAINERS = {
  wecom: explainWecomFailure, qqbot: explainQqFailure, dingtalk: explainDingtalkFailure,
  telegram: explainTelegramFailure, weixin: null, feishu: null,
};

export function explainMessagingFailure(platform: ImOnboardingPlatform, rawMessage?: string | null): ImDiagnosticIssue | null {
  const raw = rawMessage?.trim();
  if (!raw) return null;
  const message = raw.toLowerCase();
  const specific = EXPLAINERS[platform]?.(null, raw);
  if (specific) return specific;

  if (/address already in use|eaddrinuse|\bport\b|端口|占用/.test(message)) {
    return {
      level: "error",
      title: "另一个 Hermes 正在运行",
      detail: "网关没能启动，通常是已经有另一个 Hermes 在运行、占用了同一通道。",
      nextStep: "先关闭另一个 Hermes，再回到本页点击“保存并启动网关”。",
      evidence: raw,
    };
  }

  if (/gateway|网关|not running|stopped|未运行|停止/.test(message)) {
    return {
      level: "error",
      title: "网关未运行",
      detail: "消息无法送达 Hermes，问题出在本机网关。",
      nextStep: "点击“保存并启动网关”，再重新检测一次。",
      evidence: raw,
    };
  }

  if (platform === "feishu") {
    if (/permission|scope|forbidden|unauthori[sz]ed|401|403|权限|授权|scope/.test(message)) {
      return {
        level: "error",
        title: "飞书权限或版本发布未完成",
        detail: "飞书后台缺少收消息/发消息权限，或者权限加完后还没有创建版本并发布。",
        nextStep: "打开飞书开发者后台，确认机器人能力、私聊消息权限、发送消息权限都已勾选，并创建版本发布。",
        evidence: raw,
      };
    }
    if (/event|subscribe|subscription|callback|websocket|receive|事件|订阅|回调|长连接/.test(message)) {
      return {
        level: "error",
        title: "飞书消息事件没有正确订阅",
        detail: "机器人也许能发消息，但飞书没有把用户的消息转发到桌面端。",
        nextStep: `在飞书后台“事件与回调”里选择长连接，并订阅 ${FEISHU_RECEIVE_EVENT} 后发布版本。`,
        evidence: raw,
      };
    }
    if (/bot|机器人|bot disabled|not enabled|未启用/.test(message)) {
      return {
        level: "error",
        title: "飞书机器人能力未启用",
        detail: "应用密钥已填好，但机器人能力没打开时，私聊会看起来没有任何回应。",
        nextStep: "在飞书开发者后台打开“机器人”能力，然后重新发布应用。",
        evidence: raw,
      };
    }
  }

  if (platform === "weixin") {
    if (/expired|expire|过期|timeout waiting qr|二维码/.test(message)) {
      return {
        level: "warn",
        title: "微信二维码已过期或未确认",
        detail: "微信二维码没有在有效期内确认，桌面端拿不到账号和口令。",
        nextStep: "重新生成二维码，用微信扫码后在手机上确认，再回到桌面端保存。",
        evidence: raw,
      };
    }
    if (/aiohttp|cryptography|module|importerror|dependency|依赖|模块/.test(message)) {
      return {
        level: "error",
        title: "微信接入组件不完整",
        detail: "微信接入需要的运行组件没有安装完整。",
        nextStep: "重新安装或更新桌面端后，再检测一次微信连接。",
        evidence: raw,
      };
    }
    if (/token|account|unauthori[sz]ed|401|403|认证|口令|账号/.test(message)) {
      return {
        level: "error",
        title: "微信账号或口令不可用",
        detail: "当前保存的微信账号或口令可能已经失效，或者不是同一次扫码得到的。",
        nextStep: "重新扫码绑定微信，不要手动混用旧的账号和口令。",
        evidence: raw,
      };
    }
    if (/ilink|base url|network|econn|fetch|connect|连接|网络|拉取|轮询/.test(message)) {
      return {
        level: "warn",
        title: "微信接入暂时连不上",
        detail: "桌面端尝试连接微信接入服务时失败，可能是网络或服务地址异常。",
        nextStep: "确认网络可用；如果改过高级设置里的地址，先恢复默认后再检测。",
        evidence: raw,
      };
    }
  }

  return {
    level: "warn",
    title: `${IM_PLATFORM_LABELS[platform]}检测返回异常`,
    detail: "检测返回了错误，暂时无法自动判断原因。",
    nextStep: "复制诊断信息，让 Hermes 帮你继续排查。",
    evidence: raw,
  };
}

function platformStatus({ platform, currentProfile, statusData }: BuildImDiagnosticInput) {
  const profile = currentProfile?.trim();
  if (!profile && (platform === "wecom" || platform === "qqbot")) return undefined;
  const key = profile && profile !== "default" ? `${profile}:${platform}` : platform;
  return statusData?.gateway_platforms?.[key];
}

const liveConnection = ({ platform, platformInfo, statusData }: BuildImDiagnosticInput, status: ReturnType<typeof platformStatus>) =>
  platformInfo?.state === "connected" || (!platformInfo?.state && (platform === "wecom" || platform === "qqbot") &&
    statusData?.gateway_running !== false && status?.state === "connected");

export function imPlatformProblem(input: BuildImDiagnosticInput): ImDiagnosticIssue | null {
  const { platform, configured, platformInfo, openPolicyRequiresAllowAll } = input;
  const status = platformStatus(input);
  if (liveConnection(input, status)) return null;
  if (platform === "wecom" || platform === "qqbot") {
    const prefix = platform === "wecom" ? "WECOM" : "QQ";
    const value = (key: string) => configured?.[key]?.value?.trim().toLowerCase() ?? "";
    const optedIn = [prefix, "GATEWAY"].some((key) => ["true", "1", "yes"].includes(value(`${key}_ALLOW_ALL_USERS`)));
    const legacyMismatch = openPolicyRequiresAllowAll === undefined && value(`${prefix}_DM_POLICY`) === "open" && !optedIn;
    if (openPolicyRequiresAllowAll || legacyMismatch) return dmPolicyIssue(platform);
  }
  const explain = EXPLAINERS[platform];
  if (!explain) return null;
  const problem = explain(platformInfo?.error_code, platformInfo?.error_message);
  if (problem || input.statusData?.gateway_running === false || status?.state === "connected") return problem;
  return explain(status?.error_code, status?.error_message);
}

export function buildImDiagnosticBundle(input: BuildImDiagnosticInput): ImDiagnosticBundle {
  const platformLabel = IM_PLATFORM_LABELS[input.platform];
  const configured = input.configured ?? {};
  const statusPlatform = platformStatus(input);
  const live = liveConnection(input, statusPlatform);
  const testMessage = input.testResult?.message ?? textFromUnknownError(input.testError);
  const officialProblem = imPlatformProblem(input);
  const errorMessages = [
    ...[input.beginError, input.pollError, input.applyError, input.stateError].map(textFromUnknownError),
    live || officialProblem ? null : input.platformInfo?.error_message,
    input.testResult?.ok === false ? input.testResult.message : textFromUnknownError(input.testError),
  ].filter(Boolean) as string[];
  const issues: ImDiagnosticIssue[] = [];
  addIssue(issues, officialProblem);

  const effectivePlatformInfo = input.platform === "feishu"
    ? reconcileFeishuPlatformInfo({ ...input, platform: "feishu" })
    : input.platformInfo;
  const envCredentialsSet = DIAGNOSTIC_REQUIRED_KEYS[input.platform].every((key) => isConfigured(configured, key));
  const hasRequiredCredential = input.platform === "feishu"
    ? feishuCredentialsConfigured(effectivePlatformInfo, configured)
    : envCredentialsSet;
  if (hasRequiredCredential === false) {
    addIssue(issues, {
      level: "warn",
      title: `${platformLabel}凭据还没保存完整`,
      ...MISSING_CREDENTIAL_COPY[input.platform],
    });
  }

  if (input.statusData && !input.statusData.gateway_running) {
    addIssue(issues, {
      level: "error",
      title: "网关未运行",
      detail: "网关当前没有运行，消息无法送达。",
      nextStep: "点击“保存并启动网关”；如果仍然失败，复制诊断信息让 Hermes 帮你排查。",
      evidence: input.statusData.gateway_exit_reason ?? input.statusData.gateway_state ?? null,
    });
  }

  if (input.applyResult && !input.applyResult.restart.ok) {
    addIssue(issues, {
      level: "error",
      title: "保存后重启网关失败",
      detail: "配置已保存，但正在运行的网关还没有加载新配置。",
      nextStep: "按提示处理后再次点击保存；常见原因是已有另一个 Hermes 在运行。",
      evidence: input.applyResult.restart.message ?? null,
    });
  }

  const unknownFeishuProfileWithoutRow =
    input.platform === "feishu" && !effectivePlatformInfo && !input.currentProfile?.trim();
  const officialState = effectivePlatformInfo?.state ?? (unknownFeishuProfileWithoutRow ? null : statusPlatform?.state ?? null);
  if (unknownFeishuProfileWithoutRow && statusPlatform?.state) {
    addIssue(issues, {
      level: "warn",
      title: "飞书平台状态暂未确认",
      detail: "当前无法确认所属档案，且内核未返回飞书平台详情，暂不将宿主机状态视为已连接。",
      nextStep: "点击“检测飞书连接”或切回本机档案后刷新状态。",
      evidence: statusPlatform.state,
    });
  }
  if (!live && officialState && officialState !== "connected" && !officialProblem) {
    const stateLabel = platformStateLabel(officialState);
    addIssue(issues, {
      level: officialState === "pending_restart" ? "warn" : "error",
      title: `${platformLabel}平台状态：${stateLabel}`,
      detail: officialState === "not_configured"
        ? "这个平台的必填配置还不完整。"
        : officialState === "gateway_stopped"
          ? "网关还没有启动。"
          : officialState === "disabled"
            ? "这个平台还没有启用。"
            : "还没有成功连接。",
      nextStep: officialState === "pending_restart"
        ? "先保存并重启网关，再重新检测。"
        : input.platform === "feishu" && hasRequiredCredential && officialState !== "not_configured" && officialState !== "disabled"
          ? "点击“检测飞书连接”，查看网关报告的原因。"
          : `按本页的${platformLabel}接入步骤补齐配置，再重新检测。`,
      evidence: effectivePlatformInfo?.error_message ?? statusPlatform?.error_message ?? officialState,
    });
  }

  for (const message of errorMessages) {
    addIssue(issues, explainMessagingFailure(input.platform, message));
  }

  if (input.platform === "feishu") {
    const feishuDmPolicy = (configured.FEISHU_DM_POLICY?.value ?? configured.FEISHU_DM_POLICY?.redactedValue)?.trim().toLowerCase();
    if (envCredentialsSet && hasRequiredCredential && !isConfigured(configured, "FEISHU_ALLOWED_USERS") && feishuDmPolicy !== "open") {
      addIssue(issues, {
        level: "warn",
        title: "飞书允许用户列表为空",
        detail: "如果私聊策略不是开放模式，允许用户为空会导致用户发消息后无法使用。",
        nextStep: "推荐使用扫码用户作为默认允许用户，或手动补充 open_id 后保存。",
      });
    }
    if (input.applyResult?.restart.ok && !input.testResult?.ok) {
      addIssue(issues, {
        level: "warn",
        title: "还需要确认飞书后台发布",
        detail: "桌面端保存成功只代表本机配置完成，飞书后台权限和事件订阅仍需要发布后才生效。",
        nextStep: `确认已订阅 ${FEISHU_RECEIVE_EVENT}，并在飞书开发者后台创建版本发布。`,
      });
    }
  } else if (input.platform === "weixin") {
    if (input.qrStatus === "expired" || input.qrStatus === "denied") {
      addIssue(issues, explainMessagingFailure("weixin", input.qrStatus === "expired" ? "二维码已过期" : "二维码已拒绝"));
    }
    const weixinDmPolicy = (configured.WEIXIN_DM_POLICY?.value ?? configured.WEIXIN_DM_POLICY?.redactedValue)?.trim().toLowerCase();
    if (hasRequiredCredential && weixinDmPolicy === "allowlist" && !isConfigured(configured, "WEIXIN_ALLOWED_USERS")) {
      addIssue(issues, {
        level: "warn",
        title: "微信允许用户列表为空",
        detail: "白名单模式下如果没有写入扫码用户，私聊消息会被过滤。",
        nextStep: "重新扫码后保存，或在额外允许用户里补充微信 user_id。",
      });
    }
  }

  if (issues.length === 0) {
    addIssue(issues, {
      level: "ok",
      title: "暂未发现明显问题",
      detail: "当前页面的状态没有显示配置缺失或运行错误。",
      nextStep: `点击“检测${platformLabel}连接”，再去${platformLabel}私聊机器人发送 hi 验证。`,
    });
  }

  return {
    kind: "hermes-im-onboarding-diagnosis",
    version: 1,
    generatedAt: new Date().toISOString(),
    platform: input.platform,
    platformLabel,
    currentProfile: input.currentProfile?.trim() || "unknown",
    hermesHome: input.hermesHome ?? input.statusData?.hermes_home ?? null,
    envPath: input.envPath ?? input.statusData?.env_path ?? null,
    gateway: {
      running: input.statusData?.gateway_running,
      state: input.statusData?.gateway_state ?? null,
      platformState: statusPlatform?.state ?? null,
      platformErrorCode: statusPlatform?.error_code ?? null,
      platformErrorMessage: statusPlatform?.error_message ?? null,
      updatedAt: statusPlatform?.updated_at ?? null,
    },
    officialPlatform: {
      available: input.platformInfo !== undefined && input.platformInfo !== null,
      enabled: input.platformInfo?.enabled,
      configured: input.platformInfo?.configured,
      gatewayRunning: input.platformInfo?.gateway_running,
      state: input.platformInfo?.state ?? null,
      errorCode: input.platformInfo?.error_code ?? null,
      errorMessage: input.platformInfo?.error_message ?? null,
      homeChannel: input.platformInfo?.home_channel?.chat_id ? "已设置" : null,
      envVars: input.platformInfo?.env_vars?.map((item) => ({
        key: item.key,
        required: item.required,
        isSet: item.is_set,
        redactedValue: safeDiagnosticValue(item.key, item.redacted_value),
        advanced: item.advanced,
      })),
    },
    onboarding: {
      qrStatus: input.qrStatus ?? null,
      qrMessage: input.qrMessage ?? null,
      credentialReturned: Boolean(input.credential),
      lastApplyOk: input.applyResult?.ok ?? null,
      restartOk: input.applyResult?.restart.ok ?? null,
      restartMessage: input.applyResult?.restart.message ?? null,
    },
    configuration: {
      requiredKeys: DIAGNOSTIC_REQUIRED_KEYS[input.platform].map((key) => configuredKey(configured, key)),
      policyKeys: DIAGNOSTIC_POLICY_KEYS[input.platform].map((key) => configuredKey(configured, key)),
    },
    test: {
      ran: Boolean(input.testResult || input.testError),
      ok: input.testResult?.ok ?? null,
      state: input.testResult?.state ?? null,
      message: testMessage ?? null,
    },
    issues,
  };
}

export function buildImDiagnosticPrompt(bundle: ImDiagnosticBundle): string {
  return `你是 Hermes Agent 的消息平台接入排障助手。请根据下面的诊断信息，帮助用户排查 ${bundle.platformLabel} 接入失败问题。

要求：
1. 不要展示、索要或还原 token、secret、cookie、完整 user_id/open_id 等敏感信息。
2. 先判断最可能的阻断点，再给出最多 3 个下一步操作，每一步都要能在桌面端或平台后台完成。
3. 如果是飞书，优先检查应用发布、机器人能力、消息事件订阅、收发消息权限和允许用户列表。
4. 如果是微信，优先检查二维码是否过期、扫码是否确认、iLink 服务是否可用、扫码用户是否写入允许列表、网关是否已重启。
5. 如果是钉钉，优先检查扫码是否完成、企业管理员是否审批、密钥是否有效、网络或代理是否能连上钉钉、对方是否已被允许使用。
6. 如果是企业微信，优先检查 Bot ID / Secret 是否有效（wecom_auth_failed）、是否多端同挂同一个机器人被顶掉（wecom_kicked）、网络或代理能否连上 openws.work.weixin.qq.com（wecom_ws_disconnected）、用户是否已私聊发“你好”并在桌面端点“允许”、群聊是否显式开启了 WECOM_GROUP_POLICY=open。
7. 如果是 QQ，优先检查 AppID / AppSecret 与当前出口公网 IP 白名单（qq_auth_failed）、是否开通私聊与群聊 @ 事件权限（qq_intent_not_authorized / 4014）、是否将测试 QQ 号/测试群加入沙箱或已发布上线（qq_bot_offline_or_sandbox / 4914）、机器人是否被封禁（qq_bot_banned / 4915）、网络与长连接是否波动（qq_ws_disconnected），以及群聊是否显式开启了 QQ_GROUP_POLICY=open。
8. 如果是 Telegram，优先检查 Bot Token 是否有效（telegram_auth_error）、是否多端同时轮询导致冲突（telegram_polling_conflict）、网络或代理能否连上 api.telegram.org（telegram_network_error），以及是否已放行用户或填写数字用户 ID 白名单。
9. 如果证据不足，请让用户回到接入页点击“检测连接”或核对凭据，不要让用户执行复杂命令。

诊断信息 JSON：
\`\`\`json
${JSON.stringify(bundle, null, 2)}
\`\`\``;
}
