import { describe, expect, it } from "vitest";
import type { OAuthProvider } from "@hermes/protocol";
import {
  buildOAuthDisconnectConfirm,
  formatOAuthDisconnectFeedback,
  supportsSplitOAuthSignOut,
} from "./oauth-disconnect";

const GOOGLE_PROVIDER: OAuthProvider = {
  id: "google-ai-ultra",
  name: "Google AI Ultra",
  flow: "pkce",
  split_sign_out: true,
  connections_url: "https://myaccount.google.com/connections",
  status: {
    logged_in: true,
    account_email: "ultra@example.com",
    accounts: [{ email: "a@example.com" }, { email: "b@example.com" }],
  },
};

describe("oauth-disconnect helpers", () => {
  it("recognizes split_sign_out providers and google-ai-ultra", () => {
    expect(supportsSplitOAuthSignOut(GOOGLE_PROVIDER)).toBe(true);
    expect(
      supportsSplitOAuthSignOut({
        id: "google-ai-ultra",
        name: "Google AI Ultra",
        flow: "pkce",
        status: { logged_in: true },
      }),
    ).toBe(true);
    expect(
      supportsSplitOAuthSignOut({
        id: "openai-codex",
        name: "ChatGPT",
        flow: "device_code",
        status: { logged_in: true },
      }),
    ).toBe(false);
  });

  it("defaults split providers to explicit sign_out mode instead of omitting mode", () => {
    const signOut = buildOAuthDisconnectConfirm(GOOGLE_PROVIDER, "Google AI Ultra");
    expect(signOut.mode).toBe("sign_out");
    expect(signOut.danger).toBe(false);
    expect(signOut.body).toContain("不会吊销服务商远端授权");

    const revoke = buildOAuthDisconnectConfirm(GOOGLE_PROVIDER, "Google AI Ultra", "disconnect");
    expect(revoke.mode).toBe("disconnect");
    expect(revoke.danger).toBe(true);
    expect(revoke.body).toContain("全部 2 个已登录账号");
  });

  it("surfaces warning feedback when remote revocation returns revoked: false", () => {
    const feedback = formatOAuthDisconnectFeedback(
      GOOGLE_PROVIDER,
      "Google AI Ultra",
      "disconnect",
      {
        ok: true,
        provider: "google-ai-ultra",
        mode: "disconnect",
        revoked: false,
        revoke_error: "timeout",
      },
    );
    expect(feedback).toMatchObject({
      tone: "warning",
      message: "已清除本地登录，但远端授权未能吊销，请联网后或在服务商后台手动撤销。",
      detail: "timeout",
      connectionsUrl: "https://myaccount.google.com/connections",
    });
  });

  it("does not report revoke failure for local sign_out mode", () => {
    const feedback = formatOAuthDisconnectFeedback(
      GOOGLE_PROVIDER,
      "Google AI Ultra",
      "sign_out",
      {
        ok: true,
        provider: "google-ai-ultra",
        mode: "sign_out",
        revoked: false,
      },
    );
    expect(feedback?.tone).toBe("info");
    expect(feedback?.message).toContain("未吊销服务商远端授权");
  });
});
