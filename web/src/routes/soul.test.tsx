// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fetchJSON, putJSON } from "@/lib/transport";
import { flushPageState } from "@/lib/exit-flush-host";
import { useSoulEditor } from "@/hooks/use-soul-editor";
import { SoulWorkbench } from "@/components/persona/soul-workbench";
import {
  SoulStore,
  createMemoryBackend,
  hashSoul,
  resetSoulStoresForTests,
  setSoulStoreBackendForTests,
} from "@/lib/soul-store";
import { MemoryRouter } from "react-router-dom";
import { SoulRoute, soulHeroBadge } from "./soul";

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

function Harness() {
  const editor = useSoulEditor("default");
  if (!editor.ready) return <div>loading</div>;
  return <SoulWorkbench editor={editor} />;
}

function renderWorkbench() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const utils = render(<Harness />, { wrapper });
  return { qc, ...utils };
}

const textarea = () => screen.getByLabelText("SOUL.md 内容") as HTMLTextAreaElement;

beforeEach(() => {
  resetSoulStoresForTests();
  backend = createMemoryBackend();
  setSoulStoreBackendForTests(backend);
  disk = { content: "# 原有人格\n直接、务实。", exists: true };
  mockFetch.mockReset();
  mockPut.mockReset();
  mockFetch.mockImplementation(async (path: string) => {
    if (String(path).endsWith("/soul")) return { ...disk } as never;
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

describe("SOUL editor", () => {
  it("saves with ⌘S, records history and clears the draft", async () => {
    renderWorkbench();
    await waitFor(() => expect(textarea().value).toBe(disk.content));

    fireEvent.change(textarea(), { target: { value: "# 新人格" } });
    expect(screen.getAllByText("未保存").length).toBeGreaterThan(0);

    // 草稿在防抖后落盘
    await waitFor(async () => {
      expect(await new SoulStore("default", { backend }).readDraft()).toMatchObject({ content: "# 新人格" });
    });

    fireEvent.keyDown(window, { key: "s", metaKey: true });
    await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
    expect(disk.content).toBe("# 新人格");
    await screen.findByText(/已保存。之后新开的对话会使用这份人格/);

    const store = new SoulStore("default", { backend });
    const index = await store.loadIndex();
    expect(index.versions.map((v) => v.source)).toEqual(["manual", "initial"]);
    await waitFor(async () => expect(await store.readDraft()).toBeNull());
  });

  it("offers to restore a leftover draft and keeps the editor locked until the user decides", async () => {
    await new SoulStore("default", { backend }).writeDraft({
      content: "# 改到一半的人格",
      baseHash: hashSoul(disk.content),
      updatedAt: Date.now() - 5 * 60_000,
    });
    renderWorkbench();

    await screen.findByText(/有一份没保存的草稿/);
    expect(textarea().readOnly).toBe(true);
    expect(textarea().value).toBe(disk.content);

    fireEvent.click(screen.getByRole("button", { name: "恢复草稿" }));
    expect(textarea().readOnly).toBe(false);
    expect(textarea().value).toBe("# 改到一半的人格");
    expect(screen.queryByText(/有一份没保存的草稿/)).toBeNull();
  });

  it("discarding a draft removes it from disk", async () => {
    const store = new SoulStore("default", { backend });
    await store.writeDraft({ content: "# 草稿", baseHash: hashSoul(disk.content), updatedAt: Date.now() });
    renderWorkbench();
    await screen.findByText(/有一份没保存的草稿/);
    fireEvent.click(screen.getByRole("button", { name: "丢弃" }));
    expect(textarea().value).toBe(disk.content);
    await waitFor(async () => expect(await store.readDraft()).toBeNull());
  });

  it.each(["save", "discard", "duplicate"] as const)(
    "holds exit until the pending draft removal finishes after %s", async (operation) => {
      const store = new SoulStore("default", { backend });
      await store.writeDraft({
        content: operation === "duplicate" ? disk.content : "# 待处理草稿",
        baseHash: hashSoul(disk.content),
        updatedAt: Date.now(),
      });
      let release!: () => void;
      const removing = new Promise<void>((resolve) => { release = resolve; });
      const remove = backend.remove;
      backend.remove = vi.fn(async (profile, name) => {
        if (name === "draft.json") await removing;
        await remove(profile, name);
      });

      const { unmount } = renderWorkbench();
      try {
        if (operation !== "duplicate") {
          await screen.findByText(/有一份没保存的草稿/);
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

  it("pauses saving when SOUL.md was changed elsewhere, instead of overwriting it", async () => {
    renderWorkbench();
    await waitFor(() => expect(textarea().value).toBe(disk.content));
    fireEvent.change(textarea(), { target: { value: "# 我的改动" } });

    disk = { content: "# 别处改的", exists: true };
    fireEvent.click(screen.getByRole("button", { name: /保存人格/ }));

    await screen.findByText(/SOUL.md 在你编辑的时候被别处改了/);
    expect(mockPut).not.toHaveBeenCalled();
    expect(disk.content).toBe("# 别处改的");

    fireEvent.click(screen.getByRole("button", { name: "保留我的改动" }));
    fireEvent.click(screen.getByRole("button", { name: /保存人格/ }));
    await waitFor(() => expect(disk.content).toBe("# 我的改动"));

    const index = await new SoulStore("default", { backend }).loadIndex();
    // 外部版本没有丢：在历史里
    const contents = await Promise.all(index.versions.map((v) => new SoulStore("default", { backend }).readVersion(v.id)));
    expect(contents).toContain("# 别处改的");
  });

  it("reloads silently when SOUL.md changes outside while there are no local edits", async () => {
    const store = new SoulStore("default", { backend });
    await store.recordWrite(disk.content, "manual");
    const { qc } = renderWorkbench();
    await waitFor(() => expect(textarea().value).toBe(disk.content));

    disk = { content: "# CLI 里改的", exists: true };
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["soul", "default"] });
    });
    await waitFor(() => expect(textarea().value).toBe("# CLI 里改的"));
    await screen.findByText(/已载入最新内容/);
    await waitFor(async () => expect((await store.loadIndex()).versions[0].source).toBe("external"));
  });

  it("switches to a preset and records the switch as a version", async () => {
    const store = new SoulStore("default", { backend });
    await store.createPreset({ name: "写作搭档", content: "# 写作" });
    renderWorkbench();
    await screen.findByText("写作搭档");

    fireEvent.click(screen.getByRole("button", { name: "切换" }));
    await waitFor(() => expect(disk.content).toBe("# 写作"));
    expect(textarea().value).toBe("# 写作");
    const index = await store.loadIndex();
    expect(index.versions[0]).toMatchObject({ source: "preset", note: "写作搭档" });
    expect(index.versions[1].source).toBe("initial");
    await screen.findByText("使用中");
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
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/soul?tab=custom"]}>
            <SoulRoute />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      // Frame 0 renders editor immediately with zero LoadingState flash.
      expect(sawLoadingFrame).toBe(false);
      expect(screen.queryByText("正在加载人格…")).toBeNull();
      expect(textarea().value).toBe(disk.content);

      // User makes local edits.
      fireEvent.change(textarea(), { target: { value: "# 我的未保存草稿" } });
      expect(textarea().value).toBe("# 我的未保存草稿");

      // Background refetch brings external content -> preserves dirty draft and flags conflict.
      disk = { content: "# 外部更新", exists: true };
      await act(async () => {
        await qc.refetchQueries({ queryKey: ["soul", "default"] });
      });

      expect(textarea().value).toBe("# 我的未保存草稿");
      await screen.findByText(/SOUL.md 在你编辑的时候被别处改了/);
    } finally {
      observer.disconnect();
    }
  });

  it("reads and saves the ?profile= query target instead of overwriting the active profile", async () => {
    const profileDisk: Record<string, { content: string; exists: boolean }> = {
      default: { content: "# 默认档案人格", exists: true },
      archivist: { content: "# 档案官专属人格", exists: true },
    };
    mockFetch.mockImplementation(async (path: string) => {
      const m = /^\/api\/profiles\/([^/]+)\/soul$/.exec(String(path));
      if (m) return { ...profileDisk[decodeURIComponent(m[1]!)] } as never;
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

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/soul?tab=custom&profile=archivist"]}>
          <SoulRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(textarea().value).toBe("# 档案官专属人格"));
    expect(document.body.textContent).toContain("正在编辑档案 archivist 的 SOUL.md");
    expect(document.body.textContent).toContain("当前活跃档案为 default");
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/profiles/archivist/soul",
      expect.anything(),
      expect.anything(),
    );
    expect(mockFetch).not.toHaveBeenCalledWith(
      "/api/profiles/default/soul",
      expect.anything(),
      expect.anything(),
    );

    fireEvent.change(textarea(), { target: { value: "# 更新后的档案官人格" } });
    fireEvent.click(screen.getByRole("button", { name: /保存人格/ }));
    await waitFor(() => expect(profileDisk.archivist?.content).toBe("# 更新后的档案官人格"));
    expect(profileDisk.default?.content).toBe("# 默认档案人格");
  });

  it("falls back to active profile when ?profile= contains an invalid slug", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/soul?tab=custom&profile=../etc"]}>
          <SoulRoute />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(textarea().value).toBe(disk.content));
    expect(mockFetch).toHaveBeenCalledWith(
      "/api/profiles/default/soul",
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("soulHeroBadge", () => {
  it("summarises editor state for the hero badge", () => {
    const base = { pendingDraft: null, conflict: null, dirty: false, notice: null };
    expect(soulHeroBadge(base, false)).toBe("已同步");
    expect(soulHeroBadge({ ...base, dirty: true }, false)).toBe("未保存");
    expect(soulHeroBadge(base, true)).toBe("读取失败");
  });
});
