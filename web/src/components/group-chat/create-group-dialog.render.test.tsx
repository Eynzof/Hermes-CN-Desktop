// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfileSummary } from "@hermes/protocol";
import { resolveProfileDisplay, type ProfileBotMeta } from "@/lib/profile-display";
import { CreateGroupDialog } from "./create-group-dialog";

const h = vi.hoisted(() => ({
  gateway: { phase: "running", holdWrites: false, checking: false },
  mutate: vi.fn(),
  seatableProfiles: ["default", "alice"] as string[],
  profiles: [] as Array<Partial<ProfileSummary> & { name: string }>,
  bots: [] as ProfileBotMeta[],
  customLabels: {} as Record<string, string>,
}));

vi.mock("@/hooks/use-group-chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-group-chat")>();
  return {
    groupCreateHoldText: actual.groupCreateHoldText,
    useGroupCapabilities: () => ({
      data: { seatable_profiles: h.seatableProfiles, methods: ["groups.create"] },
      isLoading: false,
    }),
    useCreateGroupRoom: () => ({ isPending: false, mutate: h.mutate, reset: () => undefined }),
    useGroupGatewayState: () => h.gateway,
  };
});

vi.mock("@/hooks/use-profiles", () => ({
  useProfiles: () => ({ data: h.profiles, isLoading: false }),
}));

vi.mock("@/hooks/use-profile-display", () => ({
  useProfileDisplayResolver: () => ({
    labels: h.customLabels,
    bots: h.bots,
    resolve: (name: string | null | undefined) =>
      resolveProfileDisplay(name, { bots: h.bots, customLabels: h.customLabels }),
    format: (name: string | null | undefined) => {
      const info = resolveProfileDisplay(name, { bots: h.bots, customLabels: h.customLabels });
      return info.secondarySlug ? `${info.label} (${info.secondarySlug})` : info.label;
    },
  }),
}));

vi.mock("@/components/bots/profile-avatar", () => ({
  ProfileAvatar: ({ profile }: { profile: string }) => <span data-testid={`avatar-${profile}`} />,
}));

const renderDialog = () =>
  render(<CreateGroupDialog open onOpenChange={() => undefined} onCreated={() => undefined} />);
const pickTwo = () => {
  for (const box of screen.getAllByRole("checkbox").slice(0, 2)) fireEvent.click(box);
};
const submitButton = () => screen.getByRole("button", { name: "建群" }) as HTMLButtonElement;

beforeEach(() => {
  h.gateway = { phase: "running", holdWrites: false, checking: false };
  h.mutate.mockReset();
  h.seatableProfiles = ["default", "alice"];
  h.profiles = [];
  h.bots = [];
  h.customLabels = {};
});
afterEach(cleanup);

describe("建群对话框：网关起来之前不让建", () => {
  it("网关在跑：照常能建", () => {
    renderDialog();
    pickTwo();
    expect(submitButton().disabled).toBe(false);
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });

  it("对话框开着时网关重启（启动中）：按钮灰掉、说明原因，提交也不发", () => {
    const { rerender } = renderDialog();
    pickTwo();
    h.gateway = { phase: "starting", holdWrites: true, checking: false };
    rerender(<CreateGroupDialog open onOpenChange={() => undefined} onCreated={() => undefined} />);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId("group-create-hold").textContent).toBe("群聊服务启动中，稍等一下再建群");
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("第一次网关状态还没回来：说正在确认，不让建", () => {
    h.gateway = { phase: "off", holdWrites: true, checking: true };
    renderDialog();
    pickTwo();
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId("group-create-hold").textContent).toBe("正在确认群聊服务状态，稍等一下再建群");
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).not.toHaveBeenCalled();
  });

  it("超过上限（只提示不拦）、已暂停：能建", () => {
    h.gateway = { phase: "paused", holdWrites: false, checking: false };
    renderDialog();
    pickTwo();
    expect(screen.queryByTestId("group-create-hold")).toBeNull();
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
  });
});

