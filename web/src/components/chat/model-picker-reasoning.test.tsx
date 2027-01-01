// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import type { ReasoningEffort, ReasoningEffortDisplay } from "@/lib/reasoning-effort";
import { buildSlashCatalog } from "@/lib/slash-catalog";
import { ReasoningEffortMenu } from "@/components/composer/reasoning-effort-menu";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

const longModel = "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl";

const localOptions: ModelOptionsResult = {
  model: longModel,
  provider: "custom:lmstudio",
  providers: [
    {
      slug: "custom:lmstudio",
      name: "LM Studio",
      authenticated: true,
      models: [longModel, "qwen3.8-flash-next-abliterated-v2-iq4-xs"],
    },
    {
      slug: "demo",
      name: "Demo",
      authenticated: true,
      models: ["plain-non-reasoning", "deepseek-v4.1-flash"],
      capabilities: {
        "plain-non-reasoning": {
          supports_reasoning: false,
          supports_reasoning_control: false,
        },
        "deepseek-v4.1-flash": {
          supports_reasoning: true,
          supports_reasoning_control: true,
          reasoning_efforts: ["low", "high", "xhigh", "max"],
        },
      },
    },
  ],
};

function StatefulComposer({
  initialEffort = null,
  initialOverride,
  selected = { model: longModel, provider: "custom:lmstudio" },
  disabled = false,
  onSelectReasoning,
  onSend,
}: {
  initialEffort?: ReasoningEffortDisplay | null;
  initialOverride?: ReasoningEffortDisplay | null;
  selected?: { model: string; provider: string };
  disabled?: boolean;
  onSelectReasoning: (effort: ReasoningEffort | null) => void;
  onSend?: (payload: unknown) => void;
}) {
  const [override, setOverride] = useState<ReasoningEffortDisplay | null>(
    initialOverride !== undefined ? initialOverride : initialEffort,
  );
  const displayedValue = override ?? (initialOverride !== undefined ? initialEffort : null);
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <GooseComposer
          submitShortcut="enter"
          onSend={onSend}
          modelPicker={{
            selected,
            initialOptions: localOptions,
            loadOptions: async () => localOptions,
            onSelect: vi.fn(),
          }}
          reasoningPicker={{
            value: displayedValue,
            override,
            disabled,
            onSelect: (next) => {
              setOverride(next);
              onSelectReasoning(next);
            },
          }}
          slashCatalog={{
            commands: buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: true }),
          }}
          skillPicker={{ skills: [] }}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("GooseComposer integrated reasoning depth inside model picker", () => {
  it("switches all reasoning effort levels inside the model picker dialog and updates the unified toolbar button", async () => {
    const onSelectReasoning = vi.fn();
    render(<StatefulComposer onSelectReasoning={onSelectReasoning} />);

    // No standalone thinking button or slash hint button in toolbar.
    expect(screen.queryByRole("button", { name: /^思考/ })).toBeNull();
    expect(screen.queryByText("使用命令或技能")).toBeNull();

    const trigger = screen.getByRole("button", { name: new RegExp(`模型：${longModel}，思考强度：默认`) });
    expect(trigger.textContent).toContain(longModel);
    expect(trigger.textContent).toContain("默认");
    expect(trigger.textContent).not.toContain("默认·中");

    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    const group = within(dialog).getByRole("radiogroup", { name: "思考深度" });

    const expectedLabels = ["跟随默认", "关闭思考", "最小", "低", "中", "高", "极高", "最大"];
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((btn) => btn.textContent)).toEqual(expectedLabels);
    // Unset effort checks「跟随默认」and never implicitly highlights or checks "中".
    expect(radios[0].getAttribute("aria-checked")).toBe("true");
    expect(radios[0].getAttribute("data-active")).toBe("true");
    for (const radio of radios.slice(1)) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
      expect(radio.getAttribute("data-active")).toBeNull();
      expect(radio.getAttribute("data-default")).toBeNull();
    }

    // Explicitly choosing "中" highlights "中" and reflects it on the trigger.
    const mediumRadio = within(group).getByRole("radio", { name: "中" });
    fireEvent.click(mediumRadio);
    expect(onSelectReasoning).toHaveBeenCalledWith("medium");
    expect(mediumRadio.getAttribute("aria-checked")).toBe("true");
    expect(mediumRadio.getAttribute("data-active")).toBe("true");
    expect(radios[0].getAttribute("aria-checked")).toBe("false");

    fireEvent.click(within(group).getByRole("radio", { name: "极高" }));
    expect(onSelectReasoning).toHaveBeenCalledWith("xhigh");
    expect(within(group).getByRole("radio", { name: "极高" }).getAttribute("aria-checked")).toBe("true");
    expect(mediumRadio.getAttribute("aria-checked")).toBe("false");
    // Dialog remains open for optional model switch while toolbar reflects new effort.
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.click(within(group).getByRole("radio", { name: "关闭思考" }));
    expect(onSelectReasoning).toHaveBeenLastCalledWith("none");

    // Clicking「跟随默认」resets override back to null.
    fireEvent.click(within(group).getByRole("radio", { name: "跟随默认" }));
    expect(onSelectReasoning).toHaveBeenLastCalledWith(null);
    expect(within(group).getByRole("radio", { name: "跟随默认" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(within(group).getByRole("radio", { name: "关闭思考" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭模型选择" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    const updatedTrigger = screen.getByRole("button", { name: new RegExp(`模型：${longModel}，思考强度：关闭思考`) });
    expect(updatedTrigger.textContent).toContain("关闭");
  });

  it("separates inherited effective effort from explicit override on submit, preserves ultra label, and annotates per-model reasoning_efforts", async () => {
    const onSend = vi.fn();
    const onSelectReasoning = vi.fn();
    render(
      <StatefulComposer
        initialEffort="high"
        initialOverride={null}
        selected={{ model: "deepseek-v4.1-flash", provider: "demo" }}
        onSelectReasoning={onSelectReasoning}
        onSend={onSend}
      />,
    );

    // Displays inherited effective effort "高" while keeping override = null
    const trigger = screen.getByRole("button", { name: "模型：deepseek-v4.1-flash，思考强度：高" });
    expect(trigger.textContent).toContain("高");

    // Submitting without explicit pick MUST NOT freeze inherited default as payload.reasoningEffort
    const textarea = screen.getByRole("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "hello" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ text: "hello", reasoningEffort: undefined }),
      expect.anything(),
    );

    // Opening picker shows「跟随默认」checked + inherited hint, and disables unsupported tiers
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("跟随默认（当前生效：高），仅作用于当前对话")).toBeTruthy();
    const group = within(dialog).getByRole("radiogroup", { name: "思考深度" });
    expect(within(group).getByRole("radio", { name: "跟随默认" }).getAttribute("aria-checked")).toBe("true");
    expect((within(group).getByRole("radio", { name: "跟随默认" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(group).getByRole("radio", { name: "低" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(group).getByRole("radio", { name: "高" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(group).getByRole("radio", { name: "极高" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(group).getByRole("radio", { name: "最大" }) as HTMLButtonElement).disabled).toBe(false);

    const mediumBtn = within(group).getByRole("radio", { name: "中" }) as HTMLButtonElement;
    expect(mediumBtn.disabled).toBe(true);
    expect(mediumBtn.getAttribute("data-unsupported")).toBe("true");
    expect(mediumBtn.getAttribute("title")).toBe("中（当前模型不支持）");

    // Selecting "高" explicitly now sends reasoningEffort: "high"
    fireEvent.click(within(group).getByRole("radio", { name: "高" }));
    expect(onSelectReasoning).toHaveBeenCalledWith("high");
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭模型选择" }));
    fireEvent.change(textarea, { target: { value: "second" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "second", reasoningEffort: "high" }),
      expect.anything(),
    );

    // Core "ultra" displays as「极限」without adding an extra radio tier
    cleanup();
    render(
      <StatefulComposer
        initialEffort="ultra"
        initialOverride={null}
        onSelectReasoning={vi.fn()}
      />,
    );
    const ultraTrigger = screen.getByRole("button", { name: new RegExp(`模型：${longModel}，思考强度：极限`) });
    expect(ultraTrigger.textContent).toContain("极限");
    fireEvent.click(ultraTrigger);
    const ultraDialog = await screen.findByRole("dialog");
    expect(within(ultraDialog).getByText("跟随默认（当前生效：极限），仅作用于当前对话")).toBeTruthy();
    expect(within(ultraDialog).queryByRole("radio", { name: "极限" })).toBeNull();
  });

  it("disables reasoning segments with clear explanation when the active model does not support reasoning", async () => {
    const onSelectReasoning = vi.fn();
    render(
      <StatefulComposer
        initialEffort="high"
        selected={{ model: "plain-non-reasoning", provider: "demo" }}
        onSelectReasoning={onSelectReasoning}
      />,
    );

    const trigger = screen.getByRole("button", { name: "模型：plain-non-reasoning" });
    expect(trigger.textContent).not.toContain("高");

    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("当前模型不支持思考深度调节")).toBeTruthy();
    const radios = within(dialog).getAllByRole("radio");
    expect(radios.every((btn) => (btn as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(radios[0]);
    expect(onSelectReasoning).not.toHaveBeenCalled();
  });

  it("keeps typing / in textarea opening the slash command panel after removing the toolbar hint", () => {
    render(<StatefulComposer onSelectReasoning={vi.fn()} />);

    expect(screen.queryByText("使用命令或技能")).toBeNull();
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeTruthy();
  });

  it("renders neutral default in ReasoningEffortMenu when unset and highlights medium only when explicitly selected", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<ReasoningEffortMenu value={null} onSelect={onSelect} />);

    const trigger = screen.getByRole("button", { name: "思考强度：默认" });
    expect(trigger.textContent).toContain("默认");
    expect(trigger.textContent).not.toContain("默认·中");
    expect(trigger.getAttribute("aria-label")).toBe("思考强度：默认");
    expect(trigger.hasAttribute("title")).toBe(false);
    expect(trigger.getAttribute("data-active")).toBeNull();

    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "思考强度" });
    for (const item of within(menu).getAllByRole("menuitemradio")) {
      expect(item.getAttribute("aria-checked")).toBe("false");
      expect(item.getAttribute("data-active")).toBeNull();
    }
    expect(document.body.textContent).not.toContain("默认为“中”");

    rerender(<ReasoningEffortMenu value="medium" onSelect={onSelect} />);
    expect(trigger.textContent).toContain("中");
    expect(trigger.getAttribute("aria-label")).toBe("思考强度：中");
    expect(trigger.hasAttribute("title")).toBe(false);
    expect(trigger.getAttribute("data-active")).toBe("true");
    const mediumItem = within(screen.getByRole("menu", { name: "思考强度" })).getByRole("menuitemradio", { name: "中" });
    expect(mediumItem.getAttribute("aria-checked")).toBe("true");
    expect(mediumItem.getAttribute("data-active")).toBe("true");
  });
});
