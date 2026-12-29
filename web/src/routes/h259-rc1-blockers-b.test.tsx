// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail, SessionUsageResult } from "@hermes/protocol";
import { ArchivedSessionBanner } from "@/components/chat/archived-session-banner";
import { BtwPanel } from "@/components/chat/btw-panel";
import { ImSurfaceDock } from "@/components/chat/im-surface-dock";
import { WorkbenchFilterPopover } from "@/components/app-shell/workbench-filter-popover";
import { ReasoningEffortMenu } from "@/components/composer/reasoning-effort-menu";
import { NewChatProfilePicker } from "@/components/panel/new-chat-profile-picker";
import { ComposerModelButton } from "@/components/chat/goose-composer-reasoning";
import { HistorySessionRow } from "@/routes/history-row";
import { historyLoadFailureStatus } from "@/routes/detail-status";
import { COMMAND_PALETTE_COMMANDS } from "@/lib/command-palette";
import { SYSTEM_PALETTE_COMMANDS } from "@/lib/command-palette-capability-commands";
import { buildAuxiliarySlotPatch } from "@/lib/auxiliary-config";
import { useSessionModelConfirmation } from "@/hooks/use-session-model-confirmation";
import { recordSessionRouteAtom } from "@/stores/session-route";

const WEB_SRC = path.resolve(process.cwd(), "src");

function readWebSrc(relPath: string): string {
  const candidates = [
    path.resolve(WEB_SRC, relPath),
    path.resolve(process.cwd(), "web/src", relPath),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, "utf8");
    }
  }
  throw new Error(`Could not locate source file: ${relPath}`);
}

function cssRuleBlock(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "m"));
  return match?.[1] ?? "";
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("H259 BLK-03: composer dock overlays declare pointer-events: auto", () => {
  it("declares pointer-events: auto on BtwPanel, ArchivedSessionBanner, ImSurfaceDock, and sibling dock banners", () => {
    const btwCss = readWebSrc("components/chat/btw-panel.module.css");
    expect(cssRuleBlock(btwCss, ".collapsedBar")).toMatch(/pointer-events\s*:\s*auto/);
    expect(cssRuleBlock(btwCss, ".panel")).toMatch(/pointer-events\s*:\s*auto/);

    const archivedCss = readWebSrc("components/chat/archived-session-banner.module.css");
    expect(cssRuleBlock(archivedCss, ".banner")).toMatch(/pointer-events\s*:\s*auto/);

    const imDockCss = readWebSrc("components/chat/im-surface-dock.module.css");
    expect(cssRuleBlock(imDockCss, ".lockedDock")).toMatch(/pointer-events\s*:\s*auto/);
    expect(cssRuleBlock(imDockCss, ".detachedBanner")).toMatch(/pointer-events\s*:\s*auto/);

    // Audited siblings inside .composerArea retain pointer-events: auto
    const routeGuardCss = readWebSrc("components/chat/route-guard-banners.module.css");
    expect(cssRuleBlock(routeGuardCss, ".banner")).toMatch(/pointer-events\s*:\s*auto/);
    const queueCss = readWebSrc("components/composer/queue-panel.module.css");
    expect(cssRuleBlock(queueCss, ".panel")).toMatch(/pointer-events\s*:\s*auto/);
    const detailCss = readWebSrc("routes/detail.module.css");
    expect(cssRuleBlock(detailCss, ".stopStatus")).toMatch(/pointer-events\s*:\s*auto/);
  });

  it("renders BtwPanel, ArchivedSessionBanner, and ImSurfaceDock interactive controls inside a composerArea shell", () => {
    const onSetOpen = vi.fn();
    const onDismiss = vi.fn();
    const onRestore = vi.fn();
    const onFork = vi.fn();

    render(
      <div data-part="composer-area">
        <BtwPanel
          open
          items={[
            {
              id: "btw-1",
              question: "这个报错什么意思",
              answer: "这是测试回答",
              status: "complete",
              createdAt: 1,
            },
          ]}
          onSetOpen={onSetOpen}
          onDismiss={onDismiss}
        />
        <ArchivedSessionBanner archived onRestore={onRestore} />
        <ImSurfaceDock
          mode="detached"
          busy={false}
          stopping={false}
          forking={false}
          forkUnsupported={false}
          forkError={null}
          onStop={vi.fn()}
          onFork={onFork}
        />
      </div>,
    );

    fireEvent.click(screen.getByRole("button", { name: "收起侧边提问" }));
    expect(onSetOpen).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByTestId("archived-session-restore-btn"));
    expect(onRestore).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("im-fork-local-btn"));
    expect(onFork).toHaveBeenCalledTimes(1);
  });
});

