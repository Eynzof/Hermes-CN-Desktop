// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blobIdOf } from "@/lib/bots/blob-avatars";
import { parseRoster, toAgents } from "@/lib/bots/roster";

const h = vi.hoisted(() => ({
  edit: { mutate: vi.fn(), isPending: false },
  navigate: vi.fn(),
}));
vi.mock("@/hooks/use-agents", () => ({
  useEditAgent: () => h.edit,
  useAgentAvatar: () => ({ data: undefined }),
}));
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}));

import { AgentEditDialog, agentEditChanges } from "./agent-edit-dialog";

const [alice, bob] = toAgents(parseRoster({
  profiles: [
    { name: "alice", description: "查资料", has_avatar: true, ui_meta: { "hermes-bots": { title: "研究员", created: 2 } } },
    { name: "bob", ui_meta: { "hermes-bots": { blob: "blob-03", color: "#ef4444", created: 1 } } },
  ],
}));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("编辑智能体：算出改了什么", () => {
  const same = { title: "研究员", description: "查资料", blob: blobIdOf("alice"), avatar: { kind: "keep" } as const };
  const other = blobIdOf("alice") === "blob-09" ? "blob-10" : "blob-09";

  it("什么都没改是 null", () => {
    expect(agentEditChanges(alice!, same)).toBeNull();
    expect(agentEditChanges(alice!, { ...same, title: " 研究员 ", description: "查资料 " })).toBeNull();
  });

  it("只带改过的部分；清空头衔是去掉字段；挑了别的团子才写 blob，旧的颜色不动", () => {
    expect(agentEditChanges(alice!, { ...same, title: "" })).toEqual({ name: "alice", meta: { title: undefined } });
    expect(agentEditChanges(alice!, { ...same, blob: other })).toEqual({ name: "alice", meta: { blob: other } });
    expect(agentEditChanges(bob!, { title: "", description: "", blob: "blob-03", avatar: { kind: "keep" } })).toBeNull();
    expect(agentEditChanges(bob!, { title: "", description: "", blob: "blob-05", avatar: { kind: "keep" } }))
      .toEqual({ name: "bob", meta: { blob: "blob-05" } });
    expect(agentEditChanges(alice!, { ...same, description: "写综述" })).toEqual({ name: "alice", description: "写综述" });
    expect(agentEditChanges(alice!, { ...same, avatar: { kind: "clear" } })).toEqual({ name: "alice", avatar: null });
  });
});

describe("编辑智能体对话框", () => {
  it("填好原来的设置；没改时不能保存，改了才能", () => {
    render(<AgentEditDialog agent={alice!} onClose={vi.fn()} />);
    expect(screen.getByText("· @alice")).toBeTruthy();
    const title = screen.getByDisplayValue("研究员");
    expect(screen.getByDisplayValue("查资料")).toBeTruthy();
    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(title, { target: { value: "资料研究员" } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(h.edit.mutate).toHaveBeenCalledWith({ name: "alice", meta: { title: "资料研究员" } }, expect.anything());
  });

  it("没颜色可选了，只能挑团子；挑过的那个是选中的", () => {
    render(<AgentEditDialog agent={bob!} onClose={vi.fn()} />);
    expect(screen.queryByRole("radiogroup", { name: "颜色" })).toBeNull();
    const group = screen.getByRole("radiogroup", { name: "内置头像" });
    expect(group.querySelectorAll('[role="radio"]')).toHaveLength(20);
    expect(screen.getByRole("radio", { name: "团子 3" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "团子 5" }));
    expect(screen.getByRole("radio", { name: "团子 5" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "团子 3" }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(h.edit.mutate.mock.calls[0]![0]).toEqual({ name: "bob", meta: { blob: "blob-05" } });
  });

  it("有上传的图片时哪个团子都没选中；挑一个团子就去掉图片", () => {
    render(<AgentEditDialog agent={alice!} onClose={vi.fn()} />);
    const radios = screen.getAllByRole("radio");
    expect(radios.every((radio) => radio.getAttribute("aria-checked") === "false")).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "团子 9" }));
    expect(screen.getByRole("radio", { name: "团子 9" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("button", { name: "上传图片" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const sent = h.edit.mutate.mock.calls[0]![0];
    expect(sent).toMatchObject({ name: "alice", avatar: null });
    expect(sent.meta).toEqual(blobIdOf("alice") === "blob-09" ? undefined : { blob: "blob-09" });
  });

  it("去掉图片可以撤销；保存时传 null", () => {
    render(<AgentEditDialog agent={alice!} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "去掉图片" }));
    expect(screen.getByRole("button", { name: "撤销" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "上传图片" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(h.edit.mutate.mock.calls[0]![0]).toEqual({ name: "alice", avatar: null });
  });

  it("上传图片后先预览，保存时带上；格式不对就提示", async () => {
    render(<AgentEditDialog agent={bob!} onClose={vi.fn()} />);
    const input = screen.getByLabelText("选择头像图片");
    fireEvent.change(input, { target: { files: [new File(["GIF89a"], "a.gif", { type: "image/gif" })] } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("PNG、JPG 或 WebP"));
    fireEvent.change(input, { target: { files: [new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "a.png", { type: "image/png" })] } });
    const preview = await screen.findByAltText("新头像预览");
    expect(preview.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(h.edit.mutate.mock.calls[0]![0]).toMatchObject({ name: "bob", avatar: expect.stringMatching(/^data:image\/png/) });
  });

  it("保存成功关掉；失败把原因留在对话框里", () => {
    const onClose = vi.fn();
    render(<AgentEditDialog agent={alice!} onClose={onClose} />);
    fireEvent.change(screen.getByDisplayValue("查资料"), { target: { value: "写综述" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const options = h.edit.mutate.mock.calls[0]![1] as { onSuccess: () => void; onError: (e: Error) => void };
    options.onError(new Error("简介没保存：没能保存简介"));
    return waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("简介没保存：没能保存简介");
      options.onSuccess();
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("模型和人设去档案页改", () => {
    const onClose = vi.fn();
    render(<AgentEditDialog agent={alice!} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "模型、人设和技能在档案页改" }));
    expect(onClose).toHaveBeenCalled();
    expect(h.navigate).toHaveBeenCalledWith("/profiles");
  });
});
