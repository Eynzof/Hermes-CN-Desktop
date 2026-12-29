// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { fetchJSON, putJSON } from "@/lib/transport";
import { flushPageState } from "@/lib/exit-flush-host";
import {
  SoulStore,
  createMemoryBackend,
  hashSoul,
  resetSoulStoresForTests,
  setSoulStoreBackendForTests,
} from "@/lib/soul-store";
import { SoulRoute } from "./soul";

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  postJSON: vi.fn(),
  patchJSON: vi.fn(),
  deleteJSON: vi.fn(),
  raceAbort: vi.fn(),
}));

const mockFetch = vi.mocked(fetchJSON);
const mockPut = vi.mocked(putJSON);

let disk: { content: string; exists: boolean };
let backend: ReturnType<typeof createMemoryBackend>;

function renderRoute(initialEntries: string[] = ["/soul"], qc?: QueryClient) {
  const client = qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries}>
        <SoulRoute />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { qc: client, ...utils };
}

const textarea = () => screen.getByLabelText("人格内容") as HTMLTextAreaElement;

beforeEach(() => {
  resetSoulStoresForTests();
  backend = createMemoryBackend();
  setSoulStoreBackendForTests(backend);
  disk = { content: "# 原有人格\n直接、务实。", exists: true };
  mockFetch.mockReset();
  mockPut.mockReset();
  mockFetch.mockImplementation(async (path: string) => {
    if (String(path).endsWith("/soul")) return { ...disk } as never;
    if (String(path).startsWith("/api/profiles")) return { profiles: [] } as never;
    throw new Error(`unexpected fetch ${path}`);
  });
  mockPut.mockImplementation(async (_path: string, body: unknown) => {
    disk = { content: (body as { content: string }).content, exists: true };
    return { ok: true } as never;
  });
});

afterEach(() => {
  cleanup();
  setSoulStoreBackendForTests(null);
});

