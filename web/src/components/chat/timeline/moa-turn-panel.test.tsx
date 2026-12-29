// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { MoaPresetConfig, MoaTurnMetadata } from "@hermes/protocol";
import { MoaHeaderPill } from "../moa-header-pill";
import { MoaTurnPanel, type MoaReferenceBlockItem } from "./moa-turn-panel";

describe("MoaTurnPanel", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders live parallel execution cards, lets user inspect a finished seat early, and shows aggregator waiting row", () => {
    const meta: MoaTurnMetadata = {
      preset: "Neon × Astra 联合评审",
      aggregator: "google-ai-ultra:gemini-4-neon",
      aggregatorProvider: "google-ai-ultra",
      aggregatorModel: "gemini-4-neon",
      fanout: "user_turn",
      phase: "references",
      refsDone: 1,
      refsTotal: 2,
      startedAt: Date.now() - 18_000,
      slots: [
        {
          index: 1,
          label: "google-ai-ultra:gemini-4-neon",
          provider: "google-ai-ultra",
          model: "gemini-4-neon",
          reasoning_effort: "xhigh",
          status: "ok",
          duration_ms: 11_400,
          output_tokens: 642,
        },
        {
          index: 2,
          label: "openai-codex:gpt-6.3-astra",
          provider: "openai-codex",
          model: "gpt-6.3-astra",
          reasoning_effort: "xhigh",
          status: "running",
        },
      ],
    };
    const refs: MoaReferenceBlockItem[] = [
      {
        type: "moa_reference",
        label: "google-ai-ultra:gemini-4-neon",
        provider: "google-ai-ultra",
        model: "gemini-4-neon",
        reasoningEffort: "xhigh",
        durationMs: 11_400,
        outputTokens: 642,
        status: "ok",
        index: 1,
        count: 2,
        text: "建议采用独立 side-channel 持久化参考观点。",
      },
    ];

    render(
      <MoaTurnPanel
        references={refs}
        meta={meta}
        streaming
        hasAggregatorOutput={false}
        turnStartedAt={meta.startedAt}
      />,
    );

    const panel = screen.getByTestId("moa-turn-panel");
    expect(panel.getAttribute("data-mode")).toBe("live");
    expect(panel.textContent).toContain("参考模型并行分析中 1/2 已就绪");
    expect(screen.getByTestId("moa-live-seat-1").textContent).toContain("已完成");
    expect(screen.getByTestId("moa-live-seat-2").textContent).toContain("分析中");
    expect(panel.textContent).toContain("汇总席");
    expect(panel.textContent).toContain("gemini-4-neon");

    // Clicking the completed seat immediately opens its opinion drawer
    fireEvent.click(screen.getByText("查看观点"));
    expect(screen.getByTestId("moa-live-preview").textContent).toContain("side-channel");
  });

  it("renders completed 2-seat summary bar, expands into side-by-side comparison by default, toggles to tabs, and shows aggregator divider", () => {
    const refs: MoaReferenceBlockItem[] = [
      {
        type: "moa_reference",
        label: "google-ai-ultra:gemini-4-neon",
        provider: "google-ai-ultra",
        model: "gemini-4-neon",
        reasoningEffort: "xhigh",
        durationMs: 11_200,
        outputTokens: 580,
        status: "ok",
        index: 1,
        count: 2,
        text: "Neon 观点：隔离主表保护 prefix cache。",
      },
      {
        type: "moa_reference",
        label: "openai-codex:gpt-6.3-astra",
        provider: "openai-codex",
        model: "gpt-6.3-astra",
        reasoningEffort: "xhigh",
        durationMs: 21_800,
        outputTokens: 710,
        status: "ok",
        index: 2,
        count: 2,
        text: "Astra 观点：补充 assistant_message_id 绑定与脱敏。",
      },
    ];
    const meta: MoaTurnMetadata = {
      aggregator: "google-ai-ultra:gemini-4-neon",
      phase: "done",
      archived: true,
    };

    render(
      <MoaTurnPanel
        references={refs}
        meta={meta}
        streaming={false}
        hasAggregatorOutput
      />,
    );

    // Collapsed by default; uses unified CollapsibleChevron (P0-3)
    const toggleBtn = screen.getByTestId("moa-expand-toggle");
    const chevron = toggleBtn.querySelector('[data-collapsible-chevron="true"]');
    expect(chevron).not.toBeNull();
    expect(chevron?.getAttribute("data-open")).toBe("false");
    expect(screen.queryByTestId("moa-compare-grid")).toBeNull();
    expect(screen.getByTestId("moa-turn-panel").textContent).toContain("2 席独立参考已完成");
    expect(screen.getByTestId("moa-aggregator-divider").textContent).toContain("汇总裁决");
    expect(screen.getByTestId("moa-aggregator-divider").textContent).toContain("gemini-4-neon");

    // Expand -> defaults to side-by-side comparison for 2 seats inside Collapsible
    fireEvent.click(toggleBtn);
    expect(chevron?.getAttribute("data-open")).toBe("true");
    expect(screen.getByTestId("moa-compare-grid")).toBeTruthy();
    expect(screen.getByTestId("moa-seat-pane-1").textContent).toContain("Neon 观点");
    expect(screen.getByTestId("moa-seat-pane-2").textContent).toContain("Astra 观点");

    // Switch to tabs mode
    fireEvent.click(screen.getByTestId("moa-view-tabs-btn"));
    expect(screen.getByTestId("moa-tabs-view")).toBeTruthy();
    fireEvent.click(screen.getByTestId("moa-seat-tab-1"));
    expect(screen.getByTestId("moa-seat-pane-2").textContent).toContain("Astra 观点");
  });

  it("defaults >=3 seats to tabs view and renders degraded failed seats gracefully without PR 3/4 metadata", () => {
    const refs: MoaReferenceBlockItem[] = [
      { type: "moa_reference", label: "google-ai-ultra:gemini-4-neon", text: "第一席", index: 1, count: 3 },
      { type: "moa_reference", label: "openai-codex:gpt-6.3-astra", text: "", index: 2, count: 3, status: "failed", error: "upstream timeout" },
      { type: "moa_reference", label: "deepseek:deepseek-v4-pro", text: "第三席", index: 3, count: 3 },
    ];

    render(
      <MoaTurnPanel
        references={refs}
        streaming={false}
        hasAggregatorOutput
        defaultExpanded
      />,
    );

    expect(screen.getByTestId("moa-tabs-view")).toBeTruthy();
    expect(screen.queryByTestId("moa-compare-grid")).toBeNull();
    expect(screen.getByTestId("moa-turn-panel").textContent).toContain("含 1 席降级");

    fireEvent.click(screen.getByTestId("moa-seat-tab-1"));
    expect(screen.getByTestId("moa-seat-pane-2").textContent).toContain("执行失败（已降级）");
    expect(screen.getByTestId("moa-seat-pane-2").textContent).toContain("upstream timeout");
  });

  it("never renders misleading '0 席独立参考已完成' or dead expand toggle when showReasoning=false omits reference details", () => {
    const { container } = render(
      <MoaTurnPanel
        references={[]}
        meta={{
          aggregator: "google-ai-ultra:gemini-4-neon",
          aggregatorProvider: "google-ai-ultra",
          aggregatorModel: "gemini-4-neon",
          phase: "done",
        }}
        streaming={false}
        hasAggregatorOutput
      />,
    );

    expect(container.textContent).not.toContain("0 席独立参考已完成");
    expect(container.textContent).not.toContain("综合 0 席");
    expect(screen.queryByTestId("moa-expand-toggle")).toBeNull();
    expect(screen.getByTestId("moa-aggregator-divider").textContent).toContain("汇总裁决");
    expect(screen.getByTestId("moa-aggregator-divider").textContent).toContain("gemini-4-neon");

    // When there is neither seat details nor aggregator output, render nothing at all.
    cleanup();
    const empty = render(
      <MoaTurnPanel
        references={[]}
        meta={{ phase: "done" }}
        streaming={false}
        hasAggregatorOutput={false}
      />,
    );
    expect(empty.container.firstChild).toBeNull();
  });

  it("omits click-to-preview hint and bogus 0/1 counters when live seats have no reference text payload", () => {
    render(
      <MoaTurnPanel
        references={[]}
        meta={{
          phase: "references",
          refsDone: 1,
          refsTotal: 2,
          slots: [
            {
              index: 1,
              label: "google-ai-ultra:gemini-4-neon",
              provider: "google-ai-ultra",
              model: "gemini-4-neon",
              status: "ok",
            },
            {
              index: 2,
              label: "openai-codex:gpt-6.3-astra",
              provider: "openai-codex",
              model: "gpt-6.3-astra",
              status: "running",
            },
          ],
        }}
        streaming
        hasAggregatorOutput={false}
      />,
    );

    const panel = screen.getByTestId("moa-turn-panel");
    expect(panel.textContent).not.toContain("点击已完成席位可提前查看");

    cleanup();
    render(
      <MoaTurnPanel
        references={[]}
        meta={{
          phase: "aggregating",
          aggregator: "google-ai-ultra:gemini-4-neon",
          aggregatorProvider: "google-ai-ultra",
          aggregatorModel: "gemini-4-neon",
        }}
        streaming
        hasAggregatorOutput={false}
      />,
    );
    const aggPanel = screen.getByTestId("moa-turn-panel");
    expect(aggPanel.textContent).not.toContain("0/1");
    expect(aggPanel.textContent).not.toContain("0 席");
    expect(aggPanel.textContent).toContain("正在汇总");
  });
});

describe("MoaHeaderPill", () => {
  afterEach(() => {
    cleanup();
  });

  it("displays MoA preset name, seat ratio, hover tooltip, and links directly to settings preset", () => {
    const preset: MoaPresetConfig = {
      enabled: true,
      reference_models: [
        { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh", enabled: true },
        { provider: "openai-codex", model: "gpt-6.3-astra", reasoning_effort: "xhigh", enabled: true },
      ],
      aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
    };

    render(
      <MemoryRouter>
        <MoaHeaderPill presetName="Neon × Astra 联合评审" preset={preset} />
      </MemoryRouter>,
    );

    const pill = screen.getByTestId("chat-header-moa-pill") as HTMLAnchorElement;
    expect(pill.textContent).toContain("MoA · Neon × Astra 联合评审");
    expect(pill.textContent).toContain("2+1");
    expect(pill.getAttribute("href")).toBe(
      `/models?preset=${encodeURIComponent("Neon × Astra 联合评审")}#moa`,
    );
    expect(pill.getAttribute("title")).toContain("gemini-4-neon(xhigh)");
    expect(pill.getAttribute("title")).toContain("gpt-6.3-astra(xhigh)");
  });
});