describe("H259 MED-04: no unconditional native title on the 7 remaining popover triggers", () => {
  it("omits native title while preserving aria-label on WorkbenchFilterPopover trigger", () => {
    render(
      <MemoryRouter>
        <WorkbenchFilterPopover
          displayMode="standard"
          onDisplayModeChange={vi.fn()}
          sortMode="manual"
          onSortModeChange={vi.fn()}
          statusFilter="all"
          onStatusFilterChange={vi.fn()}
          liveCounts={{ running: 0, needsHuman: 0, total: 1 }}
        />
      </MemoryRouter>,
    );
    const trigger = screen.getByTestId("workbench-filter-trigger");
    expect(trigger.getAttribute("aria-label")).toBe("筛选与显示设置");
    expect(trigger.hasAttribute("title")).toBe(false);
  });

  it("omits native title while preserving aria-label on ReasoningEffortMenu trigger", () => {
    render(<ReasoningEffortMenu value="high" onSelect={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "思考强度：高" });
    expect(trigger.getAttribute("aria-label")).toBe("思考强度：高");
    expect(trigger.hasAttribute("title")).toBe(false);
  });

  it("omits native title while preserving aria-label on NewChatProfilePicker trigger", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NewChatProfilePicker
          profiles={["default", "coder"]}
          launchProfile="default"
          value="default"
          onChange={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole("button", { name: /新对话发给档案 default/ });
    expect(trigger.hasAttribute("title")).toBe(false);
  });

  it("omits native title while preserving aria-label on HistorySessionRow popover trigger", () => {
    render(
      <HistorySessionRow
        session={{
          id: "s1",
          title: "测试会话",
          model: "fake-model",
          source: "desktop",
          started_at: 1_700_000_000,
          ended_at: 1_700_000_010,
          message_count: 2,
          input_tokens: 10,
          output_tokens: 20,
          estimated_cost_usd: null,
        }}
        rowKey="default:s1"
        owner="default"
        visualState={{
          status: "completed",
          pendingHumanCount: 0,
          pendingApprovalCount: 0,
          waitingTaskCount: 0,
          interrupted: false,
        }}
        statusKind="done"
        bulkMode={false}
        bulkBusy={false}
        selected={false}
        pinned={false}
        unread={false}
        live={false}
        menuOpen={true}
        branching={false}
        archivedScope={false}
        workspacePath=""
        workspaceName=""
        updatedDisplay="刚刚"
        onSelect={vi.fn()}
        onToggleSelected={vi.fn()}
        onHover={vi.fn()}
        onLeave={vi.fn()}
        onOpenMenu={vi.fn()}
        onCloseMenu={vi.fn()}
        onTogglePin={vi.fn()}
        onRename={vi.fn()}
        onBranch={vi.fn()}
        onExport={vi.fn()}
        onArchive={vi.fn()}
        onUnarchive={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: "对话操作" });
    expect(trigger.hasAttribute("title")).toBe(false);
  });

  it("suppresses native title when ComposerModelButton popover/dialog is open while keeping aria-label", () => {
    const { rerender } = render(
      <ComposerModelButton
        className="btn"
        iconClassName="ico"
        modelNameClassName="name"
        modelPicker={{
          selected: { model: "gpt-6.2-sol", provider: "openai" },
          onSelect: async () => {},
        }}
        visibleModelOptions={null}
        modelText="gpt-6.2-sol"
        modelOpen={true}
        disabled={false}
        onToggle={vi.fn()}
        reasoningPicker={{ value: "high", onSelect: vi.fn() }}
      />,
    );
    const openBtn = screen.getByRole("button", { name: "模型：gpt-6.2-sol，思考强度：高" });
    expect(openBtn.hasAttribute("title")).toBe(false);
    expect(openBtn.querySelector("[title]")).toBeNull();

    rerender(
      <ComposerModelButton
        className="btn"
        iconClassName="ico"
        modelNameClassName="name"
        modelPicker={{
          selected: { model: "gpt-6.2-sol", provider: "openai" },
          onSelect: async () => {},
        }}
        visibleModelOptions={null}
        modelText="gpt-6.2-sol"
        modelOpen={false}
        disabled={false}
        onToggle={vi.fn()}
        reasoningPicker={{ value: "high", onSelect: vi.fn() }}
      />,
    );
    const closedBtn = screen.getByRole("button", { name: "模型：gpt-6.2-sol，思考强度：高" });
    expect(closedBtn.getAttribute("aria-label")).toBe("模型：gpt-6.2-sol，思考强度：高");
  });

  it("removes unconditional title from AgentRosterSection and MessageBubble popover triggers", () => {
    const rosterSrc = readWebSrc("components/bots/agent-roster-section.tsx");
    expect(rosterSrc).not.toContain('title="智能体操作"');

    const bubbleSrc = readWebSrc("components/chat/timeline/message-bubble.tsx");
    expect(bubbleSrc).not.toContain("title={`查看 ${assistantDisplayName} 资料`}");
    expect(bubbleSrc).toContain("aria-label={`查看 ${assistantDisplayName} 资料`}");
  });
});