describe("/soul catalog view", () => {
  it("renders compact active persona bar without idle green status bar, SOUL.md, or raw default slug", async () => {
    renderRoute(["/soul"]);

    const bar = await screen.findByTestId("active-persona-bar");
    expect(bar.textContent).toContain("原有人格");
    expect(bar.textContent).toContain("自定义");
    expect(bar.textContent).toContain("直接、务实。");
    expect(bar.textContent).not.toContain("已同步");
    expect(bar.textContent).not.toContain("SOUL.md");
    expect(document.body.textContent).not.toContain("SOUL.md");
    expect(document.body.textContent).not.toContain("人格市场");
    expect(document.body.textContent).toContain("默认档案");
    expect(document.body.textContent).not.toContain("(default)");
  });

  it("renders monochrome @hermes/icons SVGs on catalog cards without native colored emojis", async () => {
    renderRoute(["/soul"]);

    const list = await screen.findByRole("list", { name: "人格列表" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.length).toBe(24);
    for (const card of cards) {
      expect(card.querySelector("svg")).not.toBeNull();
      expect(card.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
    }
  });

  it("filters personas by search and category pills and resets cleanly", async () => {
    renderRoute(["/soul"]);
    await screen.findByRole("list", { name: "人格列表" });

    const pillGroup = screen.getByRole("group", { name: "领域筛选" });
    fireEvent.click(within(pillGroup).getByRole("button", { name: /安全合规/ }));
    expect(screen.getByText("匹配 10 个")).toBeTruthy();

    const search = screen.getByLabelText("搜索人格") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "合规审计师" } });
    expect(screen.getByText("匹配 1 个")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "人格列表" })).getAllByRole("listitem")).toHaveLength(1);

    fireEvent.change(search, { target: { value: "no-match-persona-xyz" } });
    expect(screen.getByText("没有匹配的人格")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
    expect(search.value).toBe("");
    expect(within(screen.getByRole("list", { name: "人格列表" })).getAllByRole("listitem")).toHaveLength(24);
  });

  it("opens preview drawer, confirms overwrite, applies persona, and supports apply-and-edit", async () => {
    renderRoute(["/soul"]);
    await screen.findByRole("list", { name: "人格列表" });

    const pillGroup = screen.getByRole("group", { name: "领域筛选" });
    fireEvent.click(within(pillGroup).getByRole("button", { name: /安全合规/ }));
    fireEvent.change(screen.getByLabelText("搜索人格"), { target: { value: "合规审计师" } });

    const card = within(screen.getByRole("list", { name: "人格列表" })).getByRole("listitem");
    fireEvent.click(card);

    const drawer = await screen.findByRole("dialog", { name: "合规审计师" });
    await waitFor(() =>
      expect(within(drawer).getByRole("button", { name: "设为当前人格" }).hasAttribute("disabled")).toBe(false),
    );
    expect(drawer.textContent).not.toContain("SOUL.md");

    // 切换渲染预览 / 原文
    fireEvent.click(within(drawer).getByRole("tab", { name: "原文" }));
    expect(drawer.querySelector("pre")?.textContent).toContain("合规审计师");
    fireEvent.click(within(drawer).getByRole("tab", { name: "渲染预览" }));

    // 取消覆盖不改动现有内容
    fireEvent.click(within(drawer).getByRole("button", { name: "设为当前人格" }));
    const confirm = await screen.findByTestId("persona-overwrite-dialog");
    expect(confirm.textContent).toContain("替换为新的人格？");
    expect(confirm.textContent).not.toContain("SOUL.md");
    expect(confirm.textContent).toContain("目标档案：默认档案");
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(mockPut).not.toHaveBeenCalled();

    // 确认替换并更新顶部摘要条
    fireEvent.click(within(drawer).getByRole("button", { name: "设为当前人格" }));
    const confirm2 = await screen.findByTestId("persona-overwrite-dialog");
    fireEvent.click(within(confirm2).getByRole("button", { name: "确认替换" }));
    await waitFor(() => expect(disk.content).toContain("合规审计师"));
    await waitFor(() => expect(drawer.textContent).toContain("已设为「默认档案」的当前人格"));

    // 存为预设
    fireEvent.click(within(drawer).getByRole("button", { name: "存为预设" }));
    await waitFor(() => expect(drawer.textContent).toContain("已存为预设，可在顶部「预设」随时切换"));

    // 应用并编辑 -> 跳转到编辑视图
    fireEvent.click(within(drawer).getByRole("button", { name: "应用并编辑" }));
    const confirm3 = await screen.findByTestId("persona-overwrite-dialog");
    fireEvent.click(within(confirm3).getByRole("button", { name: "替换并编辑" }));
    await screen.findByTestId("soul-editor-view");
    expect(textarea().value).toContain("合规审计师");
  });

  it("quick-switches a preset from the active persona bar popover", async () => {
    const store = new SoulStore("default", { backend });
    await store.createPreset({ name: "代码审阅模式", content: "# 代码审阅\n关注边界条件。" });

    renderRoute(["/soul"]);
    const bar = await screen.findByTestId("active-persona-bar");
    fireEvent.click(within(bar).getByRole("button", { name: "预设 1" }));
    const option = await screen.findByRole("button", { name: /代码审阅模式/ });
    fireEvent.click(option);

    await waitFor(() => expect(disk.content).toBe("# 代码审阅\n关注边界条件。"));
    await waitFor(() => expect(screen.getByTestId("active-persona-bar").textContent).toContain("代码审阅模式"));
  });
});

