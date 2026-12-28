import type { OAuthDisconnectResponse, OAuthProvider } from "@hermes/protocol";

export type OAuthDisconnectMode = "sign_out" | "disconnect";

export function supportsSplitOAuthSignOut(provider: OAuthProvider): boolean {
  return provider.split_sign_out === true || provider.id === "google-ai-ultra";
}

export interface OAuthDisconnectConfirmSpec {
  title: string;
  body: string;
  confirmLabel: string;
  danger: boolean;
  mode?: OAuthDisconnectMode;
}

export function buildOAuthDisconnectConfirm(
  provider: OAuthProvider,
  displayName: string,
  mode?: OAuthDisconnectMode,
): OAuthDisconnectConfirmSpec {
  const split = supportsSplitOAuthSignOut(provider);
  const effectiveMode: OAuthDisconnectMode | undefined =
    mode ?? (split ? "sign_out" : undefined);
  const accountCount = Array.isArray(provider.status.accounts)
    ? provider.status.accounts.length
    : 0;

  if (effectiveMode === "disconnect") {
    const scopeNote =
      accountCount > 1
        ? `这会清除当前档案中该服务商的全部本地凭据，并尝试在服务商远端吊销全部 ${accountCount} 个已登录账号的授权。`
        : "这会清除当前档案中该服务商的全部本地凭据，并尝试在服务商远端吊销所有已登录账号的授权。";
    const label = provider.disconnect_label?.trim() || "撤销授权";
    return {
      title: label,
      body:
        provider.disconnect_confirm?.trim() ||
        `确定撤销 ${displayName} 的远端授权吗？${scopeNote}`,
      confirmLabel: label,
      danger: true,
      mode: "disconnect",
    };
  }

  if (effectiveMode === "sign_out") {
    const label = provider.sign_out_label?.trim() || "退出登录";
    return {
      title: label,
      body:
        provider.sign_out_confirm?.trim() ||
        `确定仅退出 ${displayName} 的本地登录吗？这只会清除当前档案的本地凭据，不会吊销服务商远端授权；退出后需重新登录才能使用其模型。`,
      confirmLabel: label,
      danger: false,
      mode: "sign_out",
    };
  }

  return {
    title: "退出登录",
    body: `确定退出 ${displayName} 的登录吗？退出后需要重新登录才能使用它的模型。`,
    confirmLabel: "退出登录",
    danger: true,
    mode: undefined,
  };
}

export interface OAuthDisconnectFeedback {
  tone: "warning" | "info" | "success" | "danger";
  title: string;
  message: string;
  detail?: string;
  connectionsUrl?: string;
  connectionsLabel?: string;
}

export function formatOAuthDisconnectFeedback(
  provider: OAuthProvider,
  displayName: string,
  requestedMode: OAuthDisconnectMode | undefined,
  response: OAuthDisconnectResponse | undefined,
): OAuthDisconnectFeedback | null {
  if (!response) return null;
  const effectiveMode = response.mode ?? requestedMode;
  const connectionsUrl = response.connections_url || provider.connections_url || undefined;
  const connectionsLabel = provider.connections_label?.trim() || "前往服务商后台";

  // 仅本地退出（sign_out）不会尝试远端吊销，不报吊销失败告警。
  if (effectiveMode === "sign_out") {
    return {
      tone: "info",
      title: `已退出 ${displayName}`,
      message: "已清除当前档案的本地登录凭据，未吊销服务商远端授权。",
    };
  }

  // 后端明确返回 revoked: false 时必须如实告知用户，不可伪装为完全吊销成功。
  if (response.revoked === false) {
    return {
      tone: "warning",
      title: `${displayName} 远端授权未能吊销`,
      message: "已清除本地登录，但远端授权未能吊销，请联网后或在服务商后台手动撤销。",
      detail: response.revoke_error?.trim() || undefined,
      connectionsUrl,
      connectionsLabel,
    };
  }

  if (effectiveMode === "disconnect" && response.revoked === true) {
    return {
      tone: "success",
      title: `已撤销 ${displayName} 授权`,
      message: "已清除本地登录并吊销远端授权。",
    };
  }

  return null;
}

export function formatOAuthDisconnectError(
  displayName: string,
  error: unknown,
): OAuthDisconnectFeedback {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  return {
    tone: "danger",
    title: `${displayName} 退出登录失败`,
    message: detail || "请稍后重试。",
  };
}
