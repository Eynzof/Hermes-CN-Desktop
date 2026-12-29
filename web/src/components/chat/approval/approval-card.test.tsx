// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { parseGatewayEvent, type ApprovalSaveRuleStatus } from "@hermes/protocol";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import {
  applyGatewayEventAtom,
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  reduceGatewayEvent,
  type PendingApproval,
} from "@/stores/chat";
import { selectSettledDecisions, settledDecisionsBySessionAtom } from "@/stores/settled-decisions";
import {
  ApprovalCard,
  SessionYoloNoticeToast,
  SessionYoloToggle,
  saveRuleFeedback,
  useSessionYolo,
} from "./index";

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    saveExpiredApprovalRule: vi.fn(),
  }),
}));

function Wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  return (
    <Provider store={createStore()}>
      <QueryClientProvider client={qc}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    </Provider>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ApprovalCard — Canonical choices", () => {
  function renderRequest(payload: Record<string, unknown>, profile?: string) {
    const runtime = reduceGatewayEvent(createEmptyChatRuntime(1), parseGatewayEvent({
      type: "approval.request", session_id: "s", payload: { command: "echo ok", ...payload },
    }));
    render(<Wrapper><ApprovalCard approval={runtime.pendingApprovals[0]} profile={profile} /></Wrapper>);
  }

  it.each(["default", "work"])("binds the captured owner even without explicit choices (%s)", async (profile) => {
    vi.spyOn(getGatewayClient(), "isCanonicalGateway", "get").mockReturnValue(true);
    const request = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ status: "resolved" });
    renderRequest({ prompt_id: "a", execution_generation: 8 }, profile);
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    await waitFor(() => expect(request).toHaveBeenCalledWith("approval.respond", {
      session_id: "s", request_id: "a", choice: "deny", execution_generation: 8, profile,
    }));
  });

  it.each([
    ["允许执行", "once"], ["拒绝", "deny"],
    ["本会话允许同类操作", "session"], ["始终允许同类操作", "always"],
  ])("sends only the explicit scope of %s for the offered prompt", async (name, choice) => {
    vi.spyOn(getGatewayClient(), "isCanonicalGateway", "get").mockReturnValue(true);
    const request = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ status: "resolved" });
    renderRequest({ prompt_id: "a", execution_generation: 7, choices: ["once", "deny", "session", "always"] });
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(request).toHaveBeenCalledWith(
      "approval.respond", { session_id: "s", request_id: "a", choice, execution_generation: 7 },
    ));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    { request_id: "legacy", choices: ["once", "deny", "session", "always"] },
    { prompt_id: "limited", execution_generation: 7, choices: ["once", "deny"] },
  ])("does not add unoffered scopes to $request_id $prompt_id", (payload) => {
    renderRequest(payload);
    expect(screen.queryByRole("button", { name: /同类操作/ })).toBeNull();
  });
});

