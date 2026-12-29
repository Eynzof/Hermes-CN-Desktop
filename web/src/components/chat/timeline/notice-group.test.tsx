// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../chat-types";
import { MessageTimeline } from "../message-timeline";
import {
  NOTICE_GROUP_MIN_COUNT,
  NOTICE_GROUP_VISIBLE_TAIL,
  partitionTimelineNotices,
} from "./notice-group";

function sysNotice(id: string, text: string, createdAt = 1_700_000_000_000): ChatMessage {
  return { id, role: "system", createdAt, text, status: "complete" };
}

afterEach(() => {
  cleanup();
});

describe("NoticeGroup consecutive system notice folding", () => {
  it("leaves runs shorter than 4 notices unfolded and folds >= 4 keeping the latest 3 visible", () => {
    const day = (ts: number) => new Date(ts).toDateString();
    const three = [sysNotice("n1", "提示 1"), sysNotice("n2", "提示 2"), sysNotice("n3", "提示 3")];
    const seg3 = partitionTimelineNotices(three, 0, { getDayKey: day });
    expect(seg3).toHaveLength(3);
    expect(seg3.every((seg) => seg.kind === "message")).toBe(true);

    const six = Array.from({ length: 6 }, (_, i) => sysNotice(`n${i + 1}`, `例行提示 ${i + 1}`));
    const seg6 = partitionTimelineNotices(six, 0, { getDayKey: day });
    expect(seg6).toHaveLength(1);
    expect(seg6[0]?.kind).toBe("notice-group");
    if (seg6[0]?.kind === "notice-group") {
      expect(seg6[0].older).toHaveLength(6 - NOTICE_GROUP_VISIBLE_TAIL);
      expect(seg6[0].recent).toHaveLength(NOTICE_GROUP_VISIBLE_TAIL);
    }
    expect(NOTICE_GROUP_MIN_COUNT).toBe(4);
  });

  it("never folds error system notices or compression summaries into a routine notice group", () => {
    const messages: ChatMessage[] = [
      sysNotice("n1", "系统提示 1"),
      sysNotice("n2", "系统提示 2"),
      { ...sysNotice("err1", "请求失败"), error: true },
      sysNotice("n3", "系统提示 3"),
      sysNotice("n4", "系统提示 4"),
    ];
    const segs = partitionTimelineNotices(messages, 0, { getDayKey: () => "today" });
    expect(segs.every((seg) => seg.kind === "message")).toBe(true);
  });

  it("shows latest 3 notices by default, expands earlier notices on click, and auto-expands on find-in-page match", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", createdAt: 1_000, text: "开始任务" },
      sysNotice("s1", "已连接工作区 AlphaNeedleKeyword", 2_000),
      sysNotice("s2", "已同步上下文配置", 2_100),
      sysNotice("s3", "已切换模型路由", 2_200),
      sysNotice("s4", "后台进程已完成", 2_300),
      sysNotice("s5", "已生成快照检查点", 2_400),
    ];

    const { container, rerender } = render(
      <MemoryRouter>
        <MessageTimeline messages={messages} />
      </MemoryRouter>,
    );

    const toggle = screen.getByTestId("notice-group-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("展开更早的 2 条系统提示");

    // Latest 3 are visible; earlier 2 are folded away.
    expect(screen.getByText("已切换模型路由")).toBeTruthy();
    expect(screen.getByText("后台进程已完成")).toBeTruthy();
    expect(screen.getByText("已生成快照检查点")).toBeTruthy();
    expect(screen.queryByText(/AlphaNeedleKeyword/)).toBeNull();

    // Clicking toggle expands the earlier 2 notices.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toContain("收起更早的 2 条系统提示");
    expect(screen.getByText(/AlphaNeedleKeyword/)).toBeTruthy();

    // Collapse back, then run in-page Find matching hidden notice s1 -> MUST auto-expand and highlight!
    fireEvent.click(toggle);
    expect(screen.queryByText(/AlphaNeedleKeyword/)).toBeNull();

    rerender(
      <MemoryRouter>
        <MessageTimeline
          messages={messages}
          findExternal={{
            active: true,
            query: "AlphaNeedleKeyword",
            activeIndex: 0,
            onMatchesChange: () => {},
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("notice-group-toggle").getAttribute("aria-expanded")).toBe("true");
    const marks = container.querySelectorAll('mark[data-find-match="true"]');
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(marks[0]?.textContent).toBe("AlphaNeedleKeyword");

    // P2-2: user can still manually collapse the notice group while findQuery remains active.
    fireEvent.click(screen.getByTestId("notice-group-toggle"));
    expect(screen.getByTestId("notice-group-toggle").getAttribute("aria-expanded")).toBe("false");
  });
});
