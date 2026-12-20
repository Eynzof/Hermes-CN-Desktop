import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/lib/gateway-client", () => ({ getGatewayClient: () => ({ request: h.request }) }));

import {
  BOT_CHAT_TITLE,
  BotMetaConflictError,
  agentHandle,
  agentLabel,
  agentOfChat,
  botChatCreateParams,
  botMetaOf,
  parseRoster,
  toAgents,
  writeAgentAvatar,
  writeAgentDescription,
  writeBotMeta,
} from "./roster";

const row = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  path: `/h/profiles/${name}`,
  is_default: name === "default",
  model: "m",
  provider: "p",
  description: "",
  display_name: "",
  ui_meta_revisions: {},
  ...extra,
});

describe("名册：profiles.list 的结果", () => {
  it("整理字段，认不出的行跳过", () => {
    const roster = parseRoster({
      profiles: [
        row("default", { has_avatar: true }),
        row("alice", {
          ui_meta: { "hermes-bots": { title: "研究员" } },
          ui_meta_revisions: { "hermes-bots": 3 },
          canonical_session: { id: "s1", resolved_id: "s2", preview: "你好", last_active: 100 },
        }),
        { name: "" },
        "garbage",
      ],
    });
    expect(roster.map((p) => p.name)).toEqual(["default", "alice"]);
    expect(roster[0]).toMatchObject({ isDefault: true, hasAvatar: true, uiMeta: null, canonical: null });
    expect(roster[1]).toMatchObject({
      revisions: { "hermes-bots": 3 },
      canonical: { id: "s1", resolvedId: "s2", preview: "你好", lastActive: 100 },
    });
  });

  it("没有 profiles 字段时是空名册", () => {
    expect(parseRoster(null)).toEqual([]);
    expect(parseRoster({ profiles: "x" })).toEqual([]);
  });

  it("只有 hermes-bots 是对象才算智能体（空对象也算），和内核一致", () => {
    const [a, b, c, d] = parseRoster({
      profiles: [
        row("a", { ui_meta: { "hermes-bots": {} } }),
        row("b", { ui_meta: { "hermes-bots": "yes" } }),
        row("c", { ui_meta: { other: {} } }),
        row("d"),
      ],
    });
    expect(botMetaOf(a!)).toEqual({});
    expect(botMetaOf(b!)).toBeNull();
    expect(botMetaOf(c!)).toBeNull();
    expect(botMetaOf(d!)).toBeNull();
  });
});

describe("名册：名字", () => {
  it("默认档案叫 @hermes；已经有 hermes 档案时叫 @default", () => {
    expect(agentHandle("default", ["default", "alice"])).toBe("hermes");
    expect(agentHandle("default", ["default", "hermes"])).toBe("default");
    expect(agentHandle("alice", ["default", "alice"])).toBe("alice");
  });

  it("显示名：头衔 → 档案显示名 → 默认档案叫 Hermes → 档案名", () => {
    const base = { name: "alice", isDefault: false, displayName: "" };
    expect(agentLabel(base, { title: " 研究员 " })).toBe("研究员");
    expect(agentLabel({ ...base, displayName: "Alice" }, {})).toBe("Alice");
    expect(agentLabel({ name: "default", isDefault: true, displayName: "" }, null)).toBe("Hermes");
    expect(agentLabel(base, null)).toBe("alice");
  });

  it("智能体按常驻对话最近活动排序，隐藏的也在名单里", () => {
    const agents = toAgents(parseRoster({
      profiles: [
        row("default"),
        row("old", { ui_meta: { "hermes-bots": { created: 5 } } }),
        row("busy", {
          ui_meta: { "hermes-bots": { hidden: true } },
          canonical_session: { id: "b1", last_active: 50 },
        }),
        row("new", { ui_meta: { "hermes-bots": { created: 9 } } }),
      ],
    }));
    expect(agents.map((a) => a.name)).toEqual(["busy", "new", "old"]);
    expect(agents[0]).toMatchObject({ hidden: true, handle: "busy" });
  });

  it("按会话 id 找到常驻对话的主人，压缩后的新 id 也认", () => {
    const agents = toAgents(parseRoster({
      profiles: [row("alice", { ui_meta: { "hermes-bots": {} }, canonical_session: { id: "s1", resolved_id: "s9" } })],
    }));
    expect(agentOfChat(agents, "s1", "alice")?.name).toBe("alice");
    expect(agentOfChat(agents, "s9", undefined)?.name).toBe("alice");
    expect(agentOfChat(agents, "s1", "bob")).toBeUndefined();
    expect(agentOfChat(agents, "x", "alice")).toBeUndefined();
  });
});