describe("H259 LOW-02: copy polish, layout guards & mid-turn route sync", () => {
  it("replaces all 7 legacy '诊断与日志' strings with '观测与诊断'", () => {
    const statusText = historyLoadFailureStatus(true, new Error("500"), 0);
    expect(statusText).toContain("观测与诊断");
    expect(statusText).not.toContain("诊断与日志");

    const allCommands = [...COMMAND_PALETTE_COMMANDS, ...SYSTEM_PALETTE_COMMANDS];
    const targetIds = [
      "command-health",
      "command-analytics",
      "command-logs",
      "command-debug",
      "command-env",
      "command-console",
    ];
    for (const id of targetIds) {
      const cmd = allCommands.find((item) => item.id === id);
      expect(cmd, `missing command ${id}`).toBeDefined();
      expect(cmd!.subtitle).toContain("观测与诊断");
      expect(cmd!.subtitle).not.toContain("诊断与日志");
    }
    expect(allCommands.some((item) => item.subtitle?.includes("诊断与日志"))).toBe(false);
  });

  it("uses clear consumer Chinese instead of raw keys in auxiliary advanced section and validation", () => {
    const settingsSrc = readWebSrc("routes/settings-models-section.tsx");
    expect(settingsSrc).not.toContain('label="内联 API Key"');
    expect(settingsSrc).not.toContain('aria-label="内联 API Key"');
    expect(settingsSrc).not.toContain(">extra_body JSON<");

    const invalidJson = buildAuxiliarySlotPatch(
      {},
      "title_generation",
      { provider: "openai", model: "gpt-4o-mini", baseUrl: "", apiKey: "", timeout: "", downloadTimeout: "", extraBody: "{bad" },
    );
    expect(invalidJson.error).toBeDefined();
    expect(invalidJson.error).not.toContain("extra_body");

    const arrayJson = buildAuxiliarySlotPatch(
      {},
      "title_generation",
      { provider: "openai", model: "gpt-4o-mini", baseUrl: "", apiKey: "", timeout: "", downloadTimeout: "", extraBody: "[]" },
    );
    expect(arrayJson.error).toBeDefined();
    expect(arrayJson.error).not.toContain("extra_body");
  });

  it("enforces responsive guards and CSS cascade order for BLK-05 (/history), MED-01..03, /groups, and /health", () => {
    const historyCss = readWebSrc("routes/history.module.css");
    expect(historyCss).toContain("container: history-page / inline-size");
    expect(historyCss).toContain("minmax(180px, 1fr)");
    const convRowIdx = historyCss.indexOf("\n.convRow {");
    const history920Idx = historyCss.indexOf("@container history-page (max-width: 920px)");
    const history780Idx = historyCss.indexOf("@container history-page (max-width: 780px)");
    const history640Idx = historyCss.indexOf("@container history-page (max-width: 640px)");
    expect(convRowIdx).toBeGreaterThan(-1);
    expect(history920Idx).toBeGreaterThan(convRowIdx);
    expect(history780Idx).toBeGreaterThan(history920Idx);
    expect(history640Idx).toBeGreaterThan(history780Idx);
    expect(historyCss.slice(history640Idx)).toContain(".scroll { padding-left: 16px; padding-right: 16px; }");
    expect(historyCss.slice(history780Idx, history640Idx)).toContain("24px minmax(180px, 1fr) 80px 112px 72px 28px");

    const artifactCardCss = readWebSrc("components/chat/published-artifact-card.module.css");
    expect(artifactCardCss).toContain("container: published-artifact-card / inline-size");
    expect(artifactCardCss).toMatch(/@container published-artifact-card \(max-width:\s*360px\)/);

    const artifactsCss = readWebSrc("components/artifacts/artifacts.module.css");
    expect(cssRuleBlock(artifactsCss, ".select")).toMatch(/padding:\s*0\s+28px\s+0\s+8px/);
    expect(cssRuleBlock(artifactsCss, ".select")).toMatch(/text-overflow:\s*ellipsis/);

    const composerCss = readWebSrc("components/chat/goose-composer.module.css");
    expect(cssRuleBlock(composerCss, ".wrapper")).toMatch(/container:\s*hermes-composer\s*\/\s*inline-size/);
    expect(cssRuleBlock(composerCss, ".box")).not.toMatch(/container:\s*hermes-composer/);
    const composer280Idx = composerCss.indexOf("@container hermes-composer (max-width: 280px)");
    expect(composer280Idx).toBeGreaterThan(-1);
    const composer280Block = composerCss.slice(composer280Idx, composer280Idx + 320);
    expect(composer280Block).toContain("padding-left: 12px;");
    expect(composer280Block).not.toMatch(/\bpadding\s*:/);

    const detailCss = readWebSrc("routes/detail.module.css");
    const detailMedia720Idx = detailCss.indexOf("@media (max-width: 720px)");
    const detailContainer380Idx = detailCss.indexOf("@container chat-column (max-width: 380px)");
    expect(detailMedia720Idx).toBeGreaterThan(-1);
    expect(detailContainer380Idx).toBeGreaterThan(detailMedia720Idx);

    const skillsCss = readWebSrc("routes/skills.module.css");
    expect(skillsCss).not.toContain("grid-template-rows: minmax(0, 280px)");
    expect(skillsCss).toContain("min-height: 280px");

    const imCss = readWebSrc("routes/im-onboarding.module.css");
    expect(imCss).toMatch(/@container section-body \(max-width:\s*760px\)/);

    const moaCss = readWebSrc("components/settings/settings-moa-panel.module.css");
    expect(moaCss).toContain("align-items: stretch");
    expect(moaCss).toMatch(/\.detailCard\s*\{[^}]*width:\s*100%/);
    const moa640Idx = moaCss.indexOf("@container section-body (max-width: 640px)");
    expect(moa640Idx).toBeGreaterThan(moaCss.indexOf(".slotPickerWrap {"));
    expect(moa640Idx).toBeGreaterThan(moaCss.indexOf(".connectorPill {"));
    expect(moa640Idx).toBeGreaterThan(moaCss.indexOf(".detailFooter {"));

    const groupsCss = readWebSrc("routes/groups.module.css");
    expect(cssRuleBlock(groupsCss, ".templateModeChip")).toMatch(/white-space:\s*nowrap/);

    const healthCss = readWebSrc("components/panel/health-grid.module.css");
    expect(cssRuleBlock(healthCss, ".detailPathKey")).toMatch(/white-space:\s*nowrap/);
    expect(cssRuleBlock(healthCss, ".itemDetail")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("preserves live ws_event mid-turn model switch when post-turn REST detail still carries the previous turn model", () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    const oldDetail: SessionDetail = {
      id: "sess-midturn",
      model: "fake-model",
      provider: "custom",
      title: "Mid-turn Test",
      started_at: 1,
      ended_at: null,
      message_count: 2,
      input_tokens: 10,
      output_tokens: 20,
      estimated_cost_usd: null,
    };

    const view = renderHook(
      (props: { detail?: SessionDetail; usage?: SessionUsageResult | null; detailUpdatedAt?: number }) =>
        useSessionModelConfirmation({
          profile: "default",
          sessionId: "sess-midturn",
          gatewaySessionId: "gw-midturn",
          sessionDetail: props.detail,
          detailUpdatedAt: props.detailUpdatedAt,
          usage: props.usage ?? null,
          supportsRouteGuard: false,
          refresh: async () => {},
        }),
      {
        initialProps: { detail: oldDetail, usage: null, detailUpdatedAt: 1_000 },
        wrapper,
      },
    );

    expect(view.result.current.model?.model).toBe("fake-model");

    // Live ws_event announces mid-turn switch to gpt-6.2-sol (legacy/dashboard non-wire route).
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "default",
        sessionIds: ["gw-midturn", "sess-midturn"],
        route: {
          model: "gpt-6.2-sol",
          provider: "openai",
          source: "session_pick",
          revision: 0,
          token: "",
          pending: null,
          conflict: null,
        },
        fromWireRouteView: false,
        origin: "ws_event",
      });
    });

    expect(view.result.current.model?.model).toBe("gpt-6.2-sol");

    // 500ms after message.complete, REST /api/sessions/:id refetches with the old DB model.
    view.rerender({
      detail: { ...oldDetail, message_count: 4 },
      usage: null,
      detailUpdatedAt: 2_000,
    });

    expect(view.result.current.model?.model).toBe("gpt-6.2-sol");
  });
});
