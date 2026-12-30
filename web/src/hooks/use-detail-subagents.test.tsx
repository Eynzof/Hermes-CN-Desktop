// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gwConnectionAtom } from "@/stores/chat";
import {
  __resetNativeSubagentSessions,
  subagentsBySessionAtom,
  type SubagentProgress,
} from "@/stores/subagents";

const mocks = vi.hoisted(() => ({
  requestSubagentList: vi.fn(),
}));

vi.mock("@/lib/subagent-rpc", () => ({
  requestSubagentList: mocks.requestSubagentList,
}));

vi.mock("@/lib/gateway-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gateway-client")>(
    "@/lib/gateway-client",
  );
  return {
    ...actual,
    getGatewayClient: () => ({
      on: () => () => {},
    }),
  };
});

import {
  appendComposerQuote,
  useDetailSubagents,
  type UseDetailSubagentsParams,
} from "./use-detail-subagents";

function makeSubagent(overrides: Partial<SubagentProgress> = {}): SubagentProgress {
  return {
    id: overrides.id ?? "sa-1",
    profile: overrides.profile ?? "default",
    parentId: null,
    goal: overrides.goal ?? "分析日志",
    status: overrides.status ?? "completed",
    taskCount: 1,
    taskIndex: 0,
    startedAt: 100_000,
    updatedAt: 105_000,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...overrides,
  };
}

beforeEach(() => {
  mocks.requestSubagentList.mockReset();
  mocks.requestSubagentList.mockResolvedValue({ subagents: [], delegations: [] });
  __resetNativeSubagentSessions();
});

afterEach(() => {
  cleanup();
});

describe("useDetailSubagents", () => {
  it("P1-4: appendComposerQuote preserves unsaved draft text without clobbering", () => {
    expect(appendComposerQuote("", "引用内容")).toBe("引用内容");
    expect(appendComposerQuote("   \n ", "引用内容")).toBe("引用内容");
    expect(appendComposerQuote("我先写了一半的想法", "按子任务结论继续：OK")).toBe(
      "我先写了一半的想法\n\n按子任务结论继续：OK",
    );
    expect(appendComposerQuote("已有草稿\n\n", "  引用结论  ")).toBe(
      "已有草稿\n\n引用结论",
    );
    expect(appendComposerQuote("已有草稿", "   ")).toBe("已有草稿");
  });

  it("P1-1, P1-2, P0-1, P2-1: synchronously nulls drilldownProps on session/profile switch or cleared target, keeps SubagentChatContext stable, and marks cold historical sessions hydrated", () => {
    const store = createStore();
    store.set(gwConnectionAtom, "open");
    store.set(subagentsBySessionAtom, {
      "sess-1": [makeSubagent({ id: "sa-1", profile: "default", status: "completed" })],
    });

    const snapshots: Array<ReturnType<typeof useDetailSubagents>> = [];
    const onOpenSubagentPanel = vi.fn();

    function Probe(props: Omit<UseDetailSubagentsParams, "onOpenSubagentPanel">) {
      const value = useDetailSubagents({ ...props, onOpenSubagentPanel });
      snapshots.push(value);
      return null;
    }

    const { rerender } = render(
      <Provider store={store}>
        <Probe taskId="sess-1" runtimeSessionId="sess-1" ownerProfile="default" />
      </Provider>,
    );

    const initialCtx = snapshots.at(-1)!.subagentChatContextValue;
    act(() => {
      snapshots.at(-1)!.openSubagentDetail("sa-1");
    });
    expect(snapshots.at(-1)!.drilldownProps?.activeId).toBe("sa-1");
    expect(snapshots.at(-1)!.composerSubagents.activeDetailId).toBe("sa-1");

    // P2-1: live subagent stream update MUST NOT churn subagentChatContextValue reference.
    act(() => {
      store.set(subagentsBySessionAtom, {
        "sess-1": [
          makeSubagent({
            id: "sa-1",
            profile: "default",
            status: "running",
            stream: [{ at: 1, kind: "tool", text: "Read a.ts" }],
          }),
        ],
      });
    });
    expect(snapshots.at(-1)!.subagentChatContextValue).toBe(initialCtx);

    // P1-2: switching sessionId synchronously nulls drilldownProps on the VERY FIRST render frame!
    const countBeforeSwitch = snapshots.length;
    rerender(
      <Provider store={store}>
        <Probe taskId="sess-2" runtimeSessionId="sess-2" ownerProfile="default" />
      </Provider>,
    );
    const firstFrameAfterSwitch = snapshots[countBeforeSwitch]!;
    expect(firstFrameAfterSwitch.drilldownProps).toBeNull();
    expect(firstFrameAfterSwitch.composerSubagents.activeDetailId).toBeNull();

    // Re-open on sess-2 with a live subagent, then switch ownerProfile -> synchronous null!
    act(() => {
      store.set(subagentsBySessionAtom, {
        "sess-2": [makeSubagent({ id: "sa-2", profile: "default", status: "completed" })],
      });
    });
    act(() => {
      snapshots.at(-1)!.openSubagentDetail("sa-2");
    });
    expect(snapshots.at(-1)!.drilldownProps?.activeId).toBe("sa-2");

    const countBeforeProfileSwitch = snapshots.length;
    rerender(
      <Provider store={store}>
        <Probe taskId="sess-2" runtimeSessionId="sess-2" ownerProfile="work" />
      </Provider>,
    );
    expect(snapshots[countBeforeProfileSwitch]!.drilldownProps).toBeNull();
    expect(snapshots[countBeforeProfileSwitch]!.composerSubagents.activeDetailId).toBeNull();

    // P1-1: clearing finished rows synchronously nulls drilldownProps & activeDetailId.
    rerender(
      <Provider store={store}>
        <Probe taskId="sess-2" runtimeSessionId="sess-2" ownerProfile="default" />
      </Provider>,
    );
    act(() => {
      snapshots.at(-1)!.openSubagentDetail("sa-2");
    });
    expect(snapshots.at(-1)!.drilldownProps?.activeId).toBe("sa-2");
    act(() => {
      snapshots.at(-1)!.clearFinishedDelegationRows();
    });
    expect(snapshots.at(-1)!.drilldownProps).toBeNull();
    expect(snapshots.at(-1)!.composerSubagents.activeDetailId).toBeNull();

    // P0-1: cold historical session with no attached gatewaySessionId settles hydrated=true immediately.
    rerender(
      <Provider store={store}>
        <Probe taskId="cold-history-sess" ownerProfile="default" />
      </Provider>,
    );
    expect(snapshots.at(-1)!.hydrated).toBe(true);
    expect(snapshots.at(-1)!.subagentChatContextValue.hydrated).toBe(true);
  });
});