describe("名册：写入和建常驻对话", () => {
  afterEach(() => h.request.mockReset());

  it("写标记时带上读到的写入次数", async () => {
    h.request.mockResolvedValue({ ok: true, applied: { ui_meta: true } });
    await writeBotMeta({ name: "alice", revisions: { "hermes-bots": 2 } }, { title: "研究员" });
    expect(h.request).toHaveBeenCalledWith("profiles.configure", {
      name: "alice",
      ui_meta: { "hermes-bots": { title: "研究员" } },
      ui_meta_expected_revisions: { "hermes-bots": 2 },
    });
  });

  it("移出名册是写 null", async () => {
    h.request.mockResolvedValue({ ok: true, applied: { ui_meta: true } });
    await writeBotMeta({ name: "alice", revisions: {} }, null);
    expect(h.request.mock.calls[0]![1]).toMatchObject({
      ui_meta: { "hermes-bots": null },
      ui_meta_expected_revisions: { "hermes-bots": 0 },
    });
  });

  it("被别处改过时报冲突，没写成时报错", async () => {
    h.request.mockResolvedValueOnce({ ok: false, applied: { ui_meta: false, ui_meta_conflicts: ["hermes-bots"] } });
    await expect(writeBotMeta({ name: "a", revisions: {} }, {})).rejects.toBeInstanceOf(BotMetaConflictError);
    h.request.mockResolvedValueOnce({ ok: false, applied: { ui_meta: false } });
    await expect(writeBotMeta({ name: "a", revisions: {} }, {})).rejects.toThrow("没能保存");
  });

  it("常驻对话的标题照抄 Bot Chat，隐藏、跟着档案的模型走", () => {
    expect(botChatCreateParams("alice")).toEqual({
      profile: "alice",
      title: BOT_CHAT_TITLE,
      hidden: true,
      follow_profile_config: true,
    });
    expect(BOT_CHAT_TITLE).toBe("Bot Chat");
    // 当前档案自己的常驻对话不带 profile，请求和单档案时一样。
    expect(botChatCreateParams("default")).not.toHaveProperty("profile");
  });
});

describe("名册：编辑", () => {
  afterEach(() => h.request.mockReset());

  it("挑的团子只认内置的 id，别的写法（包括旧的颜色）当没挑", () => {
    const agents = toAgents(parseRoster({
      profiles: [
        row("a", { ui_meta: { "hermes-bots": { blob: "blob-07" } } }),
        row("b", { ui_meta: { "hermes-bots": { blob: "blob-99", color: "#10B981" } } }),
        row("c", { ui_meta: { "hermes-bots": {} } }),
      ],
    }));
    expect(agents.map((a) => [a.name, a.blob])).toEqual([["a", "blob-07"], ["b", undefined], ["c", undefined]]);
  });

  it("简介写进档案的 description", async () => {
    h.request.mockResolvedValue({ ok: true, applied: { description: true } });
    await writeAgentDescription("alice", "  查资料  ");
    expect(h.request).toHaveBeenCalledWith("profiles.configure", { name: "alice", description: "查资料" });
    h.request.mockResolvedValue({ ok: false, applied: { description: false } });
    await expect(writeAgentDescription("alice", "x")).rejects.toThrow("没能保存简介");
  });

  it("头像：换图传 data，去掉传 clear", async () => {
    h.request.mockResolvedValue({ ok: true, asset: "avatar", size: 3 });
    await writeAgentAvatar("alice", "data:image/png;base64,AAAA");
    await writeAgentAvatar("alice", null);
    expect(h.request.mock.calls).toEqual([
      ["profiles.set_asset", { name: "alice", asset: "avatar", data: "data:image/png;base64,AAAA" }],
      ["profiles.set_asset", { name: "alice", asset: "avatar", clear: true }],
    ]);
    h.request.mockResolvedValue({ ok: false });
    await expect(writeAgentAvatar("alice", null)).rejects.toThrow("没能去掉头像");
  });
});