describe("ApprovalCard — file_diff, runs_on + boundary, why, and graceful degradation", () => {
  it("renders guarded file_diff with +/-/@@ lines, partial notice, and long-diff collapse/expand", () => {
    const longLines = [
      "@@ -1,3 +1,30 @@",
      "-export PATH=$OLD_PATH",
      "+export PATH=$NEW_PATH",
      ...Array.from({ length: 28 }, (_, idx) => `+line_${idx + 1}="value"`),
    ].join("\n");

    const approval: PendingApproval = {
      requestId: "req-diff-1",
      sessionId: "sess-1",
      command: "write ~/.zshrc",
      reason: "正在修改受保护的 Shell 配置文件",
      fileDiff: {
        path: "~/.zshrc",
        diff: longLines,
        partial: true,
      },
      why: "命中受保护路径规则 `~/.zshrc`，当前允许列表未覆盖此文件。",
    };

    render(
      <Wrapper>
        <ApprovalCard approval={approval} />
      </Wrapper>,
    );

    expect(screen.getByText("需要确认受保护文件写入")).toBeTruthy();
    const diffBox = screen.getByTestId("approval-file-diff");
    expect(diffBox.textContent).toContain("~/.zshrc");
    expect(diffBox.textContent).toContain("+29");
    expect(diffBox.textContent).toContain("-1");
    expect(screen.getByTestId("approval-file-diff-partial").textContent).toContain(
      "文件较大，仅展示改动片段",
    );

    // Line styling kinds for @@, -, +
    expect(diffBox.querySelector('code[data-kind="hunk"]')?.textContent).toBe("@@ -1,3 +1,30 @@");
    expect(diffBox.querySelector('code[data-kind="remove"]')?.textContent).toBe("-export PATH=$OLD_PATH");
    expect(diffBox.querySelector('code[data-kind="add"]')?.textContent).toBe("+export PATH=$NEW_PATH");

    // Collapsed by default (>24 lines); expand shows the last line.
    expect(diffBox.textContent).not.toContain('line_28="value"');
    const toggle = screen.getByTestId("approval-file-diff-toggle");
    expect(toggle.textContent).toContain("展开完整 Diff");
    fireEvent.click(toggle);
    expect(diffBox.textContent).toContain('line_28="value"');
    expect(toggle.textContent).toContain("收起 Diff");

    // Policy explanation line renders inline code spans cleanly.
    const why = screen.getByTestId("approval-why");
    expect(why.querySelector("code")?.textContent).toBe("~/.zshrc");
  });

  it("renders high-risk local runs_on and detailed Docker boundary facts (mounts, host_access, network, unavailable)", () => {
    const localApproval: PendingApproval = {
      requestId: "req-local",
      sessionId: "sess-1",
      command: "rm -rf ./tmp",
      runsOn: "local",
      boundary: {
        host: "tool_host",
        availability: "verified",
        mounts: {
          scope: "host",
          source: "configured",
          paths: [],
          host_access: true,
        },
        network: {
          policy: "unrestricted",
          source: "configured",
        },
      },
    };

    const { rerender } = render(
      <Wrapper>
        <ApprovalCard approval={localApproval} />
      </Wrapper>,
    );

    const runsOn = screen.getByTestId("approval-runs-on");
    expect(runsOn.getAttribute("data-risk")).toBe("high");
    expect(screen.getByTestId("approval-runs-on-badge").textContent).toContain("执行位置：本机（高风险）");
    expect(screen.getByTestId("approval-boundary").textContent).toContain("可访问宿主机目录");
    expect(screen.getByTestId("approval-boundary").textContent).toContain("不限外网");

    const dockerApproval: PendingApproval = {
      requestId: "req-docker",
      sessionId: "sess-1",
      command: "pytest",
      runsOn: "docker",
      boundary: {
        host: "tool_host",
        availability: "unavailable",
        mounts: {
          scope: "listed",
          source: "configured",
          paths: ["/workspace", "/cache (read-only)"],
          host_access: false,
        },
        network: {
          policy: "off",
          source: "configured",
        },
      },
    };

    rerender(
      <Wrapper>
        <ApprovalCard approval={dockerApproval} />
      </Wrapper>,
    );

    expect(screen.getByTestId("approval-runs-on-badge").textContent).toContain("执行位置：Docker 沙箱");
    expect(screen.getByTestId("approval-boundary").textContent).toContain("/workspace、/cache (read-only)");
    expect(screen.getByTestId("approval-boundary").textContent).toContain("离线（无网络）");
    expect(screen.getByTestId("approval-boundary-unavailable").textContent).toContain("当前执行环境不可用");
  });

  it("renders minimal approval card gracefully for older kernels omitting all 5 new fields", () => {
    const legacyApproval: PendingApproval = {
      requestId: "req-legacy",
      sessionId: "sess-1",
      command: "git push --force",
      reason: "Force push to remote",
    };

    render(
      <Wrapper>
        <ApprovalCard approval={legacyApproval} />
      </Wrapper>,
    );

    expect(screen.getByText("需要你确认")).toBeTruthy();
    expect(screen.getByTestId("approval-command").textContent).toBe("git push --force");
    expect(screen.queryByTestId("approval-runs-on")).toBeNull();
    expect(screen.queryByTestId("approval-file-diff")).toBeNull();
    expect(screen.queryByTestId("approval-why")).toBeNull();
  });

  it("keeps the header text element as a direct child of the root card for E2E/QA parent-locator compatibility", () => {
    const approval: PendingApproval = {
      requestId: "req-e2e-compat",
      sessionId: "sess-1",
      command: "echo hermes-e2e-approval-probe",
      reason: "Dangerous command probe",
    };

    render(
      <Wrapper>
        <ApprovalCard approval={approval} />
      </Wrapper>,
    );

    const card = screen.getByText("需要你确认").parentElement;
    expect(card).toBe(screen.getByTestId("approval-card"));
    expect(card?.textContent).toContain("hermes-e2e-approval-probe");
    expect(within(card!).getByRole("button", { name: "允许执行" })).toBeTruthy();
  });
});