describe("建群对话框：中文显示名优先、多选上限与组长联动", () => {
  it("优先展示智能体中文标题与 slug 副标，未填群名时用中文标题拼默认群名并写入 display_name", () => {
    h.seatableProfiles = ["default", "archivist", "cfo", "chief"];
    h.profiles = [
      { name: "default", model: "huihui-qwen4-35b", description: "" },
      { name: "archivist", model: "qwen3.8-flash", description: "档案沉淀与复盘官：只读汇总" },
      { name: "cfo", model: "qwen3.8-flash", description: "财务核算与预算官：负责预算" },
      { name: "chief", model: "claude-sonnet-4", description: "全局调度与任务拆解" },
    ];
    h.bots = [
      { name: "archivist", title: "档案官", label: "档案官" },
      { name: "cfo", title: "财务官", label: "财务官" },
    ];
    h.customLabels = { chief: "幕僚长" };

    renderDialog();

    const list = screen.getByRole("group", { name: "选择成员" });
    const defaultCheckbox = within(list).getByRole("checkbox", { name: /^Hermes/ });
    const archivistCheckbox = within(list).getByRole("checkbox", { name: /^档案官/ });
    const cfoCheckbox = within(list).getByRole("checkbox", { name: /^财务官/ });
    const chiefCheckbox = within(list).getByRole("checkbox", { name: /^幕僚长/ });

    expect(defaultCheckbox).toBeTruthy();
    expect(archivistCheckbox.closest("label")?.textContent).toContain("archivist");
    expect(cfoCheckbox.closest("label")?.textContent).toContain("cfo");
    expect(chiefCheckbox.closest("label")?.textContent).toContain("chief");

    // 勾选档案官、财务官
    fireEvent.click(archivistCheckbox);
    expect(submitButton().disabled).toBe(true);
    expect(screen.getByTestId("group-create-status").textContent).toContain("还需至少再选 1 位成员");

    fireEvent.click(cfoCheckbox);
    expect(submitButton().disabled).toBe(false);
    expect(screen.getByTestId("group-create-count").textContent).toBe("已选 2/6");
    expect(screen.getByTestId("group-create-status").textContent).toBe("已选 2 位成员");

    // 提交建群：未填群名时按中文名拼接，且 members 携带 display_name
    fireEvent.submit(submitButton().closest("form")!);
    expect(h.mutate).toHaveBeenCalledTimes(1);
    const payload = h.mutate.mock.calls[0]![0];
    expect(payload.name).toBe("档案官、财务官");
    expect(payload.routing).toBe("everyone");
    expect(payload.leadMemberId).toBeUndefined();
    expect(payload.members).toEqual([
      {
        member_id: "archivist",
        profile: "archivist",
        handle: "archivist",
        display_name: "档案官",
        target: { kind: "local", profile: "archivist" },
      },
      {
        member_id: "cfo",
        profile: "cfo",
        handle: "cfo",
        display_name: "财务官",
        target: { kind: "local", profile: "cfo" },
      },
    ]);
  });

  it("成员超过 6 个时显示搜索过滤并严格限制最多勾选 6 位，支持通过已选预览条移除", () => {
    h.seatableProfiles = ["default", "archivist", "cfo", "chief", "ops", "qa", "researcher"];
    h.bots = [
      { name: "archivist", title: "档案官" },
      { name: "cfo", title: "财务官" },
      { name: "chief", title: "幕僚长" },
      { name: "ops", title: "运维官" },
      { name: "qa", title: "质检官" },
      { name: "researcher", title: "调研专家" },
    ];

    renderDialog();

    // 超过 6 个候选时出现轻量搜索框
    const search = screen.getByRole("textbox", { name: "筛选成员" }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: "调研" } });
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: /^调研专家/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(7);

    // 依次选满 6 位
    for (const box of checkboxes.slice(0, 6)) fireEvent.click(box);
    expect(screen.getByTestId("group-create-count").textContent).toBe("已选 6/6");
    // 第 7 位自动禁用
    expect(checkboxes[6]!.disabled).toBe(true);

    // 点已选预览条上的移除按钮释放一个名额
    fireEvent.click(screen.getByRole("button", { name: "移除 档案官" }));
    expect(screen.getByTestId("group-create-count").textContent).toBe("已选 5/6");
    expect((screen.getAllByRole("checkbox")[6] as HTMLInputElement).disabled).toBe(false);
  });

  it("组长分配模式联动可选组长列表、切换与移除回退，并正确提交群名与群目标", () => {
    h.seatableProfiles = ["archivist", "cfo", "chief"];
    h.bots = [
      { name: "archivist", title: "档案官" },
      { name: "cfo", title: "财务官" },
      { name: "chief", title: "幕僚长" },
    ];

    renderDialog();

    fireEvent.change(screen.getByLabelText("群名"), { target: { value: "季度复盘委员会" } });
    fireEvent.change(screen.getByLabelText("群目标（可选）"), {
      target: { value: "汇总 Q4 预算偏差并给出下季度行动项。" },
    });

    const list = screen.getByRole("group", { name: "选择成员" });
    fireEvent.click(within(list).getByRole("checkbox", { name: /^档案官/ }));
    fireEvent.click(within(list).getByRole("checkbox", { name: /^财务官/ }));
    fireEvent.click(within(list).getByRole("checkbox", { name: /^幕僚长/ }));

    // 切换到组长分配
    fireEvent.click(screen.getByRole("radio", { name: /组长分配/ }));
    const leadSelect = screen.getByRole("combobox", { name: "组长" }) as HTMLSelectElement;
    expect(Array.from(leadSelect.options).map((o) => o.textContent)).toEqual(["档案官", "财务官", "幕僚长"]);
    expect(leadSelect.value).toBe("archivist");

    // 改选财务官为组长
    fireEvent.change(leadSelect, { target: { value: "cfo" } });
    expect(screen.getByTestId("group-create-status").textContent).toBe("已选 3 位成员 · 组长：财务官");

    // 取消勾选财务官后，组长自动回退为剩余第一位（档案官）
    fireEvent.click(within(list).getByRole("checkbox", { name: /^财务官/ }));
    expect(leadSelect.value).toBe("archivist");
    expect(screen.getByTestId("group-create-status").textContent).toBe("已选 2 位成员 · 组长：档案官");

    // 改选幕僚长并提交
    fireEvent.change(leadSelect, { target: { value: "chief" } });
    fireEvent.submit(submitButton().closest("form")!);

    expect(h.mutate).toHaveBeenCalledTimes(1);
    const payload = h.mutate.mock.calls[0]![0];
    expect(payload.name).toBe("季度复盘委员会");
    expect(payload.routing).toBe("lead");
    expect(payload.leadMemberId).toBe("chief");
    expect(payload.purpose).toBe("汇总 Q4 预算偏差并给出下季度行动项。");
    expect(payload.members.map((m: { profile: string }) => m.profile)).toEqual(["archivist", "chief"]);
  });
});
