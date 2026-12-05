import ReactDOMServer from "react-dom/server";
import { getDefaultStore } from "jotai";
import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "@/lib/activity";
import { liveTurn } from "@/lib/activity/__fixtures__/sessions";
import { turnPhaseBySessionAtom } from "@/stores/turn-phase";
import { ActivityTail } from "./activity-tail";

const html = (node: React.ReactElement) => ReactDOMServer.renderToStaticMarkup(<ul>{node}</ul>);

describe("ActivityTail (§2.2)", () => {
  it("says the request is sent and counts from the user message", () => {
    const events: ActivityEvent[] = [{ kind: "user", id: "u", at: Date.now() - 8_000, text: "看看报错" }];
    const out = html(<ActivityTail events={events} />);
    expect(out).toContain("已发送请求，等待模型响应");
    expect(out).toMatch(/[89] 秒/);
    expect(out).toContain('data-tone="running"');
  });

  it("names the stage, not the command", () => {
    const out = html(<ActivityTail events={liveTurn} />);
    expect(out).toContain("正在执行工具");
    expect(out).not.toContain("pnpm check");
  });

  it("counts down while rate limited", () => {
    const store = getDefaultStore();
    store.set(turnPhaseBySessionAtom, {
      "gw-tail": { phase: "rate_limited", text: "被限流，5 秒后重试", since: Date.now(), retryInS: 5 },
    });
    try {
      const events: ActivityEvent[] = [{ kind: "user", id: "u", at: Date.now(), text: "x" }];
      const out = html(<ActivityTail events={events} sessionId="gw-tail" />);
      expect(out).toContain(">被限流<");
      expect(out).toContain("5 秒后重试");
      expect(out).not.toContain("还剩");
      expect(out).toContain('data-tone="retrying"');
    } finally {
      store.set(turnPhaseBySessionAtom, {});
    }
  });

  it("shows the user wait in the warning tone without a timer", () => {
    const events: ActivityEvent[] = [
      { kind: "user", id: "u", at: Date.now() - 5_000, text: "升级依赖" },
      { kind: "state", id: "w", at: Date.now() - 4_000, state: "waiting_user", detail: "现在就升级吗？" },
    ];
    const out = html(<ActivityTail events={events} />);
    expect(out).toContain("等待你的决定：现在就升级吗？");
    expect(out).toContain('data-tone="waiting"');
    expect(out).not.toContain("秒");
  });
});