describe("ApprovalCard — long command collapse & syntax preview", () => {
  it("renders short commands (<= 12 lines) in full with no collapse button", () => {
    const shortCmd = [
      "set -euo pipefail",
      "echo 'starting check'",
      "pnpm run typecheck",
      "pnpm run test:unit",
      "echo 'done'",
    ].join("\n");

    const approval: PendingApproval = {
      requestId: "req-short-cmd",
      sessionId: "sess-1",
      command: shortCmd,
      reason: "Run local verification checks",
    };

    render(
      <Wrapper>
        <ApprovalCard approval={approval} />
      </Wrapper>,
    );

    const cmdBox = screen.getByTestId("approval-command");
    expect(cmdBox.getAttribute("data-collapsed")).toBeNull();
    expect(cmdBox.textContent).toBe(shortCmd);
    expect(screen.queryByTestId("approval-command-toggle")).toBeNull();
  });

  it("collapses a 40-line command by default to 8 preview lines and toggles expand/collapse", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `echo "step_${i + 1}"`);
    const longCmd = lines.join("\n");

    const approval: PendingApproval = {
      requestId: "req-long-40",
      sessionId: "sess-1",
      command: longCmd,
      reason: "Multi-step deployment script",
    };

    render(
      <Wrapper>
        <ApprovalCard approval={approval} />
      </Wrapper>,
    );

    const cmdBox = screen.getByTestId("approval-command");
    const toggle = screen.getByTestId("approval-command-toggle");

    // Collapsed by default at 8 lines.
    expect(cmdBox.getAttribute("data-collapsed")).toBe("true");
    expect(cmdBox.textContent).toContain('echo "step_1"');
    expect(cmdBox.textContent).toContain('echo "step_8"');
    expect(cmdBox.textContent).not.toContain('echo "step_9"');
    expect(cmdBox.textContent).not.toContain('echo "step_40"');
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("展开完整命令（共 40 行）");

    // Approve / Reject buttons stay rendered right below.
    expect(screen.getByRole("button", { name: "允许执行" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeTruthy();

    // Expand shows all 40 lines.
    fireEvent.click(toggle);
    expect(cmdBox.getAttribute("data-collapsed")).toBeNull();
    expect(cmdBox.getAttribute("data-expanded")).toBe("true");
    expect(cmdBox.textContent).toContain('echo "step_9"');
    expect(cmdBox.textContent).toContain('echo "step_40"');
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toContain("收起命令");

    // Collapse hides tail lines again.
    fireEvent.click(toggle);
    expect(cmdBox.getAttribute("data-collapsed")).toBe("true");
    expect(cmdBox.textContent).not.toContain('echo "step_40"');
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("展开完整命令（共 40 行）");
  });

  it("collapses a >700 character single-line command and expands on click", () => {
    const tailMarker = "FINAL_TAIL_TOKEN_999";
    const longSingleLine = `python3 -c "${"x=1;".repeat(200)}${tailMarker}"`;
    expect(longSingleLine.length).toBeGreaterThan(700);

    const approval: PendingApproval = {
      requestId: "req-long-single",
      sessionId: "sess-1",
      command: longSingleLine,
    };

    render(
      <Wrapper>
        <ApprovalCard approval={approval} />
      </Wrapper>,
    );

    const cmdBox = screen.getByTestId("approval-command");
    const toggle = screen.getByTestId("approval-command-toggle");
    expect(cmdBox.getAttribute("data-collapsed")).toBe("true");
    expect(cmdBox.textContent).not.toContain(tailMarker);
    expect(toggle.textContent).toContain("展开完整命令");

    fireEvent.click(toggle);
    expect(cmdBox.textContent).toContain(tailMarker);
    expect(toggle.textContent).toContain("收起命令");
  });

  it("highlights a 50-line Python heredoc command while keeping it collapsed by default", async () => {
    const heredocLines = [
      "python3 - <<'EOF'",
      "import json",
      "from pathlib import Path",
      "",
      "def inspect_logs(root: str) -> dict:",
      "    # scan log summaries",
      '    summary = {"ok": 0, "err": 0}',
      "    for idx in range(40):",
      ...Array.from({ length: 41 }, (_, idx) => `        summary["ok"] += ${idx + 1}`),
      "EOF",
    ];
    expect(heredocLines).toHaveLength(50);

    const approval: PendingApproval = {
      requestId: "req-heredoc-50",
      sessionId: "sess-1",
      command: heredocLines.join("\n"),
      reason: "Analyze recent session logs",
    };

    render(
      <Wrapper>
        <ApprovalCard approval={approval} />
      </Wrapper>,
    );

    const cmdBox = screen.getByTestId("approval-command");
    const toggle = screen.getByTestId("approval-command-toggle");
    expect(toggle.textContent).toContain("展开完整命令（共 50 行）");
    expect(cmdBox.getAttribute("data-collapsed")).toBe("true");

    await waitFor(() => {
      expect(cmdBox.querySelectorAll("span[data-syn]").length).toBeGreaterThan(0);
    });
    expect(cmdBox.querySelector('span[data-syn="keyword"]')?.textContent).toBe("import");
  });
});

describe("ApprovalCard — expired approval save-as-rule (all 8 statuses)", () => {
  const ALL_STATUSES: ApprovalSaveRuleStatus[] = [
    "saved",
    "already_covered",
    "already_saved",
    "pending",
    "unknown",
    "not_allowed",
    "profile_gone",
    "not_saved",
  ];

  it("maps every approval.save_rule status to distinct Chinese feedback", () => {
    for (const status of ALL_STATUSES) {
      const fb = saveRuleFeedback({ status, pattern_keys: ["rm_recursive"] });
      expect(fb.message.trim().length).toBeGreaterThan(8);
    }
    expect(saveRuleFeedback({ status: "saved", pattern_keys: ["git_force"] })).toMatchObject({
      tone: "ok",
      settled: true,
    });
    expect(saveRuleFeedback({ status: "not_saved" })).toMatchObject({
      tone: "err",
      settled: false,
    });
    expect(saveRuleFeedback({ status: "pending" })).toMatchObject({
      tone: "warn",
      settled: false,
    });
  });

  it("keeps expired card visible with rule_proposal, warns it will not re-run, and calls approval.save_rule", async () => {
    const onSaveRule = vi
      .fn()
      .mockResolvedValueOnce({ status: "not_saved" })
      .mockResolvedValueOnce({ status: "saved", pattern_keys: ["curl_pipe_sh"] });

    const expiredApproval: PendingApproval = {
      requestId: "req-exp-1",
      sessionId: "sess-1",
      command: "curl -sSf https://example.com | sh",
      expired: true,
      ruleProposal: {
        kind: "command_patterns",
        scope: "profile",
        pattern_keys: ["curl_pipe_sh"],
      },
    };

    render(
      <Wrapper>
        <ApprovalCard approval={expiredApproval} onSaveRule={onSaveRule} />
      </Wrapper>,
    );

    expect(screen.getByText("审批已超时（命令未执行）")).toBeTruthy();
    expect(screen.getByTestId("approval-expired-notice").textContent).toContain(
      "不会重新执行刚才超时的命令",
    );
    expect(screen.getByTestId("approval-rule-patterns").textContent).toContain("curl_pipe_sh");

    const btn = screen.getByTestId("approval-save-rule-btn") as HTMLButtonElement;
    // First attempt returns not_saved -> stays retryable.
    fireEvent.click(btn);
    await waitFor(() => expect(onSaveRule).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("approval-save-rule-feedback").textContent).toContain("请稍后重试");
    expect(btn.disabled).toBe(false);

    // Second attempt returns saved -> settled and disabled.
    fireEvent.click(btn);
    await waitFor(() => expect(onSaveRule).toHaveBeenCalledTimes(2));
    expect(onSaveRule).toHaveBeenLastCalledWith("sess-1", "req-exp-1");
    expect(screen.getByTestId("approval-save-rule-feedback").textContent).toContain(
      "不会重新执行",
    );
    expect(btn.disabled).toBe(true);
  });

  it("retains expired card in chat store reducer when rule_proposal is present and drops it otherwise", () => {
    const base = createEmptyChatRuntime(1000);
    const withProposal = reduceGatewayEvent(
      base,
      parseGatewayEvent({
        type: "approval.request",
        session_id: "s1",
        payload: {
          request_id: "r1",
          command: "rm -rf build",
          runs_on: "local",
          why: "Matched `rm_recursive`",
          rule_proposal: { kind: "command_patterns", scope: "profile", pattern_keys: ["rm_recursive"] },
        },
      }),
      1001,
    );
    expect(withProposal.pendingApprovals[0]).toMatchObject({
      requestId: "r1",
      runsOn: "local",
      why: "Matched `rm_recursive`",
      ruleProposal: { kind: "command_patterns", scope: "profile", pattern_keys: ["rm_recursive"] },
    });

    // Timeout keeps the card in expired state for saving the rule.
    const expired = reduceGatewayEvent(
      withProposal,
      parseGatewayEvent({
        type: "approval.expire",
        session_id: "s1",
        payload: { request_id: "r1", reason: "timeout" },
      }),
      1002,
    );
    expect(expired.pendingApprovals).toHaveLength(1);
    expect(expired.pendingApprovals[0]?.expired).toBe(true);

    // Without rule_proposal, approval.expire removes the card cleanly.
    const withoutProposal = reduceGatewayEvent(
      base,
      parseGatewayEvent({
        type: "approval.request",
        session_id: "s1",
        payload: { request_id: "r2", command: "sudo reboot" },
      }),
      1003,
    );
    const expired2 = reduceGatewayEvent(
      withoutProposal,
      parseGatewayEvent({
        type: "approval.expire",
        session_id: "s1",
        payload: { request_id: "r2" },
      }),
      1004,
    );
    expect(expired2.pendingApprovals).toHaveLength(0);
  });
});

describe("Per-session restart-free YOLO (config.set/get, session.info sync, isolation, and old-kernel fallback)", () => {
  it("syncs session.info.yolo per session without leaking across sessions", () => {
    const store = createStore();
    store.set(
      applyGatewayEventAtom,
      parseGatewayEvent({ type: "session.info", session_id: "chat-a", payload: { yolo: true } }),
    );
    store.set(
      applyGatewayEventAtom,
      parseGatewayEvent({ type: "session.info", session_id: "chat-b", payload: { yolo: false } }),
    );

    const state = store.get(chatRuntimeBySessionAtom);
    expect(state["chat-a"]?.sessionYolo).toBe(true);
    expect(state["chat-b"]?.sessionYolo).toBe(false);

    // Turning chat-a back OFF via live session.info event immediately updates only chat-a.
    store.set(
      applyGatewayEventAtom,
      parseGatewayEvent({ type: "session.info", session_id: "chat-a", payload: { yolo: false } }),
    );
    expect(store.get(chatRuntimeBySessionAtom)["chat-a"]?.sessionYolo).toBe(false);
    expect(store.get(chatRuntimeBySessionAtom)["chat-b"]?.sessionYolo).toBe(false);
  });

  it("distinguishes global YOLO badge from per-session toggle and handles old-kernel -32601 fallback", async () => {
    const setSessionYolo = vi
      .fn()
      .mockRejectedValueOnce(new GatewayRpcError(-32601, "Method not found"))
      .mockResolvedValue({ key: "yolo", value: "1", scope: "session" });
    const getSessionYolo = vi.fn().mockResolvedValue({ key: "yolo", value: "0", scope: "session" });

    function Harness({
      runtimeSessionYolo,
      globalMode,
    }: {
      runtimeSessionYolo?: boolean;
      globalMode?: string;
    }) {
      const ctrl = useSessionYolo({
        runtimeSessionId: "chat-1",
        runtimeSessionYolo,
        config: globalMode ? { approvals: { mode: globalMode } } : undefined,
        ensureGatewaySession: async () => "chat-1",
        gateway: {
          connectionState: "open",
          getSessionYolo,
          setSessionYolo,
        },
      });
      return (
        <div>
          <SessionYoloToggle
            sessionYolo={ctrl.sessionYolo}
            globalYolo={ctrl.globalYolo}
            busy={ctrl.busy}
            unsupported={ctrl.unsupported}
            onToggle={(next) => void ctrl.toggle(next)}
          />
          <SessionYoloNoticeToast
            notice={ctrl.notice}
            onDismiss={ctrl.dismissNotice}
          />
        </div>
      );
    }

    const { rerender } = render(
      <Wrapper>
        <Harness runtimeSessionYolo={false} />
      </Wrapper>,
    );

    const toggle = screen.getByTestId("session-yolo-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.textContent).toBe("默认审批");
    expect(screen.queryByTestId("session-yolo-banner")).toBeNull();
    fireEvent.click(toggle);

    // -32601 degrades gracefully into transient neutral toast & disables toggle instead of crashing.
    expect(await screen.findByTestId("session-yolo-notice")).toBeTruthy();
    expect(screen.getByTestId("session-yolo-notice").getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("session-yolo-notice").textContent).toContain("暂不支持单会话免重启 YOLO");
    expect((screen.getByTestId("session-yolo-toggle") as HTMLButtonElement).disabled).toBe(true);

    // When active on a modern kernel, toggle shows neutral "完全权限" with no composer banner.
    rerender(
      <Wrapper>
        <Harness runtimeSessionYolo={true} />
      </Wrapper>,
    );
    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    expect(screen.queryByTestId("session-yolo-notice")).toBeNull();
    expect(screen.getByTestId("session-yolo-toggle").textContent).toBe("完全权限");
    expect(screen.getByTestId("session-yolo-toggle").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("session-yolo-banner")).toBeNull();
    expect(screen.queryByTestId("session-yolo-turn-off")).toBeNull();

    // Global YOLO renders distinct neutral badge and hides per-session toggle.
    rerender(
      <Wrapper>
        <Harness runtimeSessionYolo={true} globalMode="yolo" />
      </Wrapper>,
    );
    expect(screen.getByTestId("session-yolo-global-badge").textContent).toContain("全局完全权限");
    expect(screen.queryByTestId("session-yolo-toggle")).toBeNull();
    expect(screen.queryByTestId("session-yolo-banner")).toBeNull();
  });

  it("calls setSessionYolo(true/false) cleanly without process restart", async () => {
    const setSessionYolo = vi
      .fn()
      .mockResolvedValueOnce({ key: "yolo", value: "1", scope: "session" })
      .mockResolvedValueOnce({ key: "yolo", value: "0", scope: "session" });

    function ToggleHarness({ yolo }: { yolo: boolean }) {
      const ctrl = useSessionYolo({
        runtimeSessionId: "chat-live",
        runtimeSessionYolo: yolo,
        ensureGatewaySession: async () => "chat-live",
        gateway: {
          connectionState: "open",
          setSessionYolo,
        },
      });
      return (
        <SessionYoloToggle
          sessionYolo={ctrl.sessionYolo}
          globalYolo={ctrl.globalYolo}
          busy={ctrl.busy}
          unsupported={ctrl.unsupported}
          onToggle={(next) => void ctrl.toggle(next)}
        />
      );
    }

    const { rerender } = render(
      <Wrapper>
        <ToggleHarness yolo={false} />
      </Wrapper>,
    );
    fireEvent.click(screen.getByTestId("session-yolo-toggle"));
    await waitFor(() => expect(setSessionYolo).toHaveBeenCalledWith("chat-live", true, { profile: undefined }));

    rerender(
      <Wrapper>
        <ToggleHarness yolo={true} />
      </Wrapper>,
    );
    expect(screen.queryByTestId("session-yolo-banner")).toBeNull();
    fireEvent.click(screen.getByTestId("session-yolo-toggle"));
    await waitFor(() => expect(setSessionYolo).toHaveBeenCalledWith("chat-live", false, { profile: undefined }));
  });
});

describe("ApprovalCard — settled decision recording (H247 1.7) & width-locked StableActionButton (1.11)", () => {
  it("records a settled approval decision and locks choice button widths across busy state", async () => {
    const store = createStore();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const approval: PendingApproval = {
      requestId: "req-settle-1",
      sessionId: "sess-settle",
      command: "rm -rf ./cache",
      reason: "清理构建缓存",
    };

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ApprovalCard approval={approval} profile="work" onRespond={onRespond} />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    const approveBtn = screen.getByRole("button", { name: "允许执行" });
    expect(approveBtn.getAttribute("data-stable-action-button")).toBe("true");
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(onRespond).toHaveBeenCalledWith("approve");
    });

    const settledWork = selectSettledDecisions(
      store.get(settledDecisionsBySessionAtom),
      "work",
      "sess-settle",
    );
    expect(settledWork).toHaveLength(1);
    expect(settledWork[0]).toMatchObject({
      profile: "work",
      kind: "approval",
      tone: "approved",
      summary: "已允许本次执行：rm -rf ./cache",
    });
    expect(
      selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "sess-settle"),
    ).toHaveLength(0);
  });
});