describe("/soul editor view", () => {
  it("supports edit/preview toggle, saves with ⌘S, records history, and clears draft", async () => {
    renderRoute(["/soul?tab=custom"]);
    await waitFor(() => expect(textarea().value).toBe(disk.content));
    expect(document.body.textContent).not.toContain("SOUL.md");

    fireEvent.change(textarea(), { target: { value: "# 新人格\n简洁直接。" } });
    expect(screen.getAllByText("未保存").length).toBeGreaterThan(0);

    // 切换预览
    fireEvent.click(screen.getByRole("tab", { name: "预览" }));
    expect(screen.getByLabelText("人格预览").textContent).toContain("新人格");
    fireEvent.click(screen.getByRole("tab", { name: "编辑" }));

    // 草稿在防抖后落盘
    await waitFor(async () => {
      expect(await new SoulStore("default", { backend }).readDraft()).toMatchObject({
        content: "# 新人格\n简洁直接。",
      });
    });

    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    expect(disk.content).toBe("# 新人格\n简洁直接。");
    await screen.findByText(/已保存。之后新开的对话会使用这份人格/);

    const store = new SoulStore("default", { backend });
    const index = await store.loadIndex();
    expect(index.versions.map((v) => v.source)).toEqual(["manual", "initial"]);
    await waitFor(async () => expect(await store.readDraft()).toBeNull());
  });

  it("offers to restore or discard a leftover draft and keeps textarea locked", async () => {
    const store = new SoulStore("default", { backend });
    await store.writeDraft({
      content: "# 改到一半的人格",
      baseHash: hashSoul(disk.content),
      updatedAt: Date.now() - 5 * 60_000,
    });
    renderRoute(["/soul?tab=custom"]);

    await screen.findByText(/有一份未保存草稿/);
    expect(textarea().readOnly).toBe(true);
    expect(textarea().value).toBe(disk.content);

    fireEvent.click(screen.getByRole("button", { name: "恢复草稿" }));
    expect(textarea().readOnly).toBe(false);
    expect(textarea().value).toBe("# 改到一半的人格");
    expect(screen.queryByText(/有一份未保存草稿/)).toBeNull();
  });

  it("discards a leftover draft from disk", async () => {
    const store = new SoulStore("default", { backend });
    await store.writeDraft({
      content: "# 草稿",
      baseHash: hashSoul(disk.content),
      updatedAt: Date.now(),
    });
    renderRoute(["/soul?tab=custom"]);
    await screen.findByText(/有一份未保存草稿/);
    fireEvent.click(screen.getByRole("button", { name: "丢弃" }));
    expect(textarea().value).toBe(disk.content);
    await waitFor(async () => expect(await store.readDraft()).toBeNull());
  });

  it.each(["save", "discard", "duplicate"] as const)(
    "holds exit until pending draft removal finishes after %s",
    async (operation) => {
      const store = new SoulStore("default", { backend });
      await store.writeDraft({
        content: operation === "duplicate" ? disk.content : "# 待处理草稿",
        baseHash: hashSoul(disk.content),
        updatedAt: Date.now(),
      });
      let release!: () => void;
      const removing = new Promise<void>((resolve) => {
        release = resolve;
      });
      const remove = backend.remove;
      backend.remove = vi.fn(async (profile, name) => {
        if (name === "draft.json") await removing;
        await remove(profile, name);
      });

      const { unmount } = renderRoute(["/soul?tab=custom"]);
      try {
        if (operation !== "duplicate") {
          await screen.findByText(/有一份未保存草稿/);
          if (operation === "discard") {
            fireEvent.click(screen.getByRole("button", { name: "丢弃" }));
          } else {
            fireEvent.click(screen.getByRole("button", { name: "恢复草稿" }));
            fireEvent.keyDown(window, { key: "s", metaKey: true });
            await screen.findByText(/已保存。之后新开的对话会使用这份人格/);
          }
        }
        await waitFor(() => expect(backend.remove).toHaveBeenCalledWith("default", "draft.json"));
        unmount();
        const confirmed = vi.fn();
        const flush = flushPageState().then(confirmed);
        await act(async () => {});
        expect(confirmed).not.toHaveBeenCalled();
        release();
        await flush;
        expect(confirmed).toHaveBeenCalledOnce();
        expect(await store.readDraft()).toBeNull();
      } finally {
        release();
      }
    },
  );

  it("pauses saving on external conflict, preserves external version in history, and saves mine on confirm", async () => {
    renderRoute(["/soul?tab=custom"]);
    await waitFor(() => expect(textarea().value).toBe(disk.content));
    fireEvent.change(textarea(), { target: { value: "# 我的改动" } });

    disk = { content: "# 别处改的", exists: true };
    fireEvent.click(screen.getByRole("button", { name: /^保存/ }));

    await screen.findByText("当前人格在外部被修改");
    expect(mockPut).not.toHaveBeenCalled();
    expect(disk.content).toBe("# 别处改的");

    fireEvent.click(screen.getByRole("button", { name: "保留我的改动" }));
    fireEvent.click(screen.getByRole("button", { name: /^保存/ }));
    await waitFor(() => expect(disk.content).toBe("# 我的改动"));

    const store = new SoulStore("default", { backend });
    const index = await store.loadIndex();
    const contents = await Promise.all(index.versions.map((v) => store.readVersion(v.id)));
    expect(contents).toContain("# 别处改的");
  });

  it("reloads silently when changed externally without local edits and sanitizes notice copy", async () => {
    const store = new SoulStore("default", { backend });
    await store.recordWrite(disk.content, "manual");
    const { qc } = renderRoute(["/soul?tab=custom"]);
    await waitFor(() => expect(textarea().value).toBe(disk.content));

    disk = { content: "# CLI 里改的", exists: true };
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["soul", "default"] });
    });
    await waitFor(() => expect(textarea().value).toBe("# CLI 里改的"));
    await screen.findByText("人格内容在外部被更新，已自动载入并记入历史。");
    expect(document.body.textContent).not.toContain("SOUL.md");
  });

  it("switches presets and rolls back a historical version", async () => {
    const store = new SoulStore("default", { backend });
    await store.recordWrite("# 旧版本内容", "manual");
    await store.createPreset({ name: "写作搭档", content: "# 写作" });

    renderRoute(["/soul?tab=custom"]);
    await screen.findByText("写作搭档");
    fireEvent.click(screen.getByRole("button", { name: "切换" }));
    await waitFor(() => expect(disk.content).toBe("# 写作"));
    expect(textarea().value).toBe("# 写作");

    // 切换到历史版本并恢复
    fireEvent.click(screen.getByRole("tab", { name: /历史版本/ }));
    const historyList = await screen.findByRole("list", { name: "历史版本" });
    const items = within(historyList).getAllByRole("button");
    fireEvent.click(items[items.length - 1]!);

    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "恢复这个版本" }).hasAttribute("disabled")).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复这个版本" }));
    await waitFor(() => expect(disk.content).toBe("# 旧版本内容"));
    expect(textarea().value).toBe("# 旧版本内容");
  });

  it("renders warm revisit with zero loading frames and preserves dirty draft on background refetch", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    qc.setQueryData(["soul", "default"], { content: disk.content, exists: true });

    let sawLoadingFrame = false;
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes("正在加载人格…")) {
        sawLoadingFrame = true;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    try {
      renderRoute(["/soul?tab=custom"], qc);
      expect(sawLoadingFrame).toBe(false);
      expect(screen.queryByText("正在加载人格…")).toBeNull();
      expect(textarea().value).toBe(disk.content);

      fireEvent.change(textarea(), { target: { value: "# 我的未保存草稿" } });
      expect(textarea().value).toBe("# 我的未保存草稿");

      disk = { content: "# 外部更新", exists: true };
      await act(async () => {
        await qc.refetchQueries({ queryKey: ["soul", "default"] });
      });

      expect(textarea().value).toBe("# 我的未保存草稿");
      await screen.findByText("当前人格在外部被修改");
    } finally {
      observer.disconnect();
    }
  });

  it("preserves unsaved edits when returning to catalog and shows 继续编辑", async () => {
    renderRoute(["/soul?tab=custom"]);
    await waitFor(() => expect(textarea().value).toBe(disk.content));

    fireEvent.change(textarea(), { target: { value: "# 未保存修改" } });
    fireEvent.click(screen.getByRole("button", { name: "返回人格库" }));

    const bar = await screen.findByTestId("active-persona-bar");
    expect(bar.textContent).toContain("未保存");
    expect(within(bar).getByRole("button", { name: "继续编辑" })).toBeTruthy();

    fireEvent.click(within(bar).getByRole("button", { name: "继续编辑" }));
    expect(textarea().value).toBe("# 未保存修改");
  });

  it("reads and saves ?profile= target without exposing SOUL.md or raw default slug", async () => {
    const profileDisk: Record<string, { content: string; exists: boolean }> = {
      default: { content: "# 默认档案人格", exists: true },
      archivist: { content: "# 档案官专属人格", exists: true },
    };
    mockFetch.mockImplementation(async (path: string) => {
      const m = /^\/api\/profiles\/([^/]+)\/soul$/.exec(String(path));
      if (m) return { ...profileDisk[decodeURIComponent(m[1]!)] } as never;
      if (String(path).startsWith("/api/profiles")) return { profiles: [] } as never;
      throw new Error(`unexpected fetch ${path}`);
    });
    mockPut.mockImplementation(async (path: string, body: unknown) => {
      const m = /^\/api\/profiles\/([^/]+)\/soul$/.exec(String(path));
      if (m) {
        profileDisk[decodeURIComponent(m[1]!)] = {
          content: (body as { content: string }).content,
          exists: true,
        };
        return { ok: true } as never;
      }
      throw new Error(`unexpected put ${path}`);
    });

    renderRoute(["/soul?tab=custom&profile=archivist"]);
    await waitFor(() => expect(textarea().value).toBe("# 档案官专属人格"));
    expect(document.body.textContent).toContain("正在编辑「archivist」的人格");
    expect(document.body.textContent).toContain("回到默认档案");
    expect(document.body.textContent).not.toContain("SOUL.md");

    fireEvent.change(textarea(), { target: { value: "# 更新后的档案官人格" } });
    fireEvent.click(screen.getByRole("button", { name: /^保存/ }));
    await waitFor(() => expect(profileDisk.archivist?.content).toBe("# 更新后的档案官人格"));
    expect(profileDisk.default?.content).toBe("# 默认档案人格");
  });

  it("falls back to active profile when ?profile= contains an invalid slug", async () => {
    renderRoute(["/soul?tab=custom&profile=../etc"]);
    await waitFor(() => expect(textarea().value).toBe(disk.content));
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/profiles/default/soul",
      expect.anything(),
      expect.anything(),
    );
  });
});
