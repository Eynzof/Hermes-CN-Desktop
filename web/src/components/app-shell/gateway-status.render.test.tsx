// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayStatusDetails } from "./gateway-status";

const state = vi.hoisted(() => ({
  daily: [] as { day: string; input_tokens: number; output_tokens: number }[],
  total: 0,
  reasons: [] as string[],
}));
vi.mock("@/hooks/use-status", () => ({ useStatus: () => ({}) }));
vi.mock("@/hooks/use-config", () => ({ useModelInfo: () => ({}) }));
vi.mock("@/hooks/use-runtime-update", () => ({ useRuntimeInfo: () => ({}) }));
vi.mock("@/hooks/use-gateway-restart", () => ({ useGatewayRestartAction: () => ({ phase: "idle" }) }));
vi.mock("./software-update-status", () => ({ SoftwareUpdateStatus: () => null }));
vi.mock("@/hooks/use-analytics", () => ({
  useAnalytics: (days: number) => {
    expect(days).toBe(1);
    return { data: { totals: { total_tokens: state.total }, daily: state.daily } };
  },
}));
vi.mock("@/hooks/use-sessions", () => ({
  useSessions: (limit: number) => ({
    data: { sessions: state.reasons.slice(0, limit).map((reason, i) => ({
      id: String(i), ended_at: 100, end_reason: reason,
    })) },
  }),
}));

type Restart = Parameters<typeof GatewayStatusDetails>[0]["restart"];
const restart = (extra: Partial<Restart> = {}): Restart =>
  ({ phase: "idle", message: null, locked: false, busy: false, restart: vi.fn(), ...extra }) as unknown as Restart;
const Details = (props: { restart?: Restart }) => <GatewayStatusDetails restart={props.restart ?? restart()} />;

describe("网关状态面板（原底部状态栏）的统计", () => {
  afterEach(cleanup);
  beforeEach(() => { state.daily = []; state.total = 0; state.reasons = []; });
  const tokens = () => screen.getByTitle("最近 24 小时内新建对话的输入与输出 Token 总量");

  it("跨过午夜仍显示整个 24 小时窗口内新建会话的用量", () => {
    state.daily = [
      { day: "2026-11-23", input_tokens: 101, output_tokens: 17 },
      { day: "2026-11-24", input_tokens: 41, output_tokens: 5 },
    ];
    state.total = 164;
    render(<Details />);
    expect(tokens().textContent).toBe("24 小时新对话 Token164");
  });
  it("续聊较早的会话时，零只描述该窗口内新建的会话", () => {
    render(<Details />);
    expect(tokens().textContent).toBe("24 小时新对话 Token0");
    expect(screen.queryByText("今日 Tokens")).toBeNull();
  });
  it("区分主动停止与错误，并把统计范围限定在列表前 20 段", () => {
    state.reasons = ["interrupted", ...Array<string>(18).fill("completed"), "error"];
    const view = render(<Details />);
    const sample = () => screen.getByText("近 20 个对话出错").parentElement?.textContent;
    expect(sample()).toBe("近 20 个对话出错1");
    state.reasons.unshift("completed");
    view.rerender(<Details />);
    expect(sample()).toBe("近 20 个对话出错0");
  });
});

describe("网关状态面板的重启网关", () => {
  afterEach(cleanup);

  it("点击「重启网关」触发重启", () => {
    const action = restart();
    render(<Details restart={action} />);
    fireEvent.click(screen.getByRole("button", { name: "重启网关" }));
    expect(action.restart).toHaveBeenCalledTimes(1);
  });

  it("重启失败时在面板里给出原因和重试", () => {
    const action = restart({ phase: "error", message: "网关没有响应" } as Partial<Restart>);
    render(<Details restart={action} />);
    expect(screen.getByRole("alert").textContent).toContain("网关没有响应");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(action.restart).toHaveBeenCalledTimes(1);
  });
});
