// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider as JotaiProvider, createStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gatewayClientModule from "@/lib/gateway-client";
import * as gatewayRuntimeModule from "@/lib/gateway-runtime";
import { buildSlashCatalog } from "@/lib/slash-catalog";
import { __resetSessionControlCacheForTests } from "@/hooks/use-session-control";
import { gwConnectionAtom } from "@/stores/chat";
import { GooseComposer } from "./goose-composer";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetSessionControlCacheForTests();
});

describe("GooseComposer Slash Catalog & @ Mention completion", () => {
  it("renders full localized slash catalog, filters by keyword, and navigates with Arrow/Enter/Esc", async () => {
    const commands = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    render(
      <MemoryRouter>
        <GooseComposer
          slashCatalog={{ commands }}
          skillPicker={{ skills: [] }}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });

    const listbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(listbox.textContent).toContain("/compress");
    expect(listbox.textContent).toContain("/branch");
    expect(listbox.textContent).toContain("/status");
    expect(listbox.textContent).toContain("/diff");

    // Filter by Chinese keyword
    fireEvent.change(textarea, { target: { value: "/分叉", selectionStart: 3, selectionEnd: 3 } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" }).textContent).toContain("/branch");

    // Enter selects /branch
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("/branch ");

    // Typing / and pressing Escape dismisses the panel
    fireEvent.change(textarea, { target: { value: "/st", selectionStart: 3, selectionEnd: 3 } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeTruthy();
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "斜杠命令" })).toBeNull();
  });

  it("opens @ mention completion, injects @diff / @staged, and never intercepts IME composition keys", async () => {
    const completePath = vi.fn().mockResolvedValue({ items: [] });
    const onSend = vi.fn();

    render(
      <MemoryRouter>
        <GooseComposer
          sessionWorkspacePath="/repo"
          mentionPicker={{
            completePath,
            isGitRepo: true,
          }}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "请审查 @dif", selectionStart: 8, selectionEnd: 8 } });

    await waitFor(() => {
      const listbox = screen.getByRole("listbox", { name: "插入引用" });
      expect(listbox.textContent).toContain("@diff");
      const options = listbox.querySelectorAll('[role="option"]');
      expect(options.length).toBeGreaterThan(0);
      expect(Array.from(options).every((el) => el.getAttribute("data-kind") === "mention")).toBe(true);
    });

    // During CJK IME composition, Enter / Tab / ArrowDown must NOT accept mention or submit!
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true, keyCode: 229 });
    fireEvent.keyDown(textarea, { key: "Tab", isComposing: true, keyCode: 229 });
    expect(textarea.value).toBe("请审查 @dif");
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    // After composition ends, Tab inserts `@diff ` cleanly.
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect(textarea.value).toBe("请审查 @diff ");
  });

  it("discovers installed custom skills directly from `/` slash menu and commits to `/skill <name>` chip without shadowing built-ins (#770)", async () => {
    const commands = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    const onSend = vi.fn();
    render(
      <MemoryRouter>
        <GooseComposer
          slashCatalog={{ commands }}
          skillPicker={{
            skills: [
              {
                name: "maps",
                description: "Maps lookup",
                category: "productivity",
                enabled: true,
                provenance: "bundled",
              },
              {
                name: "novel-splitter",
                description: "Split chapters automatically",
                category: "creative",
                enabled: true,
                provenance: "agent",
              },
              {
                name: "disabled-custom",
                description: "Disabled skill",
                category: "other",
                enabled: false,
                provenance: "agent",
              },
            ],
          }}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });

    // Bare `/` lists commands AND a dedicated 「技能」 group showing enabled custom skills
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
    const listbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(listbox.textContent).toContain("/compress");
    expect(listbox.textContent).toContain("技能");
    expect(listbox.textContent).toContain("novel-splitter");
    expect(listbox.textContent).not.toContain("disabled-custom");

    // Typing `/novel` filters straight to the custom skill even though no slash command matches
    fireEvent.change(textarea, { target: { value: "/novel", selectionStart: 6, selectionEnd: 6 } });
    const skillListbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(skillListbox.textContent).toContain("/skill novel-splitter");

    // Pressing Enter commits the skill chip and submits canonical `/skill novel-splitter <body...>`
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(screen.getByText("novel-splitter")).toBeTruthy();
    expect(textarea.value).toBe("");

    fireEvent.change(textarea, { target: { value: "拆分第一章", selectionStart: 5, selectionEnd: 5 } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]?.text).toBe("/skill novel-splitter 拆分第一章");
  });

  it("uses Core commands.catalog.skills registered command tokens for dev_probe / review.me / My Display and omits dup/one & queue (P1-1)", async () => {
    const remoteCatalog = {
      pairs: [
        ["/compress", "Compress context"],
        ["/dev-probe", "Probe dev env"],
        ["/reviewme", "Review code"],
        ["/my-display", "Display helper"],
        ["/normal-cmd", "Normal command skill"],
      ],
      sub: {},
      canon: {},
      commands: {
        "/compress": { desktop: null, slash_exec: true },
      },
      categories: [
        { name: "Session", commands: [["/compress", "Compress context"]] },
      ],
      skills: {
        "/dev-probe": { usage: 1, origin: "agent" },
        "/reviewme": { usage: 0, origin: "agent" },
        "/my-display": { usage: 2, origin: "agent" },
        "/normal-cmd": { usage: 0, origin: "agent" },
      },
      skill_count: 4,
      warning: "",
      plugin_discovery_error: "",
      plugin_commands: {},
      plugin_busy_commands: [],
      retired: {},
    };
    const commands = buildSlashCatalog(remoteCatalog, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    const onSend = vi.fn();
    render(
      <MemoryRouter>
        <GooseComposer
          slashCatalog={{ commands }}
          skillPicker={{
            skills: [
              { name: "normal-cmd", description: "Normal", category: "data", enabled: true, provenance: "agent" },
              { name: "dev_probe", description: "Probe dev env", category: "data", enabled: true, provenance: "agent" },
              { name: "review.me", description: "Review code", category: "data", enabled: true, provenance: "agent" },
              { name: "My Display", description: "Display helper", category: "custom", enabled: true, provenance: "agent" },
              { name: "dup/one", description: "Duplicate", category: "dup", enabled: true, provenance: "agent", source_path: "/tmp/.hermes/skills/dup/one" },
              { name: "queue", description: "Queue collision", category: "data", enabled: true, provenance: "agent" },
            ],
          }}
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });

    // Bare `/` lists registered tokens and excludes dup/one and queue
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });
    const listbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(listbox.textContent).toContain("/skill dev-probe");
    expect(listbox.textContent).toContain("/skill reviewme");
    expect(listbox.textContent).toContain("/skill my-display");
    expect(listbox.textContent).not.toContain("dup/one");
    expect(listbox.textContent).not.toContain("/skill queue");

    // Typing `/My` finds "My Display" and inserts canonical token `/skill my-display` (no spaces!)
    fireEvent.change(textarea, { target: { value: "/My", selectionStart: 3, selectionEnd: 3 } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.change(textarea, { target: { value: "run-check", selectionStart: 9, selectionEnd: 9 } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]?.text).toBe("/skill my-display run-check");
    expect(onSend.mock.calls[0]?.[0]?.skillCommandNames).toEqual(
      expect.arrayContaining(["dev-probe", "reviewme", "my-display", "normal-cmd"]),
    );
    expect(onSend.mock.calls[0]?.[0]?.skillCommandNames).not.toContain("queue");
    expect(onSend.mock.calls[0]?.[0]?.skillCommandNames).not.toContain("dup/one");
  });

  it("H302-web: prioritizes /goal and /loop in slash palette with clickable quick-fill templates and keyboard switching", () => {
    const commands = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    render(
      <MemoryRouter>
        <GooseComposer
          slashCatalog={{ commands }}
          skillPicker={{ skills: [] }}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "/", selectionStart: 1, selectionEnd: 1 } });

    const listbox = screen.getByRole("listbox", { name: "斜杠命令" });
    expect(listbox.textContent).toContain("/goal");
    expect(listbox.textContent).toContain("/loop");
    expect(listbox.textContent).toContain("快捷模板");

    // Highlighted first option is /goal; clicking a template fills the composer and closes popup.
    const goalTemplates = screen.getByTestId("slash-templates-bar");
    expect(goalTemplates.textContent).toContain("草拟目标与验收标准");

    // ArrowDown moves selection to /loop and switches quick templates immediately.
    fireEvent.keyDown(textarea, { key: "ArrowDown" });
    expect(screen.getByTestId("slash-templates-bar").textContent).toContain("每 5 分钟检查构建");

    fireEvent.click(screen.getByRole("button", { name: "每 5 分钟检查构建" }));
    expect(textarea.value).toMatch(/^\/loop 5m /);
    expect(screen.queryByRole("listbox", { name: "斜杠命令" })).toBeNull();
  });

  it("H302-web: docks SessionControlBar above GooseComposer when control state exists and stays hidden when empty", () => {
    const emptyControl = {
      scopeKey: "default\0sess-empty",
      snapshot: { goal: null, loop: null, heartbeat: null, revision: "", updated_at: 0 },
      hasControl: false,
      loading: false,
      busyAction: null,
      error: null,
      feedback: null,
      unsupported: false,
      pauseGoal: vi.fn().mockResolvedValue(true),
      resumeGoal: vi.fn().mockResolvedValue(true),
      clearGoal: vi.fn().mockResolvedValue(true),
      unwaitGoal: vi.fn().mockResolvedValue(true),
      addSubgoal: vi.fn().mockResolvedValue(true),
      removeSubgoal: vi.fn().mockResolvedValue(true),
      clearSubgoals: vi.fn().mockResolvedValue(true),
      pauseLoop: vi.fn().mockResolvedValue(true),
      resumeLoop: vi.fn().mockResolvedValue(true),
      stopLoop: vi.fn().mockResolvedValue(true),
      pauseHeartbeat: vi.fn().mockResolvedValue(true),
      resumeHeartbeat: vi.fn().mockResolvedValue(true),
      clearHeartbeat: vi.fn().mockResolvedValue(true),
      setCadence: vi.fn().mockResolvedValue(true),
      refresh: vi.fn().mockResolvedValue(undefined),
      dismissFeedback: vi.fn(),
      clearError: vi.fn(),
    };

    const { rerender } = render(
      <MemoryRouter>
        <GooseComposer sessionControl={emptyControl} onSend={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("session-control-bar")).toBeNull();

    rerender(
      <MemoryRouter>
        <GooseComposer
          sessionControl={{
            ...emptyControl,
            hasControl: true,
            snapshot: {
              goal: {
                title: "收口会话循环控制条",
                status: "active",
                turns_used: 2,
                max_turns: 15,
                contract: {},
                subgoals: ["补齐单测"],
                gates: [],
                wait_barrier: null,
              },
              loop: null,
              heartbeat: null,
              revision: "rev-bar-1",
              updated_at: 1735600100,
            },
          }}
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("session-control-bar")).toBeTruthy();
    expect(screen.getByTestId("goal-collapsed-bar").textContent).toContain("收口会话循环控制条");
  });

  it("P0: clicking 继续 on GooseComposer SessionControlBar submits goal.resume dispatch message via onSend (idle & busy queue)", async () => {
    const pausedSnapshot = {
      goal: {
        title: "恢复后台目标续跑",
        status: "paused",
        turns_used: 3,
        max_turns: 15,
        contract: {},
        subgoals: ["补齐回归单测"],
        gates: [],
        wait_barrier: null,
      },
      loop: null,
      heartbeat: null,
      revision: "rev-paused-1",
      updated_at: 1735600100,
    };
    const resumedSnapshot = {
      ...pausedSnapshot,
      goal: { ...pausedSnapshot.goal, status: "active" },
      revision: "rev-resumed-1",
    };

    const mockRequest = vi.fn().mockImplementation(async (method: string) => {
      if (method === "session.control.read") {
        return { control: pausedSnapshot };
      }
      if (method === "session.control") {
        return {
          control: resumedSnapshot,
          dispatch: {
            type: "send",
            output: null,
            notice: null,
            message: "[Continuing toward your standing goal]\nGoal: 恢复后台目标续跑",
            display: "▶ Resuming goal",
          },
        };
      }
      return {};
    });

    const fakeClient = {
      state: "open",
      request: mockRequest,
      on: () => () => {},
    };

    vi.spyOn(gatewayRuntimeModule, "ensureGatewayRuntime").mockReturnValue(
      fakeClient as unknown as ReturnType<typeof gatewayRuntimeModule.ensureGatewayRuntime>,
    );
    vi.spyOn(gatewayClientModule, "getGatewayClient").mockReturnValue(
      fakeClient as unknown as ReturnType<typeof gatewayClientModule.getGatewayClient>,
    );

    const store = createStore();
    store.set(gwConnectionAtom, "open");
    const onSend = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <GooseComposer
            draftScopeKey="sess-p0"
            transitionSessionId="sess-p0"
            subagents={{ sessionId: "sess-p0", ownerProfile: "default", subagents: [] }}
            onSend={onSend}
          />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("goal-collapsed-bar").textContent).toContain("恢复后台目标续跑");
    });

    // Keep an unsent user draft in the textarea to ensure goal.resume does not wipe it.
    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
    fireEvent.change(textarea, { target: { value: "保留的草稿", selectionStart: 5, selectionEnd: 5 } });

    fireEvent.click(screen.getByRole("button", { name: "继续" }));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({
      text: "[Continuing toward your standing goal]\nGoal: 恢复后台目标续跑",
    });
    expect(onSend.mock.calls[0]?.[0]?.deliveryMode).toBeUndefined();
    expect(textarea.value).toBe("保留的草稿");

    // Now test busy + queue mode on another paused session: dispatches with deliveryMode: "queue"
    onSend.mockClear();
    rerender(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <GooseComposer
            draftScopeKey="sess-p0-busy"
            transitionSessionId="sess-p0-busy"
            subagents={{ sessionId: "sess-p0-busy", ownerProfile: "default", subagents: [] }}
            loading
            busySubmitMode="queue"
            onSend={onSend}
          />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "继续" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "继续" }));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({
      text: "[Continuing toward your standing goal]\nGoal: 恢复后台目标续跑",
      deliveryMode: "queue",
    });
  });
});
